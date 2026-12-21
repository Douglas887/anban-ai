import { Interval } from '@nestjs/schedule';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { CareService } from './care';
import { PushService } from './push';
export class CareScheduler {
    readonly queue: Queue;
    private worker: Worker;
    private closing = false;
    private recovery?: Promise<void>;
    private shutdown?: Promise<void>;
    constructor(readonly care: CareService, redis: Redis, readonly push?: PushService, name = 'anban-care') {
        const o = redis.options, connection = { host: o.host, port: o.port, username: o.username, password: o.password, db: o.db, tls: o.tls };
        this.queue = new Queue(name, { connection: { ...connection, maxRetriesPerRequest: 1, commandTimeout: 3000 } });
        this.queue.on('error', () => { });
        this.worker = new Worker(name, job => care.process(job.data.id), { connection: { ...connection, maxRetriesPerRequest: null }, concurrency: 4 });
        this.worker.on('error', () => { });
    }
    @Interval(15000)
    recover() {
        if (this.closing)
            return Promise.resolve();
        return this.recovery ??= (this.scan().finally(() => { this.recovery = undefined; }));
    }
    private async scan() {
        const now = this.care.clock();
        const tasks = await this.care.db.care_tasks.findMany({ where: { due_at: { lte: now }, OR: [{ status: 'queued' }, { status: 'evaluating', lease_until: { lte: now } }] }, orderBy: [{ due_at: 'asc' }, { id: 'asc' }], take: 100 });
        for (const t of tasks) {
            if (this.closing)
                break;
            try {
                const job = await this.queue.getJob(t.id), state = await job?.getState();
                if (job && (state === 'completed' || state === 'failed'))
                    await job.remove();
                if (!job || state === 'completed' || state === 'failed')
                    await this.queue.add('care', { id: t.id }, { jobId: t.id, removeOnComplete: true, removeOnFail: true });
            }
            catch { /* SQL remains authoritative; the next scan retries enqueue. */ }
        }
        if (!this.closing)
            await this.push?.recover();
    }
    onModuleDestroy() {
        this.closing = true;
        return this.shutdown ??= (async () => {
            this.care.onModuleDestroy();
            this.push?.onModuleDestroy();
            try {
                await this.recovery?.catch(() => { });
                await this.worker.close();
            }
            finally {
                await this.queue.close();
            }
        })();
    }
}
