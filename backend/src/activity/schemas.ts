import {z} from 'zod';
import {ApiError} from '../auth/store';
import {instantSchema,timezoneSchema,versionSchema} from '../calendar/schemas';
export const filtersSchema=z.object({available_minutes:z.number().int().min(1).max(10080).optional(),location:z.enum(['indoor','outdoor','any']).optional(),intensity:z.enum(['low','moderate','high','any']).optional(),social_mode:z.enum(['solo','group','any']).optional(),energy_level:z.enum(['low','medium','high','any']).optional(),interests:z.array(z.string().trim().min(1).max(80)).max(30).optional(),explore_new:z.boolean().optional(),description:z.string().trim().max(2000).optional()}).strict();
export type Filters=z.infer<typeof filtersSchema>;
export const pageSchema=z.object({page:z.coerce.number().int().min(1).max(100000).default(1),page_size:z.coerce.number().int().min(1).max(100).default(20)}).strict();
export const cursorSchema=z.object({cursor:z.string().uuid().optional(),limit:z.coerce.number().int().min(1).max(100).default(20)}).strict();
export const acceptSchema=z.object({planned_minutes:z.number().int().min(1).max(10080).optional()}).strict();
export const versionBody=z.object({version:versionSchema}).strict();
export const switchSchema=versionBody.extend({switch_from:z.string().uuid().optional(),switch_version:versionSchema.optional()}).refine(x=>!!x.switch_from===!!x.switch_version);
export const completeSchema=versionBody.extend({confirmed:z.literal(true),note:z.string().trim().max(2000).optional(),file_ids:z.array(z.string().uuid()).max(10).refine(x=>new Set(x).size===x.length).optional()});
export const scheduleSchema=z.object({start:instantSchema,end:instantSchema,timezone:timezoneSchema,reminder_minutes:z.number().int().min(0).max(10080).optional(),allow_conflict:z.boolean()}).strict().refine(x=>Date.parse(x.end)>Date.parse(x.start)&&Date.parse(x.end)-Date.parse(x.start)<=7*86400000);
export function elapsedMilliseconds(banked:number,segment:Date|null,now:Date){if(segment&&+now<+segment)throw new ApiError(409,90004,'服务器时间早于计时起点');const n=banked+(segment?+now-+segment:0);if(!Number.isSafeInteger(n)||n>2147483647*1000)throw new ApiError(409,90004,'累计时间超出范围');return n;}
