import {Prisma,PrismaClient,timetable_import_tasks,files} from '@prisma/client';
import Redis from 'ioredis';
import {Queue,Worker,Job} from 'bullmq';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ApiError} from '../auth/store';
import {Actor,CalendarAccess,Tx,json,canonical,missing,conflict} from './access';
import {CourseItem,TermInput,courseSchema,courseItemSchema} from './schemas';
import {TermData,Occurrence,expandCourses,conflictingCourseIds} from './engine';
import {addDays,midnight} from '../health/time';
export type RecognizeContext={actor:Actor;semester_version:number;user_id:string;semester_id:string;semester:TermInput;courses:CourseItem[];files:{id:string;mime:string;storage:string;object_key:string;size_bytes:number}[]};
export interface TimetableRecognizer{recognize(context:RecognizeContext,signal:AbortSignal):Promise<unknown>;}
export const confirmSchema=z.object({import_id:z.string().min(1).max(36),version:z.number().int().min(1).max(2147483646),mode:z.enum(['merge','replace']),courses:z.array(courseItemSchema).max(300),remove_ids:z.array(z.string().min(1).max(36)).max(300).default([]),confirmed:z.literal(true)}).strict();
export type ConfirmInput=z.infer<typeof confirmSchema>;
type Context={term:(tx:Tx,user:string,id:string)=>Promise<TermData>;busy:(tx:Tx,user:string,start:Date,end:Date)=>Promise<Occurrence[]>;apply:(tx:Tx,user:string,task:timetable_import_tasks,input:ConfirmInput)=>Promise<unknown>};
const draftTime=z.object({weekday:z.number().int().min(1).max(7).optional(),first_slot:z.number().int().min(1).max(24).optional(),last_slot:z.number().int().min(1).max(24).optional(),weeks:z.array(z.number().int().min(1).max(52)).max(52).optional(),location:z.string().max(128).optional()}).strict();
const recognitionSchema=z.object({courses:z.array(z.object({id:z.string().max(80).optional(),name:z.string().trim().min(1).max(100).optional(),teacher:z.string().max(64).optional(),times:z.array(draftTime).max(32).optional()}).strict()).max(300),issues:z.array(z.object({field:z.string().max(200),reason:z.string().max(500),confidence:z.number().min(0).max(1).optional()}).strict()).max(1000).default([])}).strict();
const normalizeName=(v:string)=>v.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
export class TimetableImports{
 readonly queue:Queue;
 private worker?:Worker;
 private closing=false;
 private shutdown?:Promise<void>;
 constructor(private db:PrismaClient,private access:CalendarAccess,redis:Redis,private context:Context,private clock:()=>Date,private recognizer?:TimetableRecognizer){
  const o=redis.options,connection={host:o.host,port:o.port,username:o.username,password:o.password,db:o.db,tls:o.tls};
  this.queue=new Queue('anban-timetable-import',{connection:{...connection,maxRetriesPerRequest:1,commandTimeout:3000}});this.queue.on('error',()=>{});
  if(recognizer){this.worker=new Worker('anban-timetable-import',job=>this.process(job),{connection:{...connection,maxRetriesPerRequest:null},concurrency:2});this.worker.on('error',()=>{});}
 }
 async imageFiles(tx:Tx,user:string,ids:string[]){
  const unique=[...new Set(ids)];if(!unique.length||unique.length>10)throw new ApiError(413,15002,'图片数量超出限制');
  const rows=await tx.files.findMany({where:{id:{in:unique},user_id:user,status:'ready',purpose:'timetable',mime:{in:['image/jpeg','image/png','image/webp']},OR:[{expires_at:null},{expires_at:{gt:this.clock()}}]}});
  if(rows.length!==unique.length)throw new ApiError(400,90001,'图片不可用或不属于本人');
  if(rows.some(f=>f.size_bytes<=0n||f.size_bytes>10485760n)||rows.reduce((n,f)=>n+f.size_bytes,0n)>41943040n)throw new ApiError(413,15002,'图片声明大小超出限制');
  return rows;
 }
 recognize(token:string,input:{semester_id:string;file_ids:string[]},key:string){
  return this.start(token,{...input,file_ids:[...new Set(input.file_ids)].sort()},key);
 }
 private async start(token:string,input:{semester_id:string;file_ids:string[]},key:string){
  const actor=await this.access.auth.authorize(token);
  const result=await this.access.write(token,'calendar.import.recognize',key,input,async(tx,user)=>{
   const term=await this.context.term(tx,user,input.semester_id);await this.imageFiles(tx,user,input.file_ids);
   if(!this.recognizer)throw new ApiError(503,20001,'课表识别能力尚未接入');
   const row=await tx.timetable_import_tasks.create({data:{id:randomUUID(),semester_id:term.id,base_version:term.version,requested_auth_version:actor.version,requested_session_id:actor.sessionId,snapshot:json(term.courses),expires_at:new Date(+this.clock()+86400000)}});
   await tx.timetable_import_files.createMany({data:input.file_ids.map(file_id=>({task_id:row.id,file_id}))});return this.view(row);
  }) as any;
  await this.access.read(token,async(tx,user)=>{const row=await tx.timetable_import_tasks.findFirst({where:{id:result.id,semester:{user_id:user}}});if(!row)return missing();if(row.requested_auth_version!==actor.version||row.requested_session_id!==actor.sessionId||+row.expires_at<=+this.clock())return conflict();});
  await this.enqueue(result.id);return result;
 }
 private view(row:timetable_import_tasks){
  const expired=+row.expires_at<=+this.clock(),status=expired&&row.status!=='imported'?'failed':row.status==='running'?'queued':row.status;
  return {id:row.id,version:row.base_version,status,...(expired&&status!=='imported'?{error_code:15003}:row.error_code?{error_code:row.error_code}:{}),...(!expired&&row.draft?{courses:row.draft}:{}),...(!expired&&row.issues?{issues:row.issues}:{}),...(!expired&&row.diff?{diff:row.diff}:{})};
 }
 status(token:string,id:string){return this.access.read(token,async(tx,user)=>{const row=await tx.timetable_import_tasks.findFirst({where:{id,semester:{user_id:user}}});if(!row)return missing();return this.view(row);});}
 async confirm(token:string,input:ConfirmInput,key:string){
  const actor=await this.access.auth.authorize(token);
  return this.access.write(token,'calendar.import.confirm',key,input,async(tx,user)=>{
   const task=await tx.timetable_import_tasks.findFirst({where:{id:input.import_id,semester:{user_id:user}},include:{files:true}});
   if(!task)return missing();
   if(task.status!=='ready'||+task.expires_at<=+this.clock()||task.requested_auth_version!==actor.version||task.requested_session_id!==actor.sessionId)return conflict();
   await this.imageFiles(tx,user,task.files.map(f=>f.file_id));
   const result=await this.context.apply(tx,user,task,input);
   await tx.timetable_import_tasks.update({where:{id:task.id},data:{status:'imported',mode:input.mode,error_code:null}});
   await tx.timetable_import_files.deleteMany({where:{task_id:task.id,file:{keep_original:false}}});return result;
  });
 }
 private async enqueue(id:string){try{if(!await this.queue.getJob(id))await this.queue.add('recognize',{id},{jobId:id,attempts:3,backoff:{type:'exponential',delay:1000},removeOnComplete:{age:86400},removeOnFail:{age:86400}});}catch{}}
 async recover(){
  if(this.closing)return;
  const expired=await this.db.timetable_import_tasks.findMany({where:{expires_at:{lte:this.clock()},OR:[{draft:{not:Prisma.DbNull}},{snapshot:{not:Prisma.DbNull}},{files:{some:{}}}]},include:{semester:{select:{user_id:true}}},take:50});
  for(const task of expired)await this.access.user(task.semester.user_id,async tx=>{
   const row=await tx.timetable_import_tasks.findUnique({where:{id:task.id}});if(!row||+row.expires_at>+this.clock())return;
   await tx.timetable_import_files.deleteMany({where:{task_id:row.id}});
   await tx.timetable_import_tasks.update({where:{id:row.id},data:{status:row.status==='imported'?'imported':'failed',error_code:row.status==='imported'?null:15003,draft:Prisma.DbNull,snapshot:Prisma.DbNull,diff:Prisma.DbNull,issues:Prisma.DbNull}});
  });
  if(!this.worker)return;
  const tasks=await this.db.timetable_import_tasks.findMany({where:{status:'queued',expires_at:{gt:this.clock()}},orderBy:{created_at:'asc'},take:50});
  await Promise.all(tasks.map(t=>this.enqueue(t.id)));
 }
 private async verifyTask(tx:Tx,row:timetable_import_tasks,user:string){
  if(+row.expires_at<=+this.clock())throw new ApiError(409,15003,'识别草稿已过期');
  await this.access.verify(tx,{id:user,version:row.requested_auth_version,sessionId:row.requested_session_id});
  const term=await this.context.term(tx,user,row.semester_id);if(term.version!==row.base_version)return conflict();return term;
 }
 private draft(result:unknown,current:CourseItem[]){
  const parsed=recognitionSchema.safeParse(result);if(!parsed.success)throw new ApiError(422,20003,'识别结果字段无法验证');
  const issues=[...parsed.data.issues],seen=new Set<string>();
  const courses=parsed.data.courses.map(c=>{
   const matches=current.filter(old=>c.name&&normalizeName(old.course.name)===normalizeName(c.name)),byId=current.find(old=>old.id===c.id);
   let id=byId?.id??(matches.length===1?matches[0].id:'new:'+randomUUID());
   if(seen.has(id)){id='new:'+randomUUID();issues.push({field:id,reason:'重复课程需要本人校对',confidence:0});}seen.add(id);
   const {id:ignored,...course}=c;
   if(!courseSchema.safeParse(course).success)issues.push({field:id,reason:'课程字段不完整，请本人补全',confidence:0});
   return {id,...course};
  });
  const added:string[]=[],changed:string[]=[],unchanged:string[]=[];
  for(const item of courses){const old=current.find(c=>c.id===item.id),{id,...course}=item;if(!old)added.push(id);else (canonical(old.course)===canonical(course)?unchanged:changed).push(id);}
  return {courses,issues,diff:{added,changed,unchanged,absent:current.filter(c=>!seen.has(c.id)).map(c=>c.id)}};
 }
 private async invoke(context:RecognizeContext){
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([this.recognizer!.recognize(context,controller.signal),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new ApiError(504,20004,'课表识别超时'));},30000);})]);}
  finally{if(timer)clearTimeout(timer);controller.abort();}
 }
 private async preview(tx:Tx,user:string,term:TermData,draft:ReturnType<TimetableImports['draft']>){
  const start=midnight(term.details.starts_on,term.details.timezone),end=midnight(addDays(term.details.starts_on,term.details.weeks*7),term.details.timezone),proposed:Occurrence[]=[];
  for(const item of draft.courses){
   const {id,...course}=item,parsed=courseSchema.safeParse(course);if(!parsed.success)continue;
   if(parsed.data.times.some(t=>t.weeks.some(w=>w>term.details.weeks)||!term.details.slots.some(s=>s.slot===t.first_slot)||!term.details.slots.some(s=>s.slot===t.last_slot))){draft.issues.push({field:id,reason:'课程节次或周数不属于当前学期',confidence:0});continue;}
   const old=term.courses.find(c=>c.id===id),exceptions=term.exceptions.filter(e=>e.course_id===id&&canonical(old?.course.times[e.schedule_index??0])===canonical(parsed.data.times[e.schedule_index??0]));
   try{proposed.push(...expandCourses([{...term,courses:[{id,course:parsed.data}],exceptions}],start,end));}
   catch(error){if(!(error instanceof ApiError))throw error;draft.issues.push({field:id,reason:'课程时间无法完整展开，请本人校对',confidence:0});}
   if(proposed.length>20000)throw new ApiError(422,14003,'识别草稿展开数量超过上限');
  }
  const ids=new Set(draft.courses.map(c=>c.id)),existing=(await this.context.busy(tx,user,start,end)).filter(o=>o.kind!=='course'||!ids.has(o.id));
  for(const id of conflictingCourseIds(proposed,existing))draft.issues.push({field:id,reason:'课程时间与现有安排或其他识别课程重叠，请本人校对',confidence:0});
  return draft;
 }
 private async process(job:Job){
  const initial=await this.db.timetable_import_tasks.findUnique({where:{id:job.data.id},include:{semester:{select:{user_id:true}}}});
  if(!initial||['ready','failed','imported'].includes(initial.status))return;
  const user=initial.semester.user_id;let attempt=0;
  try{
   const claim=await this.access.user(user,async tx=>{
    const task=await tx.timetable_import_tasks.findUniqueOrThrow({where:{id:initial.id}});if(!['queued','running'].includes(task.status))return undefined;
    if(task.attempts>=3)throw new ApiError(503,20001,'识别尝试次数已达到限制');
    const term=await this.verifyTask(tx,task,user),links=await tx.timetable_import_files.findMany({where:{task_id:task.id}}),files=await this.imageFiles(tx,user,links.map(f=>f.file_id));
    const next=task.attempts+1;await tx.timetable_import_tasks.update({where:{id:task.id},data:{attempts:next,status:'running',error_code:null}});
    return {attempt:next,context:{actor:{id:user,sessionId:task.requested_session_id,version:task.requested_auth_version},semester_version:term.version,user_id:user,semester_id:term.id,semester:term.details,courses:term.courses,files:files.map(f=>({id:f.id,mime:f.mime,storage:f.storage,object_key:f.object_key,size_bytes:Number(f.size_bytes)}))}};
   });
   if(!claim)return;attempt=claim.attempt;const result=await this.invoke(claim.context);
   await this.access.user(user,async tx=>{
    const task=await tx.timetable_import_tasks.findUniqueOrThrow({where:{id:initial.id}});if(task.status!=='running'||task.attempts!==attempt)return;
    const term=await this.verifyTask(tx,task,user),links=await tx.timetable_import_files.findMany({where:{task_id:task.id}});await this.imageFiles(tx,user,links.map(f=>f.file_id));
    const draft=await this.preview(tx,user,term,this.draft(result,term.courses));await tx.timetable_import_tasks.update({where:{id:task.id},data:{status:'ready',draft:json(draft.courses),issues:json(draft.issues),diff:json(draft.diff),error_code:null}});
   });
  }catch(error){
   const code=error instanceof ApiError?error.code:20001,retry=[20001,20004].includes(code)&&(attempt?attempt<3:job.attemptsMade+1<3);
   await this.access.user(user,async tx=>{const row=await tx.timetable_import_tasks.findUnique({where:{id:initial.id}});if(!row||!['queued','running'].includes(row.status)||attempt&&row.attempts!==attempt)return;await tx.timetable_import_tasks.update({where:{id:row.id},data:{status:retry?'queued':'failed',error_code:code}});});
   if(retry)throw Error('timetable recognition retry required');
  }
 }
 close(){this.closing=true;return this.shutdown??=(async()=>{await this.worker?.close();await this.queue.close();})();}
}
