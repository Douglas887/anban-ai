import {z} from 'zod';
import {dateSchema} from '../health/schemas';
import {localDay} from '../health/time';
export const timezoneSchema=z.string().min(1).max(64).refine(v=>{try{new Intl.DateTimeFormat('en',{timeZone:v});return true;}catch{return false;}});
export const versionSchema=z.number().int().min(1).max(2147483646);
const id=z.string().min(1).max(36),clock=z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
export const instantSchema=z.iso.datetime({offset:true}).refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).getUTCFullYear()>=1000&&new Date(v).getUTCFullYear()<=9999);
export const slotSchema=z.object({slot:z.number().int().min(1).max(24),start:clock,end:clock}).strict().refine(v=>v.start<v.end);
export const termSchema=z.object({name:z.string().trim().min(1).max(80),starts_on:dateSchema,weeks:z.number().int().min(1).max(52),timezone:timezoneSchema,slots:z.array(slotSchema).min(1).max(24)}).strict().superRefine((v,ctx)=>{
 const slots=[...v.slots].sort((a,b)=>a.slot-b.slot);
 if(new Set(slots.map(s=>s.slot)).size!==slots.length||slots.some((s,i)=>i>0&&s.start<slots[i-1].end))ctx.addIssue({code:'custom',message:'节次须唯一且按编号不重叠'});
}).transform(v=>({...v,slots:[...v.slots].sort((a,b)=>a.slot-b.slot)}));
export const classTimeSchema=z.object({weekday:z.number().int().min(1).max(7),first_slot:z.number().int().min(1).max(24),last_slot:z.number().int().min(1).max(24),weeks:z.array(z.number().int().min(1).max(52)).min(1).max(52).transform(a=>[...new Set(a)].sort((a,b)=>a-b)),location:z.string().trim().max(128).optional()}).strict().refine(v=>v.first_slot<=v.last_slot);
export const courseSchema=z.object({name:z.string().trim().min(1).max(100),teacher:z.string().trim().max(64).optional(),times:z.array(classTimeSchema).min(1).max(32)}).strict();
export const courseItemSchema=z.object({id:z.string().min(1).max(80),course:courseSchema,version:versionSchema.optional()}).strict();
export const exceptionSchema=z.object({course_id:id,schedule_index:z.number().int().min(0).max(31).optional(),kind:z.enum(['cancel','move','add']),original_day:dateSchema.optional(),start:instantSchema.optional(),end:instantSchema.optional(),location:z.string().trim().max(128).optional(),version:versionSchema}).strict().superRefine((v,ctx)=>{
 if(v.kind!=='add'&&!v.original_day||v.kind!=='cancel'&&(!v.start||!v.end)||v.kind==='cancel'&&(v.start||v.end)||v.start&&v.end&&(Date.parse(v.end)<=Date.parse(v.start)||Date.parse(v.end)-Date.parse(v.start)>86400000))ctx.addIssue({code:'custom',message:'课次例外字段无效'});
});
export const repeatSchema=z.object({frequency:z.enum(['daily','weekly']),weekdays:z.array(z.number().int().min(1).max(7)).min(1).max(7).transform(a=>[...new Set(a)].sort((a,b)=>a-b)).optional(),until:dateSchema.optional()}).strict().refine(v=>v.frequency!=='daily'||!v.weekdays);
export const eventInputSchema=z.object({title:z.string().trim().min(1).max(150),start:instantSchema,end:instantSchema,timezone:timezoneSchema,repeat:repeatSchema.optional(),reminder_minutes:z.number().int().min(0).max(10080).optional(),mute_care:z.boolean(),location:z.string().trim().max(128).optional()}).strict().superRefine((v,ctx)=>{
 if(Date.parse(v.end)<=Date.parse(v.start)||Date.parse(v.end)-Date.parse(v.start)>7*86400000)ctx.addIssue({code:'custom',message:'日程须为正时长且不超过7天'});
 if(v.repeat?.until&&v.repeat.until<localDay(new Date(v.start),v.timezone))ctx.addIssue({code:'custom',message:'重复结束日期早于开始'});
});
export const eventCreateSchema=z.object({event:eventInputSchema,allow_conflict:z.boolean()}).strict();
export const eventUpdateSchema=eventCreateSchema.extend({scope:z.enum(['single','future','all']),occurrence_date:dateSchema,version:versionSchema});
export const rangeSchema=z.object({start_date:dateSchema,end_date:dateSchema}).strict();
export type TermInput=z.infer<typeof termSchema>;
export type CourseInput=z.infer<typeof courseSchema>;
export type CourseItem=z.infer<typeof courseItemSchema>;
export type CourseException=z.infer<typeof exceptionSchema>;
export type EventInput=z.infer<typeof eventInputSchema>;
export type EventUpdate=z.infer<typeof eventUpdateSchema>;
