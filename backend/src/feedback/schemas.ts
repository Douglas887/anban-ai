import {z} from 'zod';
import {entrySchema as memoryEntry} from '../memory/schemas';
export const entrySchema=z.object({rating:z.number().int().min(1).max(4).optional(),tag_ids:z.array(z.string().min(1).max(64)).min(1).max(20).refine(v=>new Set(v).size===v.length).optional(),text:z.string().trim().min(1).max(2000).optional(),allow_personalization:z.boolean()}).strict().refine(v=>v.rating!==undefined||!!v.tag_ids?.length||v.text!==undefined);
export const updateSchema=z.object({version:z.number().int().positive().max(2147483646),entry:entrySchema}).strict();
export const analysisSchema=z.object({class:z.enum(['temporary','preference','environment','time','quality']),followup:z.string().trim().min(1).max(2000).optional(),suggestion:memoryEntry.optional()}).strict().refine(v=>!v.suggestion||v.class==='preference');
export type Entry=z.infer<typeof entrySchema>;
