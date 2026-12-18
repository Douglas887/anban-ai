import {z} from 'zod';
export const keySchema=z.string().uuid().transform(v=>v.toLowerCase());
const clock=z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
export const profilePatch=z.object({
 nickname:z.string().trim().min(1).max(64).nullable().optional(),
 avatar_file_id:z.string().min(1).max(36).nullable().optional(),
 grade:z.string().trim().min(1).max(32).nullable().optional(),
 bio:z.string().max(2000).nullable().optional(),
 wake_time:clock.nullable().optional(),sleep_time:clock.nullable().optional(),
}).strict().refine(v=>Object.keys(v).length>0);
export const choices=z.object({preset_ids:z.array(z.string().min(1).max(64)).max(50),custom:z.array(z.string().trim().min(1).max(80)).max(50)}).strict();
export const goalChoices=choices.extend({custom:z.array(z.string().trim().min(1).max(160)).max(50)});
export const settingsPatch=z.object({timezone:z.string().min(1).max(64).optional(),preview:z.enum(['full','summary','private']).optional(),push_enabled:z.boolean().optional(),feedback_use:z.boolean().optional()}).strict().refine(v=>Object.keys(v).length>0);
export const guide=z.object({status:z.enum(['pending','skipped','completed']),step:z.string().min(1).max(40).optional()}).strict();
export type ProfilePatch=z.infer<typeof profilePatch>;
export type Choice=z.infer<typeof choices>;
export type SettingsPatch=z.infer<typeof settingsPatch>;
export type Guide=z.infer<typeof guide>;
export const normalize=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
