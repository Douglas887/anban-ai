import { it, expect } from 'vitest';
import { NestFactory } from '@nestjs/core';
import { createModule, configure } from '../src/app';
it('API10 registers ten authenticated routes', async () => {
    const app = await NestFactory.create((createModule as any)({}, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {}), { logger: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    try {
        for (const [method, path] of [['GET', 'notifications'], ['GET', 'notifications/unread-count'], ['GET', 'notifications/x'], ['POST', 'notifications/x/read'], ['POST', 'notifications/read-all'], ['DELETE', 'notifications/x'], ['POST', 'push/devices'], ['DELETE', 'push/devices/x'], ['GET', 'care/settings'], ['PATCH', 'care/settings']]) {
            expect((await fetch((await app.getUrl()) + '/api/v1/' + path, { method })).status, path).toBe(401);
        }
    }
    finally {
        await app.close();
    }
});
import { carePatch } from '../src/notifications/schemas';
it('care pause must be future and strict patches preserve explicit zero/null', () => {
    expect(carePatch.safeParse({ paused_until: '2000-01-01T00:00:00Z' }).success).toBe(false);
    expect(carePatch.parse({ daily_limit: 0, quiet_start: null, quiet_end: null })).toEqual({ daily_limit: 0, quiet_start: null, quiet_end: null });
    for (const x of [{}, { enabled: false, other: true }, { types: ['x', 'x'] }, { quiet_start: null }, { quiet_start: null, quiet_end: '07:00' }])
        expect(carePatch.safeParse(x).success).toBe(false);
});
import { NotificationService } from '../src/notifications/service';
it('care settings default from shared settings row and no GET mutation', async () => { const db = { $transaction: async (f: any) => f({ users: { findUnique: async () => ({ status: 'active', auth_version: 1 }) }, user_sessions: { findUnique: async () => ({ user_id: 'u', auth_version: 1, expires_at: new Date(Date.now() + 100000), absolute_expires_at: new Date(Date.now() + 100000) }) }, user_settings: { findUnique: async () => null } }) }; const s: any = new NotificationService(db, { authorize: async () => ({ id: 'u', version: 1, sessionId: 's' }) }); expect(await s.settings('token')).toEqual({ enabled: false, types: [], daily_limit: 3, min_gap_min: 120, quiet_start: '23:00', quiet_end: '07:00' }); });
import { PushService, TokenCipher } from '../src/notifications/push';
it('push token encryption is randomized and authenticated to binding generation', () => { const c = new TokenCipher(Buffer.alloc(32, 7)); const a = c.encrypt(' opaque token ', 'binding/session/channel/1'), b = c.encrypt(' opaque token ', 'binding/session/channel/1'); expect(a.equals(b)).toBe(false); expect(a.toString()).not.toContain('opaque'); expect(c.decrypt(a, 'binding/session/channel/1')).toBe(' opaque token '); expect(() => c.decrypt(a, 'binding/session/channel/2')).toThrow(); a[14] ^= 1; expect(() => c.decrypt(a, 'binding/session/channel/1')).toThrow(); expect(() => new TokenCipher(Buffer.alloc(31))).toThrow(); });
import { careGate } from '../src/notifications/care';
it('care gate respects local quiet wrap, equal boundaries, pause, zero quota and real elapsed gap', () => { const now = new Date('2026-12-19T04:00:00Z'), s = { care_enabled: true, care_types: ['neutral'], daily_limit: 3, min_gap_min: 120, quiet_start: '23:00', quiet_end: '07:00', timezone: 'Asia/Shanghai', paused_until: null }; expect(careGate(s, 'neutral', now, 0, null)).toBeNull(); expect(careGate({ ...s, daily_limit: 0 }, 'neutral', now, 0, null)).toBe('quota'); expect(careGate(s, 'neutral', new Date('2026-12-19T16:00:00Z'), 0, null)).toBe('quiet'); expect(careGate({ ...s, quiet_start: '12:00', quiet_end: '12:00' }, 'neutral', now, 0, null)).toBeNull(); expect(careGate(s, 'neutral', now, 0, new Date(+now - 1000))).toBe('gap'); expect(careGate({ ...s, care_enabled: false }, 'neutral', now, 0, null)).toBe('disabled'); });
it('trusted transaction publisher refuses an unregistered source rather than inventing a notice', async () => { const s: any = new NotificationService({} as any, {} as any), tx: any = { users: { findUnique: async () => ({ status: 'active', auth_version: 1 }) }, user_sessions: { findUnique: async () => ({ user_id: 'u', auth_version: 1, expires_at: new Date(Date.now() + 100000), absolute_expires_at: new Date(Date.now() + 100000) }) } }; await expect(s.publishInTransaction(tx, { id: 'u', sessionId: 's', version: 1 }, { category: 'system', event_key: 'event', title: 't', body: 'b', source: { kind: 'unknown', id: 'u', version: 1 } })).rejects.toMatchObject({ status: 409 }); });
it('last expired sending attempt becomes terminal so it cannot starve recovery', async () => { const row: any = { id: 'delivery', status: 'sending', attempt: 3, generation: 1, lease_until: new Date(0) }; const tx: any = { $queryRaw: async () => [], notifications: { findUniqueOrThrow: async () => ({}) }, push_devices: { findFirst: async () => ({ generation: 1, session: {} }) }, notification_deliveries: { findFirst: async () => row, update: async ({ data }: any) => Object.assign(row, data) } }; const db: any = { notifications: { findUnique: async () => ({ user_id: 'u' }) }, $transaction: async (f: any) => f(tx) }, p = new PushService(db, {} as any); await p.deliver('notice', 'binding'); expect(row.status).toBe('exhausted'); });
import { MemoryService } from '../src/memory/service';
it('chat candidate source fails closed when inherited care proof is revoked', async () => { const memory = new MemoryService({} as any, {} as any, () => new Date(), async () => false), task = { care_refs: ['care'], feedback_version: null, state: 'completed', input_message_id: 'prompt', input_version: 1, conversation_epoch: 1, conversation: { content_epoch: 1 } }, m = { id: 'answer', sender: 'assistant', status: 'completed', is_selected: true, version: 2, parent: { id: 'prompt', version: 1 }, generation: task }, tx: any = { messages: { findFirst: async () => m }, users: { findUniqueOrThrow: async () => ({}) } }; expect(await memory.sourceValid(tx, 'u', { source_message_id: 'answer', source_version: 2 } as any)).toBe(false); });
import { CareScheduler } from '../src/notifications/queue';
it('scheduler shutdown waits for the aborted push recovery final SQL write', async () => {
    let release!: () => void, entered!: () => void;
    const ready = new Promise<void>(r => entered = r), pending = new Promise<void>(r => release = r), q: any = Object.create(CareScheduler.prototype);
    q.care = { clock: () => new Date(), db: { care_tasks: { findMany: async () => [] } }, onModuleDestroy: () => { } };
    q.push = { recover: async () => { entered(); await pending; }, onModuleDestroy: () => { } };
    q.worker = { close: async () => { } };
    q.queue = { close: async () => { } };
    const recover = q.recover();
    await ready;
    let done = false;
    const close = q.onModuleDestroy().then(() => done = true);
    await new Promise(r => setTimeout(r, 10));
    try {
        expect(done).toBe(false);
    }
    finally {
        release();
        await recover;
        await close;
    }
    expect(done).toBe(true);
});
it('care types reject case variants of registered rule codes without silently normalizing', async () => { const tx: any = { care_rules: { count: async () => 1, findMany: async () => [{ code: 'neutral' }] }, user_settings: { upsert: async () => ({ care_types: ['NEUTRAL'], quiet_start: null, quiet_end: null }) }, care_tasks: { updateMany: async () => ({ count: 0 }) } }, s = new NotificationService({} as any, {} as any); s.access.write = async (_t, _op, _key, _input, fn) => fn(tx, 'u'); await expect(s.patch('token', { types: ['NEUTRAL'] }, 'key')).rejects.toMatchObject({ status: 400 }); });
