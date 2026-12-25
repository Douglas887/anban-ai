import {jwtVerify} from 'jose';
import {z} from 'zod';
import {ApiError} from '../auth/store';
import {ToolsConfig} from './config';
export const denied=():never=>{throw new ApiError(403,20002,'工具授权不可用');};
export const invalid=():never=>{throw new ApiError(422,20003,'工具或参数无效');};
export const scopeSchema=z.object({tools:z.array(z.string().min(1)).max(22).default([]),metrics:z.array(z.enum(['sleep_duration','heart_rate','steps','activity_duration'])).max(4).default([]),start_date:z.iso.date().optional(),end_date:z.iso.date().optional(),allow_details:z.boolean().default(false),memory_ids:z.array(z.string().min(1)).max(100).default([]),authorization_id:z.string().optional(),authorization_generation:z.number().int().nonnegative().optional()}).strict();
export type TaskScope=z.infer<typeof scopeSchema>;
export async function verifyCredentials(c:ToolsConfig,authorization:string|undefined,grant:string|undefined){
 try{
  if(!authorization?.startsWith('Bearer ')||!grant)return denied();
  const key=(s:string)=>new TextEncoder().encode(s);
  const service=(await jwtVerify(authorization.slice(7),key(c.serviceSecret),{algorithms:['HS256'],issuer:c.issuer,audience:c.audience,subject:c.caller,requiredClaims:['iat','exp','sub']})).payload;
  const task=(await jwtVerify(grant,key(c.taskSecret),{algorithms:['HS256'],issuer:c.taskIssuer,audience:c.taskAudience,requiredClaims:['iat','exp','sub']})).payload;
  for(const p of [service,task])if(!p.iat||!p.exp||p.iat>Date.now()/1000+1)return denied();
  if(task.exp!-task.iat!>120||task.exp!>Date.now()/1000+120)return denied();
  if(!task.sub||typeof task.task_id!=='string'||!Number.isSafeInteger(task.grant_version)||(task.grant_version as number)<=0)return denied();
  const {sub,task_id,grant_version,iat,exp,iss,aud,...scope}=task;
  return {sub,task_id,grant_version:grant_version as number,exp:exp!,scope:scopeSchema.parse(scope)};
 }catch{return denied();}
}
