import { beforeAll, afterAll, it, expect } from 'vitest';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { Infrastructure } from '../../src/infra';
import { AuthService } from '../../src/auth/service';
import { MysqlStore } from '../../src/database/store';
import { NotificationService } from '../../src/notifications/service';
import { ProfileService } from '../../src/profiles/service';
import { createModule, configure } from '../../src/app';
const run = process.env.ANBAN_ISOLATED_TEST;
if (!run || !new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_' + run))
    throw Error('Use isolated runner');
let infra: Infrastructure, auth: AuthService, s: any, profiles: ProfileService, app: any, base: string, t: string, other: string;
async function call(p: string, m = 'GET', b?: unknown, k = randomUUID(), token = t) { const r = await fetch(base + p, { method: m, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': k }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json() }; }
beforeAll(async () => { infra = new Infrastructure(process.env.REDIS_URL!); await infra.ready(); auth = new AuthService(new MysqlStore(infra.db), process.env.JWT_SECRET!); s = new NotificationService(infra.db, auth); profiles = new ProfileService(infra.db, auth); app = await NestFactory.create(createModule(auth, profiles, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, s), { logger: false }); configure(app); await app.listen(0, '127.0.0.1'); base = (await app.getUrl()) + '/api/v1'; const i = { username: 'NoticeOwner01', password: 'isolated-notice-password', device_id: 'phone', device_name: 'Android' }; t = (await auth.register(i)).access_token; other = (await auth.register({ ...i, username: 'NoticeOwner02' })).access_token; });
afterAll(async () => { await app?.close(); await infra?.close(); });
it('shared care defaults and explicit off/zero/null preserve overview completeness', async () => { expect((await call('/care/settings')).status).toBe(200); const p = await call('/care/settings', 'PATCH', { enabled: false, daily_limit: 0, quiet_start: null, quiet_end: null }); expect(p.status).toBe(200); expect(p.body.data).toMatchObject({ enabled: false, daily_limit: 0 }); expect((await profiles.getSettings(t)).care).toEqual(p.body.data); expect((await profiles.overview(t)).completeness.missing).not.toContain('care'); });
it('care patch rejects unknown rules, malformed pairs, expired pause, unknown fields and duplicate types', async () => {
    for (const b of [{}, { enabled: true, bogus: true }, { types: ['unknown'] }, { types: ['x', 'x'] }, { quiet_start: null }, { quiet_start: '25:00', quiet_end: '07:00' }, { quiet_start: null, quiet_end: '07:00' }, { paused_until: '2000-01-01T00:00:00Z' }])
        expect((await call('/care/settings', 'PATCH', b)).status).toBeGreaterThanOrEqual(400);
});
it('inbox cursor, counts and mutations are owner scoped, category constrained and tombstoned', async () => { const a = await auth.authorize(t), b = await auth.authorize(other); const n = await infra.db.notifications.create({ data: { id: randomUUID(), user_id: a.id, event_key: randomUUID(), kind: 'system', title: 'safe', body: 'notice' } }); await infra.db.notifications.create({ data: { id: randomUUID(), user_id: b.id, event_key: randomUUID(), kind: 'system', title: 'other', body: 'secret' } }); expect((await call('/notifications/' + n.id, 'GET', undefined, randomUUID(), other)).status).toBe(404); expect((await call('/notifications?category=care&cursor=' + n.id)).status).toBe(404); expect((await call('/notifications/unread-count')).body.data).toMatchObject({ system: 1, total: 1 }); expect((await call('/notifications/' + n.id + '/read', 'POST')).status).toBe(200); expect((await call('/notifications/unread-count')).body.data.total).toBe(0); expect((await call('/notifications/' + n.id, 'DELETE')).status).toBe(200); expect((await call('/notifications?cursor=' + n.id)).status).toBe(404); expect((await infra.db.notifications.findUniqueOrThrow({ where: { id: n.id } })).body).toBe(''); });
it('push without adapter or independent encryption config never reports successful binding', async () => { expect((await call('/push/devices', 'POST', { device_id: 'phone', channel: 'uninstalled', token: 'secret-device-token' })).status).toBe(503); expect(await infra.db.push_devices.count()).toBe(0); });
import { CareService } from '../../src/notifications/care';
import { CalendarService } from '../../src/calendar/service';
import { MemoryService } from '../../src/memory/service';
import { FeedbackService } from '../../src/feedback/service';
async function careFixture(provider?: any) { let memoryCare: any; const actor = await auth.authorize(t), clock = () => new Date(), calendar = new CalendarService(infra.db, auth, infra.redis), memory = new MemoryService(infra.db, auth, clock, (tx, user, refs) => memoryCare.verifyRefs(tx, user, refs)), feedback = new FeedbackService(infra.db, auth, memory), code = 'neutral'; await infra.db.care_rules.upsert({ where: { code }, create: { id: randomUUID(), code, trigger_kind: 'fixture', conditions: {} }, update: {} }); await s.patch(t, { enabled: true, types: [code], daily_limit: 100, min_gap_min: 0, quiet_start: null, quiet_end: null }, randomUUID()); const source = { kind: 'fixture', id: actor.id, version: 1 }, resolvers = new Map([['fixture', async (tx: any, user: string, src: any) => src.id === user && src.version === 1 ? { id: user, version: 1 } : null]]), c: any = new CareService(infra.db, auth, calendar, memory, feedback, resolvers, provider, clock); memoryCare = c; const task = await c.enqueue(actor, { rule_code: code, event_key: randomUUID(), due_at: new Date(Date.now() - 1000), expires_at: new Date(Date.now() + 60000), source }); return { c, task, actor }; }
it('care requires actual provider and never invents completed messages', async () => { const { c, task } = await careFixture(); const before = await infra.db.messages.count(); await expect(c.process(task.id)).rejects.toMatchObject({ status: 503, code: 20001 }); expect(await infra.db.messages.count()).toBe(before); });
it('care skip never calls generation and logs only decision codes', async () => { let generated = false; const { c, task } = await careFixture({ evaluate: async () => ({ send: false, reason_code: 'not_needed' }), generate: async () => { generated = true; return {}; } }); await c.process(task.id); expect(generated).toBe(false); expect(await infra.db.notifications.count({ where: { care_task_id: task.id } })).toBe(0); expect((await infra.db.care_tasks.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('cancelled'); });
it('care atomic message, unique notice and explicit read synchronizes linked message', async () => { const { c, task } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => ({ blocks: [{ block_id: 'b', type: 'text', data: { text: 'private care body' } }] }) }); await Promise.all([c.process(task.id), c.process(task.id)]); const n = await infra.db.notifications.findUniqueOrThrow({ where: { care_task_id: task.id } }); expect(n.body).not.toContain('private'); expect((await call('/notifications/' + n.id)).body.data.body).toBe('private care body'); expect((await infra.db.messages.findUniqueOrThrow({ where: { id: n.message_id! } })).read_at).toBeNull(); expect((await call('/notifications/' + n.id + '/read', 'POST')).body.data).toEqual({ changed: true }); expect((await infra.db.messages.findUniqueOrThrow({ where: { id: n.message_id! } })).read_at).not.toBeNull(); await infra.db.messages.update({ where: { id: n.message_id! }, data: { body: null, blocks: {}, deleted_at: new Date() } }); const d = (await call('/notifications/' + n.id)).body.data; expect(d.message_id).toBeUndefined(); expect(d.body).not.toContain('private'); });
it('late care cannot commit after settings change', async () => { let entered!: () => void, release!: () => void; const ready = new Promise<void>(r => entered = r), { c, task } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => { entered(); await new Promise<void>(r => release = r); return { blocks: [{ block_id: 'b', type: 'text', data: { text: 'late' } }] }; } }); const p = c.process(task.id); await ready; await s.patch(t, { enabled: false }, randomUUID()); release(); await p; expect(await infra.db.notifications.count({ where: { care_task_id: task.id } })).toBe(0); });
it('invalid AI output fails with 20003 and produces no notice', async () => { const { c, task } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => ({ blocks: [{ block_id: 'b', type: 'card', data: { text: 'bad' } }] }) }); await expect(c.process(task.id)).rejects.toMatchObject({ code: 20003 }); expect(await infra.db.notifications.count({ where: { care_task_id: task.id } })).toBe(0); });
import { PushService } from '../../src/notifications/push';
import { TokenCipher } from '../../src/notifications/push';
async function pushFixture() { const actor = await auth.authorize(t); await profiles.patchSettings(t, randomUUID(), { push_enabled: true, preview: 'summary' }); const payloads: any[] = [], p = new PushService(infra.db, auth, new Map([['fixture', { send: async (i: any) => { payloads.push(i); } }]]), new TokenCipher(Buffer.alloc(32, 9))); const device = (await infra.db.user_sessions.findUniqueOrThrow({ where: { id: actor.sessionId } })).device_id; const binding = await p.bind(actor, { device_id: device, channel: 'fixture', token: ' opaque-token ' }); const notice = await infra.db.notifications.create({ data: { id: randomUUID(), user_id: actor.id, event_key: randomUUID(), kind: 'system', title: 'title', body: 'secret body' } }); return { p, binding: await infra.db.push_devices.findUniqueOrThrow({ where: { id: binding.id } }), notice, payloads, actor }; }
it('push encrypts opaque token and respects preview while duplicate calls do not resend', async () => { const { p, binding, notice, payloads } = await pushFixture(); expect(Buffer.from((await infra.db.push_devices.findUniqueOrThrow({ where: { id: binding.id } })).token_cipher).toString()).not.toContain('opaque-token'); await p.deliver(notice.id, binding.id); await p.deliver(notice.id, binding.id); expect(payloads.length).toBe(1); expect(payloads[0].token).toBe(' opaque-token '); expect(payloads[0].body).not.toContain('secret body'); expect(JSON.stringify(await infra.db.notification_deliveries.findMany({ where: { notification_id: notice.id } }))).not.toContain('opaque-token'); });
it('push terminal old generation cannot be rebound into an old notification on subsequent retry', async () => { const { p, binding, notice, payloads, actor } = await pushFixture(); await infra.db.notification_deliveries.create({ data: { id: randomUUID(), notification_id: notice.id, push_device_id: binding.id, generation: 1, attempt: 1, status: 'failed' } }); await p.bind(actor, { device_id: binding.device_id, channel: 'fixture', token: 'new token' }); await p.deliver(notice.id, binding.id); await p.deliver(notice.id, binding.id); expect(payloads).toHaveLength(0); });
it('push expired sending lease recovers same stable key after crash', async () => { const { p, binding, notice, payloads } = await pushFixture(); await infra.db.notification_deliveries.create({ data: { id: randomUUID(), notification_id: notice.id, push_device_id: binding.id, generation: binding.generation ?? 1, attempt: 1, status: 'sending', lease_until: new Date(0) } } as any); await p.deliver(notice.id, binding.id); expect(payloads).toHaveLength(1); expect(payloads[0].idempotency_key).toBe(notice.id + '/' + binding.id + '/' + (binding.generation ?? 1)); });
import { ChatService } from '../../src/chat/service';
async function untilNotice(fn: () => Promise<any>) {
    for (let i = 0; i < 200; i++) {
        const r = await fn();
        if (r)
            return r;
        await new Promise(r => setTimeout(r, 25));
    }
    throw Error('Condition not reached');
}
it('queued chat includes valid care and rejects late fragments after care context revoked', async () => {
    const { c, task } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => ({ blocks: [{ block_id: 'b', type: 'text', data: { text: 'care for immediate followup' } }] }) });
    await c.process(task.id);
    const n = await infra.db.notifications.findUniqueOrThrow({ where: { care_task_id: task.id } }), m = await infra.db.messages.findUniqueOrThrow({ where: { id: n.message_id! } });
    let entered!: () => void, release!: () => void, context: any;
    const ready = new Promise<void>(r => entered = r), chat = new (ChatService as any)(infra.db, auth, infra.redis, { async *generate(ctx: any) { context = ctx; entered(); await new Promise<void>(r => release = r); yield { type: 'delta', block_id: 'b', text: 'late care response' }; yield { type: 'done' }; } }, () => new Date(), undefined, c.memory, c.feedback, c);
    try {
        const g: any = await chat.post(t, m.conversation_id, { text: 'What does this mean?', mode: 'queue' }, randomUUID());
        await Promise.race([ready,(async()=>{for(let i=0;i<200;i++){const task=await infra.db.ai_generation_tasks.findUniqueOrThrow({where:{id:g.id}});if(["completed","failed","cancelled"].includes(task.state)){const job=await chat.runner.queue.getJob(g.id);throw new Error("Care chat never entered provider: "+JSON.stringify({state:task.state,error_code:task.error_code,job_state:await job?.getState(),reason:job?.failedReason,paused:await chat.runner.queue.isPaused()}));}await new Promise(r=>setTimeout(r,25));}throw new Error("Care chat provider not reached: paused="+await chat.runner.queue.isPaused());})()]);
        expect(context.history.some((x: any) => x.text === 'care for immediate followup')).toBe(true);
        await s.patch(t, { enabled: false }, randomUUID());
        release();
        await untilNotice(async () => { const r = await infra.db.ai_generation_tasks.findUniqueOrThrow({ where: { id: g.id } }); return r.state === 'failed' ? r : null; });
        expect((await infra.db.messages.findUniqueOrThrow({ where: { generation_task_id: g.id } })).body ?? '').not.toContain('late care response');
    }
    finally {
        release?.();
        await chat.onModuleDestroy();
    }
});
import { CareScheduler } from '../../src/notifications/queue';
import { execFileSync } from 'node:child_process';
function noticeSql(statement: string) {
    const name = process.env.ANBAN_TEST_MYSQL_CONTAINER!;
    if (!name.startsWith('anban-test-mysql-') || !name.endsWith(run!))
        throw Error('nonisolated SQL');
    execFileSync('docker', ['exec', '-i', name, 'sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"'], { input: 'DELIMITER $$\n' + statement + '$$\n', stdio: ['pipe', 'pipe', 'pipe'] });
}
it('care queue recovers SQL task once and closes its worker', async () => {
    const { c, task } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => ({ blocks: [{ block_id: 'b', type: 'text', data: { text: 'recovered care' } }] }) });
    const q: any = new CareScheduler(c, infra.redis, undefined, 'anban-care-' + run);
    try {
        await q.recover();
        await q.recover();
        await untilNotice(async () => await infra.db.notifications.findUnique({ where: { care_task_id: task.id } }));
        expect(await infra.db.notifications.count({ where: { care_task_id: task.id } })).toBe(1);
    }
    finally {
        await q.onModuleDestroy?.();
    }
});
it('care final SQL log failure rolls back message notification quota and completed status', async () => {
    const { c, task } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => ({ blocks: [{ block_id: 'b', type: 'text', data: { text: 'must rollback' } }] }) });
    const count = await infra.db.messages.count();
    noticeSql("CREATE TRIGGER care_log_fail BEFORE INSERT ON care_decision_logs FOR EACH ROW BEGIN IF NEW.task_id = '" + task.id + "' AND NEW.stage='commit' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated'; END IF; END");
    try {
        await expect(c.process(task.id)).rejects.toThrow();
        expect(await infra.db.messages.count()).toBe(count);
        expect(await infra.db.notifications.count({ where: { care_task_id: task.id } })).toBe(0);
        expect((await infra.db.care_tasks.findUniqueOrThrow({ where: { id: task.id } })).delivered_at).toBeNull();
    }
    finally {
        noticeSql('DROP TRIGGER care_log_fail');
    }
});
it('care concurrent tasks serialize one remaining daily quota and dedupe event enqueue', async () => { const { c, task, actor } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => ({ blocks: [{ block_id: 'b', type: 'text', data: { text: 'one quota' } }] }) }), current = await infra.db.care_tasks.count({ where: { user_id: actor.id, status: 'delivered' } }); await s.patch(t, { daily_limit: current + 1 }, randomUUID()); const args = { rule_code: 'neutral', event_key: randomUUID(), due_at: new Date(Date.now() - 1000), expires_at: new Date(Date.now() + 60000), source: { kind: 'fixture', id: actor.id, version: 1 } }, a = await c.enqueue(actor, args), same = await c.enqueue(actor, args), b = await c.enqueue(actor, { ...args, event_key: randomUUID() }); expect(same.id).toBe(a.id); await Promise.all([c.process(a.id), c.process(b.id)]); expect(await infra.db.notifications.count({ where: { care_task_id: { in: [a.id, b.id] } } })).toBe(1); });
it('care-derived answers cannot resurrect revoked care in later chat or candidate confirmation', async () => {
    const { c, task, actor } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => ({ blocks: [{ block_id: 'b', type: 'text', data: { text: 'original sensitive care' } }] }) });
    await c.process(task.id);
    const n = await infra.db.notifications.findUniqueOrThrow({ where: { care_task_id: task.id } }), m = await infra.db.messages.findUniqueOrThrow({ where: { id: n.message_id! } }), contexts: any[] = [];
    const chat = new (ChatService as any)(infra.db, auth, infra.redis, { async *generate(ctx: any) { contexts.push(ctx); yield { type: 'delta', block_id: 'b', text: 'derived care answer ' + contexts.length }; yield { type: 'done' }; } }, () => new Date(), undefined, c.memory, c.feedback, c);
    try {
        const submit = async () => { const g: any = await chat.post(t, m.conversation_id, { text: 'Followup', mode: 'queue' }, randomUUID()); await untilNotice(async () => { const row = await infra.db.ai_generation_tasks.findUniqueOrThrow({ where: { id: g.id } }); return row.state === 'completed' ? row : null; }); return infra.db.messages.findUniqueOrThrow({ where: { generation_task_id: g.id } }); };
        const a = await submit(), candidate = await c.memory.proposeForMessage(actor, a.id, { source_version: a.version, proposal_key: randomUUID(), entry: { category: 'pref', content: 'care-derived candidate' } });
        await submit();
        await s.patch(t, { enabled: false }, randomUUID());
        await submit();
        expect(contexts[2].history.some((r: any) => r.text.startsWith('derived care answer'))).toBe(false);
        await expect(c.memory.confirm(t, candidate.id, { version: 1 }, randomUUID())).rejects.toMatchObject({ status: 409 });
    }
    finally {
        await chat.onModuleDestroy();
    }
});
it('final expired push attempt is exhausted in SQL and no longer selected for retry', async () => { const { p, binding, notice, payloads } = await pushFixture(); const row = await infra.db.notification_deliveries.create({ data: { id: randomUUID(), notification_id: notice.id, push_device_id: binding.id, generation: binding.generation, attempt: 3, status: 'sending', lease_until: new Date(0) } }); await p.deliver(notice.id, binding.id); expect((await infra.db.notification_deliveries.findUniqueOrThrow({ where: { id: row.id } })).status).toBe('exhausted'); expect(payloads).toHaveLength(0); });
for (const change of ['care', 'memory', 'feedback', 'source', 'logout', 'delete'])
    it('pending push refuses revoked ' + change + ' while retaining the existing inbox event', async () => {
        const f = await pushFixture(), { c, task } = await careFixture({ evaluate: async () => ({ send: true, reason_code: 'support' }), generate: async () => ({ blocks: [{ block_id: 'b', type: 'text', data: { text: 'authorized care content' } }] }) });
        await c.process(task.id);
        const n = await infra.db.notifications.findUniqueOrThrow({ where: { care_task_id: task.id } }), p = new PushService(infra.db, auth, f.p.channels, f.p.cipher, () => new Date(), async (tx, user, source) => !!await c.resolve(tx, user, source), (tx, user, id) => c.verifyDelivery(tx, user, id));
        if (change === 'care')
            await s.patch(t, { enabled: false }, randomUUID());
        if (change === 'memory')
            await infra.db.users.update({ where: { id: f.actor.id }, data: { memory_version: { increment: 1 } } });
        if (change === 'feedback')
            await infra.db.users.update({ where: { id: f.actor.id }, data: { feedback_version: { increment: 1 } } });
        if (change === 'source')
            c.sources.delete('fixture');
        if (change === 'logout')
            await auth.logout(t);
        if (change === 'delete')
            await s.delete(t, n.id, randomUUID());
        await p.deliver(n.id, f.binding.id);
        expect(f.payloads).toHaveLength(0);
        expect(await infra.db.notifications.count({ where: { care_task_id: task.id } })).toBe(1);
        expect((await infra.db.notification_deliveries.findFirstOrThrow({ where: { notification_id: n.id }, orderBy: { attempt: 'desc' } })).status).toBe('cancelled');
        if (change === 'logout')
            t = (await auth.login({ username: 'NoticeOwner01', password: 'isolated-notice-password', device_id: 'phone', device_name: 'Android' })).access_token;
    });
