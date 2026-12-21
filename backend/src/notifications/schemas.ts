import { z } from 'zod';
export const category = z.enum(['care', 'schedule', 'activity', 'achievement', 'system']);
export const query = z.object({ category: category.optional(), cursor: z.string().min(1).max(64).optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }).strict();
const time = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).nullable();
export const carePatch = z.object({ enabled: z.boolean().optional(), types: z.array(z.string().min(1).max(48)).max(20).refine(x => new Set(x).size === x.length).optional(), daily_limit: z.number().int().min(0).max(2147483647).optional(), min_gap_min: z.number().int().min(0).max(2147483647).optional(), quiet_start: time.optional(), quiet_end: time.optional(), paused_until: z.iso.datetime({ offset: true }).refine(x => Date.parse(x) > Date.now()).nullable().optional() }).strict().refine(x => Object.keys(x).length > 0).refine(x => (x.quiet_start === undefined) === (x.quiet_end === undefined) && (x.quiet_start === null) === (x.quiet_end === null));
export const pushInput = z.object({ device_id: z.string().min(1).max(128), channel: z.string().min(1).max(32), token: z.string().min(1).max(4096).refine(x => x.trim().length > 0) }).strict();
export type CarePatch = z.infer<typeof carePatch>;
