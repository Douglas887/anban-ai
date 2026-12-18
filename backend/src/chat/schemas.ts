import {z} from 'zod';
export const idSchema=z.string().min(1).max(36);
export const version=z.number().int().min(1).max(2147483646);
export const text=z.string().trim().min(1).max(16000);
export const files=z.array(idSchema).min(1).max(10).refine(v=>new Set(v).size===v.length);
export const postSchema=z.object({text:text.optional(),file_ids:files.optional(),mode:z.enum(['queue','interrupt'])}).strict().refine(v=>!!v.text||!!v.file_ids?.length);
export const editSchema=z.object({version,text:text.optional(),file_ids:z.array(idSchema).max(10).refine(v=>new Set(v).size===v.length).optional()}).strict().refine(v=>v.text!==undefined||v.file_ids!==undefined);
export type PostInput=z.infer<typeof postSchema>;
export type EditInput=z.infer<typeof editSchema>;