it('push full/private previews use current settings and retries never create another inbox record', async () => {
    const f = await pushFixture();
    await profiles.patchSettings(t, randomUUID(), { preview: 'full' });
    await f.p.deliver(f.notice.id, f.binding.id);
    expect(f.payloads[0].body).toBe('secret body');
    const f2 = await pushFixture();
    await profiles.patchSettings(t, randomUUID(), { preview: 'private' });
    await f2.p.deliver(f2.notice.id, f2.binding.id);
    expect(f2.payloads[0]).toMatchObject({ title: '安伴', body: '你有一条新消息' });
    const f3 = await pushFixture();
    let calls = 0;
    const p = new PushService(infra.db, auth, new Map([['fixture', { send: async () => {
                    if (++calls === 1)
                        throw Error('provider secret');
                } }]]), f3.p.cipher);
    await p.deliver(f3.notice.id, f3.binding.id);
    await p.deliver(f3.notice.id, f3.binding.id);
    await p.deliver(f3.notice.id, f3.binding.id);
    expect(calls).toBe(2);
    expect(await infra.db.notifications.count({ where: { id: f3.notice.id } })).toBe(1);
    expect(await infra.db.notification_deliveries.count({ where: { notification_id: f3.notice.id } })).toBe(2);
});
it('trusted business publisher shares event tombstones and outer SQL rollback', async () => { const actor = await auth.authorize(t), service = new NotificationService(infra.db, auth, undefined, () => new Date(), new Map([['fixture', async (tx, user, source) => source.id === user && source.version === 1 ? await tx.users.findUnique({ where: { id: user } }) : null]])), input = { category: 'system', event_key: randomUUID(), title: 'safe', body: 'transactional notice', source: { kind: 'fixture', id: actor.id, version: 1 } }; const create = () => service.access.user(actor.id, tx => service.publishInTransaction(tx, actor, input), actor), a = await create(), b = await create(); expect(a.id).toBe(b.id); await service.delete(t, a.id, randomUUID()); expect((await create()).changed).toBe(false); expect((await infra.db.notifications.findUniqueOrThrow({ where: { id: a.id } })).deleted_at).not.toBeNull(); const before = await infra.db.notifications.count(); await expect(service.access.user(actor.id, async (tx) => { await service.publishInTransaction(tx, actor, { ...input, event_key: randomUUID() }); throw Error('outer business failure'); }, actor)).rejects.toThrow(); expect(await infra.db.notifications.count()).toBe(before); });
it('SQL case-insensitive catalog lookup cannot accept a differently cased care rule code', async () => { await infra.db.care_rules.upsert({ where: { code: 'case_rule' }, create: { id: randomUUID(), code: 'case_rule', trigger_kind: 'fixture', conditions: {} }, update: {} }); const before = (await call('/care/settings')).body.data; expect((await call('/care/settings', 'PATCH', { types: ['CASE_RULE'] })).status).toBe(400); expect((await call('/care/settings')).body.data).toEqual(before); });
it('HTTP push registration returns stable binding ID and that ID can be unbound', async () => {
    const actor = await auth.authorize(t), device = (await infra.db.user_sessions.findUniqueOrThrow({ where: { id: actor.sessionId } })).device_id;
    const push = new PushService(infra.db, auth, new Map([['http_fixture', { send: async () => { throw Error('No delivery expected'); } }]]), new TokenCipher(Buffer.alloc(32, 11)));
    const notices = new NotificationService(infra.db, auth, push), local = await NestFactory.create(createModule(auth, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, notices), { logger: false });
    configure(local);
    await local.listen(0, '127.0.0.1');
    const url = (await local.getUrl()) + '/api/v1/push/devices', headers = { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body = JSON.stringify({ device_id: device, channel: 'http_fixture', token: 'http-secret-device-token' });
    try {
        const first = await fetch(url, { method: 'POST', headers, body }), a = await first.json();
        expect(first.status).toBe(200);
        expect(a.data).toEqual({ changed: true, id: expect.any(String) });
        expect(a.data.id).toMatch(/^[a-f0-9-]{36}$/);
        expect(JSON.stringify(a)).not.toContain('http-secret-device-token');
        const second = await fetch(url, { method: 'POST', headers, body }), b = await second.json();
        expect(second.status).toBe(200);
        expect(b.data).toEqual({ changed: true, id: a.data.id });
        const removed = await fetch(url + '/' + a.data.id, { method: 'DELETE', headers: { ...headers, 'Idempotency-Key': randomUUID() } });
        expect(removed.status).toBe(200);
        expect((await removed.json()).data).toEqual({ changed: true });
        const row = await infra.db.push_devices.findUniqueOrThrow({ where: { id: a.data.id } });
        expect(row.revoked_at).not.toBeNull();
        expect(row.token_cipher.length).toBe(0);
    }
    finally {
        await local.close();
    }
});
