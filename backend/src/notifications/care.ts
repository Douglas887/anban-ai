import { planDeliveries } from './push';
import { PrismaClient, care_tasks } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuthService } from '../auth/service';
import { ApiError } from '../auth/store';
import { Actor, CalendarAccess, Tx, canonical, json } from '../calendar/access';
import { CalendarService } from '../calendar/service';
import { MemoryService } from '../memory/service';
import { FeedbackService } from '../feedback/service';
import { dayBounds, localDay } from '../health/time';
import { wallParts } from '../calendar/engine';
export type Source = {
    kind: string;
    id: string;
    version: number;
};
export type SourceResolver = (tx: Tx, user: string, source: Source) => Promise<unknown | null>;
export const sourceSchema = z.object({ kind: z.string().min(1).max(32), id: z.string().min(1).max(64), version: z.number().int().positive().max(2147483647) }).strict();
const enqueueSchema = z.object({ rule_code: z.string().min(1).max(48), event_key: z.string().min(1).max(64), due_at: z.date(), expires_at: z.date(), source: sourceSchema }).strict().refine(x => +x.expires_at > +x.due_at);
const decisionSchema = z.object({ send: z.boolean(), reason_code: z.string().regex(/^[a-zA-Z0-9_]{1,48}$/) }).strict();
const outputSchema = z.object({ blocks: z.array(z.object({ block_id: z.string().min(1).max(80), type: z.literal('text'), data: z.object({ text: z.string().trim().min(1).max(16000) }).strict() }).strict()).min(1).max(16).refine(x => new Set(x.map(b => b.block_id)).size === x.length && x.reduce((n, b) => n + b.data.text.length, 0) <= 64000) }).strict();
const hash = (x: unknown) => createHash('sha256').update(canonical(x)).digest('hex');
export interface CareProvider {
    evaluate(context: unknown, trigger: string, signal?: AbortSignal): Promise<unknown>;
    generate(context: unknown, reason: string, signal?: AbortSignal): Promise<unknown>;
}
export const careGate = (s: any, rule: string, now: Date, count: number, last: Date | null): string | null => {
    if (!s?.care_enabled)
        return 'disabled';
    if (!s.care_types.includes(rule))
        return 'type';
    if (s.paused_until && +s.paused_until > +now)
        return 'paused';
    const clock = wallParts(now, s.timezone).clock.slice(0, 5), a = s.quiet_start, b = s.quiet_end;
    if (a && b && a !== b && (a < b ? clock >= a && clock < b : clock >= a || clock < b))
        return 'quiet';
    if (count >= s.daily_limit)
        return 'quota';
    if (last && +now - +last < s.min_gap_min * 60000)
        return 'gap';
    return null;
};
export class CareService {
    readonly access: CalendarAccess;
    private stopped = false;
    private active = new Set<AbortController>();
    constructor(readonly db: PrismaClient, auth: AuthService, readonly calendar: CalendarService, readonly memory: MemoryService, readonly feedback: FeedbackService, readonly sources: ReadonlyMap<string, SourceResolver> = new Map(), readonly provider?: CareProvider, readonly clock = () => new Date()) { this.access = new CalendarAccess(db, auth); }
    async resolve(tx: Tx, user: string, input: unknown) {
        const source = sourceSchema.safeParse(input);
        if (!source.success)
            return null;
        return await this.sources.get(source.data.kind)?.(tx, user, source.data) ?? null;
    }
    async enqueue(actor: Actor, raw: z.infer<typeof enqueueSchema>) {
        const input = enqueueSchema.parse(raw);
        return this.access.user(actor.id, async (tx) => {
            const rule = await tx.care_rules.findUnique({ where: { code: input.rule_code } });
            if (!rule?.enabled || rule.trigger_kind !== input.source.kind || !await this.resolve(tx, actor.id, input.source))
                throw new ApiError(409, 90002, 'Source unavailable');
            const settings = await tx.user_settings.findUnique({ where: { user_id: actor.id } });
            if (!settings?.care_enabled || !(settings.care_types as string[]).includes(rule.code) || +input.expires_at <= +this.clock())
                throw new ApiError(409, 90002, 'Care unavailable');
            return tx.care_tasks.upsert({ where: { user_id_rule_id_event_key: { user_id: actor.id, rule_id: rule.id, event_key: input.event_key } }, create: { id: randomUUID(), user_id: actor.id, rule_id: rule.id, event_key: input.event_key, due_at: input.due_at, expires_at: input.expires_at, actor: json(actor), source: json(input.source), care_version: settings.care_version }, update: {} });
        }, actor);
    }
    async log(tx: Tx, task: string, stage: string, decision: string, reason: string) { const last = await tx.care_decision_logs.findFirst({ where: { task_id: task }, orderBy: { seq: 'desc' } }); await tx.care_decision_logs.create({ data: { id: randomUUID(), task_id: task, seq: (last?.seq ?? 0) + 1, stage, decision, reason_code: reason, created_at: this.clock() } }); }
    async snapshot(tx: Tx, task: care_tasks, quota = true) {
        const actor = task.actor as unknown as Actor;
        await this.access.verify(tx, actor);
        if (actor.id !== task.user_id)
            throw new ApiError(409, 90002, 'Owner changed');
        const now = this.clock(), s = await tx.user_settings.findUnique({ where: { user_id: task.user_id } }), rule = await tx.care_rules.findUniqueOrThrow({ where: { id: task.rule_id } });
        if (!s || !rule.enabled || s.care_version !== task.care_version || +task.expires_at <= +now || +task.due_at > +now)
            throw new ApiError(409, 90002, 'Care changed');
        const day = dayBounds(localDay(now, s.timezone), s.timezone), count = quota ? await tx.care_tasks.count({ where: { user_id: task.user_id, status: 'delivered', delivered_at: { gte: day.start, lt: day.end } } }) : 0, last = quota ? await tx.care_tasks.findFirst({ where: { user_id: task.user_id, status: 'delivered' }, orderBy: { delivered_at: 'desc' } }) : null;
        const reason = careGate(quota ? s : { ...s, daily_limit: 2147483647, min_gap_min: 0 }, rule.code, now, count, last?.delivered_at ?? null);
        if (reason)
            throw new ApiError(409, 90002, reason);
        const source = await this.resolve(tx, task.user_id, task.source);
        if (!source)
            throw new ApiError(409, 90002, 'Source changed');
        const busy = await this.calendar.busy(tx, task.user_id, now, new Date(+now + 1));
        if (busy.some(b => b.kind === 'course' || b.mute_care))
            throw new ApiError(409, 90002, 'busy');
        const memory = await this.memory.snapshot(tx, task.user_id), feedback = await this.feedback.snapshot(tx, task.user_id), main = await tx.conversations.findUnique({ where: { main_owner_id: task.user_id } }), schedule = await tx.schedule_change_logs.count({ where: { user_id: task.user_id } });
        const proof = { settings: hash(s), rule: hash(rule), source: hash(source), memory_version: memory.version, memory_until: memory.valid_until?.toISOString() ?? null, feedback_version: feedback.version, feedback_enabled: feedback.enabled, schedule, main: main ? { id: main.id, epoch: main.content_epoch } : null };
        const scene = await this.calendar.currentSceneInTransaction(tx, task.user_id);
        return { proof, context: { user: task.user_id, scene, task_id: task.id, now: now.toISOString(), timezone: s.timezone, tools: [], source, memories: memory.memories, feedback: feedback.records } };
    }
    // Read-only proof check: safe to call from Memory.sourceValid without recursively sweeping memory.
    async verifyDelivery(tx: Tx, user: string, id: string, receipt?:{memory_version?:number;care_settings_digest?:string;schedule_count?:number}) {
        const task = await tx.care_tasks.findFirst({ where: { id, user_id: user, status: 'delivered' } });
        if (!task?.proof)
            return false;
        try {
            const proof = task.proof as any, actor = task.actor as unknown as Actor;
            await this.access.verify(tx, actor);
            if (actor.id !== user)
                return false;
            const now = this.clock(), settings = await tx.user_settings.findUnique({ where: { user_id: user } }), rule = await tx.care_rules.findUniqueOrThrow({ where: { id: task.rule_id } }), u = await tx.users.findUniqueOrThrow({ where: { id: user } });
            const ownSettings=!!receipt?.care_settings_digest&&!!settings&&hash(settings)===receipt.care_settings_digest;
            if (!settings || !rule.enabled || !ownSettings&&settings.care_version !== task.care_version || +task.expires_at <= +now || proof.memory_until && +new Date(proof.memory_until) <= +now || !ownSettings&&careGate({ ...settings, daily_limit: 2147483647, min_gap_min: 0 }, rule.code, now, 0, null))
                return false;
            const source = await this.resolve(tx, user, task.source);
            if (!source)
                return false;
            if ((await this.calendar.busy(tx, user, now, new Date(+now + 1))).some(b => b.kind === 'course' || b.mute_care))
                return false;
            const main = await tx.conversations.findUnique({ where: { main_owner_id: user } });
            if (main?.deleted_at)
                return false;
            const current = { settings: ownSettings?proof.settings:hash(settings), rule: hash(rule), source: hash(source), memory_version: receipt?.memory_version===u.memory_version?proof.memory_version:u.memory_version, memory_until: proof.memory_until, feedback_version: u.feedback_version, feedback_enabled: settings.feedback_use, schedule: receipt?.schedule_count===await tx.schedule_change_logs.count({where:{user_id:user}})?proof.schedule:await tx.schedule_change_logs.count({where:{user_id:user}}), main: main ? { id: main.id, epoch: main.content_epoch } : null };
            return canonical(current) === canonical(proof);
        }
        catch {
            return false;
        }
    }
    async verifyRefs(tx: Tx, user: string, refs: unknown,receipt?:{memory_version?:number;care_settings_digest?:string;schedule_count?:number}) {
        if (!Array.isArray(refs) || refs.length > 30 || refs.some(x => typeof x !== 'string' || x.length > 36))
            return false;
        for (const id of refs)
            if (!await this.verifyDelivery(tx, user, id,receipt))
                return false;
        return true;
    }
    private async call<T>(fn: (signal: AbortSignal) => Promise<T>) {
        if (this.stopped)
            throw new ApiError(503, 20001, 'Care stopped');
        const controller = new AbortController();
        this.active.add(controller);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let abort = () => { };
        try {
            return await Promise.race([fn(controller.signal), new Promise<never>((_, reject) => { abort = () => reject(new ApiError(503, 20001, 'Care provider stopped')); controller.signal.addEventListener('abort', abort, { once: true }); timer = setTimeout(() => { controller.abort(); reject(new ApiError(503, 20001, 'Care provider timeout')); }, 30000); timer.unref(); })]);
        }
        finally {
            if (timer)
                clearTimeout(timer);
            controller.signal.removeEventListener('abort', abort);
            this.active.delete(controller);
        }
    }
    async process(id: string) {
        const task = await this.db.care_tasks.findUnique({ where: { id } });
        if (!task || this.stopped)
            return;
        const lease = randomUUID();
        const prepared = await this.access.user(task.user_id, async (tx) => {
            const current = await tx.care_tasks.findUniqueOrThrow({ where: { id } });
            if (!['queued', 'evaluating'].includes(current.status) || +current.due_at > +this.clock() || current.lease_until && +current.lease_until > +this.clock())
                return;
            try {
                const snap = await this.snapshot(tx, current);
                await tx.care_tasks.update({ where: { id }, data: { status: 'evaluating', lease_key: lease, lease_until: new Date(+this.clock() + 120000) } });
                await this.log(tx, id, 'rules', 'pass', 'eligible');
                return snap;
            }
            catch (error) {
                if (!(error instanceof ApiError))
                    throw error;
                await tx.care_tasks.update({ where: { id }, data: { status: 'cancelled', lease_key: null, lease_until: null } });
                await this.log(tx, id, 'rules', 'skip', 'invalidated');
                return;
            }
        });
        if (!prepared)
            return;
        try {
            if (!this.provider)
                throw new ApiError(503, 20001, 'Care provider unavailable');
            const evaluated = decisionSchema.safeParse(await this.call(signal => this.provider!.evaluate(prepared.context, (task.source as any).kind, signal)));
            if (!evaluated.success)
                throw new ApiError(502, 20003, 'Invalid care decision');
            const decision = evaluated.data;
            if (!decision.send) {
                await this.access.user(task.user_id, async (tx) => {
                    const t = await tx.care_tasks.findUniqueOrThrow({ where: { id } });
                    if (t.lease_key !== lease)
                        return;
                    await tx.care_tasks.update({ where: { id }, data: { status: 'cancelled', lease_key: null, lease_until: null } });
                    await this.log(tx, id, 'ai', 'skip', decision.reason_code);
                });
                return;
            }
            // Recheck consent, schedules and activity version before a second provider call.
            const allowed = await this.access.user(task.user_id, async tx => {
                const current = await tx.care_tasks.findUniqueOrThrow({ where: { id } });
                if (current.lease_key !== lease) return false;
                try {
                    const snap = await this.snapshot(tx, current);
                    if (canonical(snap.proof) === canonical(prepared.proof)) return true;
                } catch (error) {
                    if (!(error instanceof ApiError)) throw error;
                }
                await tx.care_tasks.update({ where: { id }, data: { status: 'cancelled', lease_key: null, lease_until: null } });
                await this.log(tx, id, 'rules', 'skip', 'invalidated');
                return false;
            });
            if (!allowed) return;
            const output = outputSchema.safeParse(await this.call(signal => this.provider!.generate(prepared.context, decision.reason_code, signal)));
            if (!output.success)
                throw new ApiError(502, 20003, 'Invalid care content');
            await this.access.user(task.user_id, async (tx) => {
                const t = await tx.care_tasks.findUniqueOrThrow({ where: { id } });
                if (this.stopped || t.status !== 'evaluating' || t.lease_key !== lease || !t.lease_until || +t.lease_until <= +this.clock())
                    return;
                let current: Awaited<ReturnType<CareService['snapshot']>>;
                try {
                    current = await this.snapshot(tx, t);
                    if (canonical(current.proof) !== canonical(prepared.proof))
                        throw new ApiError(409, 90002, 'Context changed');
                    await this.memory.verifyGeneration(tx, t.user_id, prepared.proof.memory_version, prepared.proof.memory_until ? new Date(prepared.proof.memory_until) : null);
                    await this.feedback.verify(tx, t.user_id, prepared.proof.feedback_version, prepared.proof.feedback_enabled);
                }
                catch (error) {
                    if (!(error instanceof ApiError))
                        throw error;
                    await tx.care_tasks.update({ where: { id }, data: { status: 'cancelled', lease_key: null, lease_until: null } });
                    await this.log(tx, id, 'commit', 'skip', 'invalidated');
                    return;
                }
                const main = await tx.conversations.upsert({ where: { main_owner_id: t.user_id }, create: { id: randomUUID(), user_id: t.user_id, main_owner_id: t.user_id, kind: 'main' }, update: {} });
                if (main.deleted_at)
                    throw new ApiError(409, 90002, 'Conversation deleted');
                const message = randomUUID(), now = this.clock();
                await tx.messages.create({ data: { id: message, conversation_id: main.id, seq: main.next_seq, sender: 'assistant', kind: 'care', body: output.data.blocks.map(b => b.data.text).join('\n'), blocks: json(output.data.blocks), status: 'completed', request_key: 'care/' + id, created_at: now } });
                await tx.conversations.update({ where: { id: main.id }, data: { next_seq: { increment: 1 } } });
                const notification = randomUUID();
                await tx.notifications.create({ data: { id: notification, user_id: t.user_id, care_task_id: id, message_id: message, event_key: 'care/' + id, kind: 'care', title: '安伴关怀', body: '你有一条新的关怀消息', source: json(t.source), created_at: now } });
                await planDeliveries(tx, notification, t.user_id);
                await tx.care_tasks.update({ where: { id }, data: { status: 'delivered', delivered_at: now, lease_key: null, lease_until: null, proof: json({ ...current.proof, main: { id: main.id, epoch: main.content_epoch } }) } });
                await this.log(tx, id, 'commit', 'send', decision.reason_code);
            });
        }
        catch (error) {
            await this.access.user(task.user_id, async (tx) => {
                const t = await tx.care_tasks.findUniqueOrThrow({ where: { id } });
                if (t.status !== 'evaluating' || t.lease_key !== lease)
                    return;
                await tx.care_tasks.update({ where: { id }, data: { status: 'failed', lease_key: null, lease_until: null } });
                await this.log(tx, id, 'failure', 'fail', error instanceof ApiError && error.code === 20003 ? 'invalid_output' : 'unavailable');
            });
            throw error;
        }
    }
    onModuleDestroy() {
        this.stopped = true;
        for (const c of this.active)
            c.abort();
    }
}
