import { z } from 'zod';
import { SourceResolver, sourceSchema } from './care';
import { planDeliveries } from './push';
import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthService } from '../auth/service';
import { ApiError } from '../auth/store';
import { Actor, CalendarAccess, Tx, json, missing } from '../calendar/access';
import { CarePatch } from './schemas';
import { PushService } from './push';
export function careView(row: Prisma.user_settingsGetPayload<{}> | null) { return { enabled: row?.care_enabled ?? false, types: row?.care_types ?? [], daily_limit: row?.daily_limit ?? 3, min_gap_min: row?.min_gap_min ?? 120, ...(row ? { ...(row.quiet_start !== null ? { quiet_start: row.quiet_start } : {}), ...(row.quiet_end !== null ? { quiet_end: row.quiet_end } : {}) } : { quiet_start: '23:00', quiet_end: '07:00' }), ...(row?.paused_until ? { paused_until: row.paused_until.toISOString() } : {}) }; }
export class NotificationService {
    readonly access: CalendarAccess;
    constructor(readonly db: PrismaClient, auth: AuthService, readonly push?: PushService, readonly clock = () => new Date(), readonly sources: ReadonlyMap<string, SourceResolver> = new Map()) { this.access = new CalendarAccess(db, auth); }
    // Trusted producers call this while holding the same user's row lock in their own transaction.
    async publishInTransaction(tx: Tx, actor: Actor, raw: unknown) {
        await this.access.verify(tx, actor);
        const input = z.object({ category: z.enum(['schedule', 'activity', 'achievement', 'system']), event_key: z.string().min(1).max(64), title: z.string().min(1).max(128), body: z.string().min(1).max(16000), source: sourceSchema }).strict().parse(raw);
        const resolve = this.sources.get(input.source.kind);
        if (!resolve || !await resolve(tx, actor.id, input.source))
            throw new ApiError(409, 90002, 'Source unavailable');
        const old = await tx.notifications.findUnique({ where: { user_id_event_key: { user_id: actor.id, event_key: input.event_key } } });
        if (old)
            return { id: old.id, changed: false };
        const row = await tx.notifications.create({ data: { id: randomUUID(), user_id: actor.id, event_key: input.event_key, kind: input.category, title: input.title, body: input.body, source: json(input.source), created_at: this.clock() } });
        await planDeliveries(tx, row.id, actor.id);
        return { id: row.id, changed: true };
    }
    settings(t: string) { return this.access.read(t, async (tx, user) => careView(await tx.user_settings.findUnique({ where: { user_id: user } }))); }
    patch(t: string, input: CarePatch, key: string) {
        return this.access.write(t, 'care.patch', key, input, async (tx, user) => {
            return this.patchInTransaction(tx,user,input);
        });
    }
    async patchInTransaction(tx:Tx,user:string,input:CarePatch){
            if (input.paused_until && +new Date(input.paused_until) <= +this.clock())
                throw new ApiError(400, 90001, 'Pause must be future');
            if (input.types) {
                const registered = await tx.care_rules.findMany({ where: { code: { in: input.types }, enabled: true }, select: { code: true } });
                if (registered.length !== input.types.length || input.types.some(code => !registered.some(rule => rule.code === code)))
                    throw new ApiError(400, 90001, 'Unknown care type');
            }
            const { enabled, types, paused_until, ...rest } = input;
            const data = { ...rest, care_configured: true, ...(enabled === undefined ? {} : { care_enabled: enabled }), ...(types === undefined ? {} : { care_types: types }), ...(paused_until === undefined ? {} : { paused_until: paused_until === null ? null : new Date(paused_until) }) };
            const row = await tx.user_settings.upsert({ where: { user_id: user }, create: { user_id: user, ...data, care_version: 2 }, update: { ...data, care_version: { increment: 1 } } });
            await tx.care_tasks.updateMany({ where: { user_id: user, status: { in: ['queued', 'evaluating'] } }, data: { status: 'cancelled', lease_key: null, lease_until: null } });
            return careView(row);
    }

