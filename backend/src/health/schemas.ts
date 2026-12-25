import {z} from 'zod';
import {validDay} from './time';
export const metricSchema=z.enum(['sleep_duration','heart_rate','steps','activity_duration']);
export const dateSchema=z.string().refine(validDay);
export const rangeSchema=z.object({start_date:dateSchema,end_date:dateSchema}).strict();
export const pageSchema=z.object({cursor:z.string().max(2000).optional(),limit:z.coerce.number().int().min(1).max(100).default(20)}).strict();
export const listSchema=rangeSchema.extend(pageSchema.shape);
export const manualSchema=z.object({
 kind:z.enum(['sleep','nap','exercise','energy','fatigue']),
 at:z.iso.datetime({offset:true}).refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).getUTCFullYear()>=1000&&new Date(v).getUTCFullYear()<=9999),
 duration_minutes:z.number().int().min(1).max(10080).optional(),
 description:z.string().trim().min(1).max(2000).optional(),
}).strict();
export const correctionSchema=z.object({
 record_id:z.string().min(1).max(36),metric:metricSchema,kind:z.enum(['invalid','replace','note']),
 value:z.number().finite().nonnegative().max(2147483647).refine(v=>Number(v.toFixed(4))===v).optional(),note:z.string().trim().min(1).max(2000).optional(),version:z.number().int().min(1).max(2147483646),
}).strict().superRefine((v,ctx)=>{
 if(v.kind==='replace'&&v.value===undefined||v.kind!=='replace'&&v.value!==undefined||v.kind==='note'&&!v.note)ctx.addIssue({code:'custom',message:'订正字段冲突'});
 if(v.value!==undefined&&(v.metric==='heart_rate'||v.metric==='steps')&&!Number.isInteger(v.value))ctx.addIssue({code:'custom',message:'计数与心率必须为整数'});
 if(v.metric==='heart_rate'&&v.value===0)ctx.addIssue({code:'custom',message:'心率须为正数'});
});
export const trendSchema=z.object({metric:metricSchema,range:z.enum(['1d','7d','30d','90d','1y']).optional(),start_date:dateSchema.optional(),end_date:dateSchema.optional(),granularity:z.enum(['auto','hour','day','week','month']).default('auto')}).strict().refine(v=>v.range?!v.start_date&&!v.end_date:!!v.start_date&&!!v.end_date);
export type ManualInput=z.infer<typeof manualSchema>;
export type CorrectionInput=z.infer<typeof correctionSchema>;
export type Range=z.infer<typeof rangeSchema>;
export type ListQuery=z.infer<typeof listSchema>;
