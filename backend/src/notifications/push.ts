import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AuthService } from '../auth/service';
import { ApiError } from '../auth/store';
import { Actor, CalendarAccess, Tx } from '../calendar/access';
import { pushInput } from './schemas';
export class TokenCipher {
    constructor(private key: Buffer) {
        if (key.length !== 32)
            throw new Error('Push key must be 32 bytes');
    }
    encrypt(token: string, aad: string) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', this.key, iv); c.setAAD(Buffer.from(aad)); return Buffer.concat([iv, c.update(token, 'utf8'), c.final(), c.getAuthTag()]); }
    decrypt(value: Uint8Array, aad: string) {
        const b = Buffer.from(value);
        if (b.length < 28)
            throw Error('Invalid cipher');
        const c = createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12));
        c.setAAD(Buffer.from(aad));
        c.setAuthTag(b.subarray(-16));
        return Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString('utf8');
    }
}
export interface PushAdapter {
    send(input: {
        token: string;
        title: string;
        body: string;
        idempotency_key: string;
    }, signal?: AbortSignal): Promise<void>;
}
// Called only inside the trusted notification producer's transaction.
export async function planDeliveries(tx: Tx, notification: string, user: string) {
    if (!(await tx.user_settings.findUnique({ where: { user_id: user } }))?.push_enabled)
        return;
    for (const p of await tx.push_devices.findMany({ where: { revoked_at: null, session: { user_id: user, revoked_at: null } } })) {
        await tx.notification_deliveries.create({ data: { id: randomUUID(), notification_id: notification, push_device_id: p.id, generation: p.generation, attempt: 1, status: 'pending' } });
    }
}
export class PushService {
    readonly access: CalendarAccess;
    private stopped = false;
    private active = new Set<AbortController>();
    constructor(readonly db: PrismaClient, auth: AuthService, readonly channels: ReadonlyMap<string, PushAdapter> = new Map(), readonly cipher?: TokenCipher, readonly clock = () => new Date(), readonly validSource?: (tx: Tx, user: string, source: unknown) => Promise<boolean>, readonly validCare?: (tx: Tx, user: string, id: string) => Promise<boolean>) { this.access = new CalendarAccess(db, auth); }
    private aad(r: {
        id: string;
        session_id: string;
        channel: string;
        generation: number;
    }) { return [r.id, r.session_id, r.channel, r.generation].join('/'); }
    async bind(actor: Actor, raw: {
        device_id: string;
        channel: string;
        token: string;
    }) {
        const input = pushInput.parse(raw);
        return this.access.user(actor.id, async (tx) => {
            const session = await tx.user_sessions.findUniqueOrThrow({ where: { id: actor.sessionId } }), device = await tx.user_devices.findUniqueOrThrow({ where: { id: session.device_id } });
            if (input.device_id !== device.id)
                throw new ApiError(400, 90001, 'Device mismatch');
            if (!this.channels.has(input.channel) || !this.cipher)
                throw new ApiError(503, 90008, 'Push unavailable');
            const old = await tx.push_devices.findUnique({ where: { session_id_channel: { session_id: actor.sessionId, channel: input.channel } } }), row = { id: old?.id ?? randomUUID(), session_id: actor.sessionId, channel: input.channel, generation: (old?.generation ?? 0) + 1 }, token_cipher = this.cipher.encrypt(input.token, this.aad(row));
            return tx.push_devices.upsert({ where: { id: row.id }, create: { ...row, device_id: device.id, token_cipher }, update: { generation: row.generation, token_cipher, revoked_at: null } }).then(r => ({ id: r.id }));
        }, actor);
    }
    async deliver(notification: string, binding: string) {
        if (this.stopped)
            return;
        const n = await this.db.notifications.findUnique({ where: { id: notification } });
        if (!n)
            return;
        const prepared = await this.access.user(n.user_id, async (tx) => {
            const notice = await tx.notifications.findUniqueOrThrow({ where: { id: notification } }), p = await tx.push_devices.findFirst({ where: { id: binding, device: { user_id: n.user_id } }, include: { session: true } });
            if (!p)
                return;
            const previous = await tx.notification_deliveries.findFirst({ where: { notification_id: notification, push_device_id: binding }, orderBy: { attempt: 'desc' } });
            if (previous && (['sent', 'cancelled', 'exhausted'].includes(previous.status) || previous.status === 'sending' && previous.lease_until && +previous.lease_until > +this.clock()))
                return;
            const generation = previous?.generation ?? p.generation, attempt = previous?.status === 'pending' ? previous.attempt : (previous?.attempt ?? 0) + 1;
            if (attempt > 3) {
                if (previous)
                    await tx.notification_deliveries.update({ where: { id: previous.id }, data: { status: 'exhausted', error_code: 'lease_expired', lease_until: null } });
                return;
            }
            const id = previous?.status === 'pending' ? previous.id : randomUUID(), settings = await tx.user_settings.findUnique({ where: { user_id: n.user_id } }), user = await tx.users.findUniqueOrThrow({ where: { id: n.user_id } });
            let valid = !notice.deleted_at && !p.revoked_at && settings?.push_enabled === true && p.generation === generation && user.status === 'active' && p.session.auth_version === user.auth_version && !p.session.revoked_at && +p.session.expires_at > +this.clock() && +p.session.absolute_expires_at > +this.clock();
            if (notice.source)
                valid = valid && !!this.validSource && await this.validSource(tx, n.user_id, notice.source);
            const message = notice.message_id ? await tx.messages.findFirst({ where: { id: notice.message_id, deleted_at: null, status: 'completed', conversation: { user_id: n.user_id, deleted_at: null } } }) : null;
            if (notice.message_id && !message)
                valid = false;
            if (notice.care_task_id)
                valid = valid && !!this.validCare && await this.validCare(tx, n.user_id, notice.care_task_id);
            const adapter = this.channels.get(p.channel), available = !!adapter && !!this.cipher, data = { generation, attempt, status: !valid ? 'cancelled' : available ? 'sending' : attempt === 3 ? 'exhausted' : 'failed', error_code: !valid ? 'invalidated' : available ? null : 'unavailable', lease_until: valid && available ? new Date(+this.clock() + 120000) : null };
            if (previous?.status === 'pending')
                await tx.notification_deliveries.update({ where: { id }, data });
            else {
                if (previous)
                    await tx.notification_deliveries.update({ where: { id: previous.id }, data: { status: 'superseded', lease_until: null } });
                await tx.notification_deliveries.create({ data: { id, notification_id: notification, push_device_id: binding, ...data } });
            }
            if (!valid || !available)
                return;
            let token: string;
            try {
                token = this.cipher!.decrypt(p.token_cipher, this.aad(p));
            }
            catch {
                await tx.notification_deliveries.update({ where: { id }, data: { status: 'cancelled', error_code: 'cipher_invalid', lease_until: null } });
                return;
            }
            const full = message?.body ?? notice.body, preview = settings?.preview ?? 'summary';
            return { id, attempt, adapter: adapter!, input: { token, title: preview === 'full' ? notice.title : '安伴', body: preview === 'full' ? full : preview === 'private' ? '你有一条新消息' : '你有一条新的提醒', idempotency_key: notification + '/' + binding + '/' + generation } };
        });
        if (!prepared)
            return;
        const controller = new AbortController();
        this.active.add(controller);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let abort = () => { };
        try {
            if (this.stopped)
                throw Error('stopped');
            await Promise.race([prepared.adapter.send(prepared.input, controller.signal), new Promise<never>((_, reject) => { abort = () => reject(Error('stopped')); controller.signal.addEventListener('abort', abort, { once: true }); timer = setTimeout(() => { controller.abort(); reject(Error('timeout')); }, 30000); timer.unref(); })]);
            await this.db.notification_deliveries.update({ where: { id: prepared.id }, data: { status: 'sent', sent_at: this.clock(), lease_until: null } });
        }
        catch {
            await this.db.notification_deliveries.update({ where: { id: prepared.id }, data: { status: prepared.attempt === 3 ? 'exhausted' : 'failed', error_code: 'provider_failed', lease_until: null } });
        }
        finally {
            if (timer)
                clearTimeout(timer);
            controller.signal.removeEventListener('abort', abort);
            this.active.delete(controller);
        }
    }
    async recover() {
        if (this.stopped || !this.cipher || !this.channels.size)
            return;
        const rows = await this.db.notification_deliveries.findMany({ where: { OR: [{ status: 'pending' }, { status: 'failed', attempt: { lt: 3 } }, { status: 'sending', lease_until: { lte: this.clock() } }] }, orderBy: { id: 'asc' }, take: 100 });
        for (const r of rows) {
            if (this.stopped)
                break;
            await this.deliver(r.notification_id, r.push_device_id);
        }
    }
    onModuleDestroy() {
        this.stopped = true;
        for (const c of this.active)
            c.abort();
    }
}