    async own(tx: Tx, user: string, id: string) { return await tx.notifications.findFirst({ where: { id, user_id: user, deleted_at: null } }) ?? missing(); }
    async view(tx: Tx, user: string, n: Prisma.notificationsGetPayload<{}>) { const m = n.message_id ? await tx.messages.findFirst({ where: { id: n.message_id, deleted_at: null, status: 'completed', conversation: { user_id: user, deleted_at: null } } }) : null; return { id: n.id, category: n.kind, title: n.title, body: n.kind === 'care' ? (m?.body ?? 'New care message') : n.body, created_at: n.created_at.toISOString(), ...(n.read_at ? { read_at: n.read_at.toISOString() } : {}), ...(m ? { conversation_id: m.conversation_id, message_id: m.id } : {}) }; }
    detail(t: string, id: string) { return this.access.read(t, async (tx, user) => this.view(tx, user, await this.own(tx, user, id))); }
    list(t: string, q: {
        limit: number;
        cursor?: string;
        category?: string;
    }) {
        return this.access.read(t, async (tx, user) => {
            const c = q.cursor ? await this.own(tx, user, q.cursor) : null;
            if (c && q.category && c.kind !== q.category)
                return missing();
            const rows = await tx.notifications.findMany({ where: { user_id: user, deleted_at: null, ...(q.category ? { kind: q.category } : {}), ...(c ? { OR: [{ created_at: { lt: c.created_at } }, { created_at: c.created_at, id: { lt: c.id } }] } : {}) }, orderBy: [{ created_at: 'desc' }, { id: 'desc' }], take: q.limit + 1 });
            return { items: await Promise.all(rows.slice(0, q.limit).map(r => this.view(tx, user, r))), has_more: rows.length > q.limit, ...(rows.length > q.limit ? { next_cursor: rows[q.limit - 1].id } : {}) };
        });
    }
    unread(t: string) {
        return this.access.read(t, async (tx, user) => {
            const result = { total: 0, care: 0, schedule: 0, activity: 0, achievement: 0, system: 0 };
            for (const r of await tx.notifications.groupBy({ by: ['kind'], where: { user_id: user, deleted_at: null, read_at: null }, _count: true })) {
                if (r.kind in result && r.kind !== 'total') {
                    result[r.kind as keyof typeof result] = r._count;
                    result.total += r._count;
                }
            }
            return result;
        });
    }
    private async mark(tx: Tx, user: string, rows: Prisma.notificationsGetPayload<{}>[]) { const now = this.clock(); const notices = await tx.notifications.updateMany({ where: { id: { in: rows.map(r => r.id) }, read_at: null }, data: { read_at: now } }); const messages = await tx.messages.updateMany({ where: { id: { in: rows.flatMap(r => r.message_id ? [r.message_id] : []) }, deleted_at: null, read_at: null, conversation: { user_id: user, deleted_at: null } }, data: { read_at: now } }); return { changed: notices.count + messages.count > 0 }; }
    read(t: string, id: string, key: string) { return this.access.write(t, 'notice.read', key, { id }, async (tx, user) => this.mark(tx, user, [await this.own(tx, user, id)])); }
    readAll(t: string, q: {
        category?: string;
    }, key: string) { return this.access.write(t, 'notice.readall', key, q, async (tx, user) => this.mark(tx, user, await tx.notifications.findMany({ where: { user_id: user, deleted_at: null, ...(q.category ? { kind: q.category } : {}) } }))); }
    delete(t: string, id: string, key: string) { return this.access.write(t, 'notice.delete', key, { id }, async (tx, user) => { await this.own(tx, user, id); await tx.notifications.update({ where: { id }, data: { deleted_at: this.clock(), title: '', body: '', source: Prisma.DbNull } }); return { changed: true }; }); }
    async bind(t: string, input: {
        device_id: string;
        channel: string;
        token: string;
    }) {
        const actor = await this.access.auth.authorize(t);
        if (!this.push)
            throw new ApiError(503, 90008, 'Push unavailable');
        const binding = await this.push.bind(actor, input);
        return { changed: true, id: binding.id };
    }
    unbind(t: string, id: string, key: string) {
        return this.access.write(t, 'push.unbind', key, { id }, async (tx, user) => {
            const row = await tx.push_devices.findFirst({ where: { id, session: { user_id: user } } });
            if (!row)
                return missing();
            await tx.push_devices.update({ where: { id }, data: { revoked_at: this.clock(), generation: { increment: 1 }, token_cipher: Buffer.alloc(0) } });
            return { changed: true };
        });
    }
}
