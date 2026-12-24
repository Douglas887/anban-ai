import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {entrySchema,type Entry} from '../memory/schemas';
import type {MemoryView} from '../memory/service';
import type {Actor} from '../calendar/access';
import type {TimetableRecognizer} from '../calendar/imports';
import {ApiError} from '../auth/store';
import {AiClient,Fetch} from './client';
import {AiConfig} from './config';
import {taskToken} from './auth';

type Access={url:string;expires_at:string};

// Independent jobs receive no API12 grants. Pass only the fields allowed by API11.
export class AiJobs {
 private readonly client:AiClient;
 constructor(private readonly config:AiConfig,request:Fetch=fetch){
  this.client=new AiClient(config,request);
 }
 private async run(path:string,user:string,timezone:string,body:object,signal:AbortSignal,extra:{scene?:unknown;memories?:MemoryView[]}={}){
  const task_id=randomUUID();
  const context={task_id,now:new Date().toISOString(),timezone,tools:[],...extra};
  const grant=await taskToken(this.config,{sub:user,task_id,grant_version:1,expires_at:Date.now()+60000});
  return this.client.json(path,signal,{context,...body},grant);
 }
 private care(path:string,value:unknown,body:object,signal=AbortSignal.timeout(25000)){
  const {user,timezone,scene}=z.object({
   user:z.string().min(1),timezone:z.string().min(1),
   scene:z.object({scene:z.string(),muted:z.boolean(),until:z.string().optional()})
  }).parse(value);
  return this.run(path,user,timezone,body,signal,{scene});
 }
 evaluate(value:unknown,trigger:string,signal?:AbortSignal){
  return this.care('care/evaluate',value,{trigger},signal);
 }
 generate(value:unknown,reason_code:string,signal?:AbortSignal){
  return this.care('care/generate',value,{reason_code},signal);
 }
 async extract(user:string,timezone:string,text:string,memories:MemoryView[],signal:AbortSignal){
  const response=await this.run('memory/extract',user,timezone,{turns:[{role:'user',text}]},signal,{memories});
  return z.array(entrySchema).max(10).parse(response);
 }
 async conflicts(user:string,timezone:string,proposal:Entry,memories:MemoryView[],signal:AbortSignal){
  if(!memories.length)return [];
  const response=await this.run('memory/conflicts',user,timezone,{proposal},signal,{memories});
  const {matches}=z.object({matches:z.array(z.string()).max(50)}).parse(response);
  return matches.map(id=>{
   const found=memories.find(m=>m.id===id);
   if(!found)throw new ApiError(502,20003,'Invalid memory reference');
   return {target_id:found.id,target_version:found.version};
  });
 }
 async summary(user:string,timezone:string,prior:{seq:number;role:string;text:string}[],signal:AbortSignal){
  const rows=prior.filter(r=>r.text.trim());
  if(!rows.length)return;
  const value=await this.run('chat/summary',user,timezone,{
   from_seq:rows[0].seq,to_seq:rows[rows.length-1].seq,
   turns:rows.map(({role,text})=>({role,text}))
  },AbortSignal.any([signal,AbortSignal.timeout(15000)]));
  return z.object({summary:z.string().trim().min(1).max(16000)}).parse(value).summary;
 }
 analyze(feedback:unknown,user:string,timezone='Asia/Shanghai'){
  return this.run('feedback/analyze',user,timezone,{feedback},AbortSignal.timeout(25000));
 }
 timetable(access:(actor:Actor,id:string)=>Promise<Access>):TimetableRecognizer{
  return {recognize:async (input,signal)=>{
   const images=await Promise.all(input.files.map(f=>access(input.actor,f.id)));
   if(!images.length||images.length>3||images.some(i=>!i.url.startsWith('https://')||
       !(Date.parse(i.expires_at)>Date.now())))throw new ApiError(503,20001,'课表图片不可用');
   const semester={id:input.semester_id,version:input.semester_version,details:input.semester};
   return this.run('timetable/recognize',input.user_id,input.semester.timezone,{images,semester},signal);
  }};
 }
}
