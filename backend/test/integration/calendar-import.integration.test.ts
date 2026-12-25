import 'reflect-metadata';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {randomUUID} from 'node:crypto';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {ApiError} from '../../src/auth/store';
import {CalendarService} from '../../src/calendar/service';
import {createModule,configure} from '../../src/app';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let app:any,infra:Infrastructure,service:CalendarService,base:string,token:string,other:string,uid:string,otherId:string,termId:string,originalId:string,fileId:string,task:any,mode='normal';
let now=new Date('2027-01-01T00:00:00Z'),gate:(()=>Promise<void>)|undefined,retryOnce=false;
const term={name:'截图测试',starts_on:'2027-01-04',weeks:4,timezone:'Asia/Shanghai',slots:[{slot:1,start:'08:00',end:'08:45'}]};
const original={name:'原有课程',times:[{weekday:1,first_slot:1,last_slot:1,weeks:[1]}]};
const programming={name:'编程',times:[{weekday:2,first_slot:1,last_slot:1,weeks:[1]}]};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function call(path:string,method='GET',body?:unknown,key?:string,as=token){const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+as,...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
async function ready(id:string){for(let i=0;i<200;i++){const r=await call('/timetable/imports/'+id);if(['ready','failed','imported'].includes(r.body.data?.status))return r.body.data;await sleep(100);}throw Error('Import timeout');}
async function recognize(){const r=await call('/timetable/recognize','POST',{semester_id:termId,file_ids:[fileId]},randomUUID());expect(r.status).toBe(202);return ready(r.body.data.id);}
beforeAll(async()=>{
 infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();const auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);
 const recognizer={async recognize(context:any,_signal:AbortSignal){await gate?.();if(retryOnce){retryOnce=false;throw new ApiError(503,20001,'test upstream unavailable');}return {courses:mode==='changed-exception'?[{id:context.courses[0].id,name:'移时课程',times:[{weekday:1,first_slot:2,last_slot:2,weeks:[1]}]}]:mode==='incomplete'?[{name:'待补全'}]:mode==='invalid-preview'?[{name:'冲突预览',times:original.times},{name:'超出学期',times:[{weekday:2,first_slot:2,last_slot:2,weeks:[5]}]}]:[programming],issues:[]};}};
 service=new CalendarService(infra.db,auth,infra.redis,()=>new Date(now),recognizer);
 app=await NestFactory.create(createModule(auth,undefined,undefined,undefined,service),{logger:false});configure(app);await app.listen(0,'127.0.0.1');base=(await app.getUrl())+'/api/v1';
 const input={username:'CalImport_01',password:'isolated-import-password',device_id:'phone',device_name:'Android'};
 token=(await auth.register(input)).access_token;other=(await auth.register({...input,username:'CalImport_02'})).access_token;
 uid=(await auth.authorize(token)).id;otherId=(await auth.authorize(other)).id;
 termId=(await call('/semesters','POST',term,randomUUID())).body.data.id;originalId=(await call('/courses','POST',{semester_id:termId,course:original,version:1},randomUUID())).body.data.id;
 fileId=randomUUID();await infra.db.files.create({data:{id:fileId,user_id:uid,storage:'local',object_key:'isolated/'+fileId,mime:'image/png',size_bytes:100n,status:'ready',purpose:'timetable'}});
});
afterAll(async()=>{await app?.close();await infra?.close();});
describe.sequential('API05 import foundation with test-only recognizer',()=>{
 it('validates image ownership, purpose, expiry and declared size',async()=>{
  const foreign=randomUUID(),oversized=randomUUID(),expired=randomUUID();
  await infra.db.files.createMany({data:[
   {id:foreign,user_id:otherId,storage:'local',object_key:'isolated/'+foreign,mime:'image/png',size_bytes:100n,status:'ready',purpose:'timetable'},
   {id:oversized,user_id:uid,storage:'local',object_key:'isolated/'+oversized,mime:'image/png',size_bytes:10485761n,status:'ready',purpose:'timetable'},
   {id:expired,user_id:uid,storage:'local',object_key:'isolated/'+expired,mime:'image/png',size_bytes:100n,status:'ready',purpose:'timetable',expires_at:new Date('2026-12-31T00:00:00Z')},
  ]});
  for(const id of [foreign,expired])expect((await call('/timetable/recognize','POST',{semester_id:termId,file_ids:[id]},randomUUID())).status).toBe(400);
  expect((await call('/timetable/recognize','POST',{semester_id:termId,file_ids:[oversized]},randomUUID())).status).toBe(413);
 });
 it('produces an owned draft and diff without changing any courses',async()=>{
  task=await recognize();expect(task.status).toBe('ready');expect(task.version).toBe(2);
  expect(task.courses[0].id.startsWith('new:')).toBe(true);expect(task.diff.absent).toEqual([originalId]);
  expect(await infra.db.courses.count({where:{semester_id:termId,deleted_at:null}})).toBe(1);
  expect((await call('/timetable/imports/'+task.id,'GET',undefined,undefined,other)).status).toBe(404);
  const job=await (service as any).imports.queue.getJob(task.id);expect(job.data).toEqual({id:task.id});
 });
 it('confirms once, preserves absent courses and personal events, and releases temporary references',async()=>{
  expect((await call('/personal-events','POST',{event:{title:'个人安排',start:'2027-01-08T10:00:00+08:00',end:'2027-01-08T11:00:00+08:00',timezone:'Asia/Shanghai',mute_care:false},allow_conflict:false},randomUUID())).status).toBe(200);
  const key=randomUUID(),input={import_id:task.id,version:task.version,mode:'merge',courses:[{id:task.courses[0].id,course:programming}],confirmed:true};
  const r=await call('/timetable/import','POST',input,key);expect(r.status).toBe(200);expect(r.body.data.version).toBe(3);expect(r.body.data.courses).toHaveLength(2);
  expect((await call('/timetable/import','POST',input,key)).body.data).toEqual(r.body.data);
  expect(await infra.db.personal_events.count({where:{user_id:uid}})).toBe(1);expect(await infra.db.timetable_import_files.count({where:{task_id:task.id}})).toBe(0);
 });
 it('previews timetable conflicts and invalid semester slots without writing courses',async()=>{
  mode='invalid-preview';try{const draft=await recognize();expect(draft.status).toBe('ready');expect(draft.issues.some((i:any)=>i.reason.includes('重叠'))).toBe(true);expect(draft.issues.some((i:any)=>i.reason.includes('节次')||i.reason.includes('周数'))).toBe(true);expect(await infra.db.courses.count({where:{semester_id:termId,deleted_at:null}})).toBe(2);}finally{mode='normal';}
 });
 it('rejects stale previews and keeps absent courses unless removal is explicit',async()=>{
  const stale=await recognize();expect(stale.version).toBe(3);
  expect((await call('/courses/'+originalId,'PATCH',{course:{...original,name:'原有课程2'},version:3},randomUUID())).status).toBe(200);
  expect((await call('/timetable/import','POST',{import_id:stale.id,version:stale.version,mode:'merge',courses:[],confirmed:true},randomUUID())).status).toBe(409);
  const keep=await recognize(),programId=keep.courses[0].id;
  expect((await call('/timetable/import','POST',{import_id:keep.id,version:keep.version,mode:'replace',courses:[{id:programId,course:programming}],confirmed:true},randomUUID())).body.data.courses).toHaveLength(2);
  const remove=await recognize();expect(remove.diff.absent).toEqual([originalId]);
  const r=await call('/timetable/import','POST',{import_id:remove.id,version:remove.version,mode:'replace',courses:[{id:programId,course:programming}],remove_ids:[originalId],confirmed:true},randomUUID());
  expect(r.status).toBe(200);expect(r.body.data.courses.map((x:any)=>x.id)).toEqual([programId]);expect(await infra.db.personal_events.count({where:{user_id:uid}})).toBe(1);
 });
 it('rejects a late recognizer result after timetable version changes',async()=>{
  let release!:()=>void,entered!:()=>void;const started=new Promise<void>(r=>entered=r),blocked=new Promise<void>(r=>release=r);
  gate=async()=>{entered();await blocked;};
  const r=await call('/timetable/recognize','POST',{semester_id:termId,file_ids:[fileId]},randomUUID());expect(r.status).toBe(202);await started;
  try{expect((await call('/courses','POST',{semester_id:termId,version:6,course:{name:'新课程',times:[{weekday:3,first_slot:1,last_slot:1,weeks:[1]}]}},randomUUID())).status).toBe(200);}finally{release();gate=undefined;}
  const result=await ready(r.body.data.id);expect(result.status).toBe('failed');expect(result.error_code).toBe(14001);
 });
 it('retries a temporary upstream failure and retains incomplete fields for review',async()=>{
  retryOnce=true;const r=await recognize();expect(r.status).toBe('ready');expect((await infra.db.timetable_import_tasks.findUniqueOrThrow({where:{id:r.id}})).attempts).toBe(2);
  mode='incomplete';try{task=await recognize();expect(task.status).toBe('ready');expect(task.issues.length).toBeGreaterThan(0);}finally{mode='normal';}
 });
 it('previews changed schedule times without reusing archived cancellation exceptions',async()=>{
  const newTerm=await call('/semesters','POST',{...term,name:'例外预览',starts_on:'2027-02-01',slots:[{slot:1,start:'08:00',end:'08:45'},{slot:2,start:'09:00',end:'09:45'}]},randomUUID());expect(newTerm.status).toBe(200);
  const id=newTerm.body.data.id,course=await call('/courses','POST',{semester_id:id,course:original,version:1},randomUUID());expect(course.status).toBe(200);
  expect((await call('/timetable/exceptions','POST',{course_id:course.body.data.id,kind:'cancel',original_day:'2027-02-01',version:2},randomUUID())).status).toBe(200);
  expect((await call('/personal-events','POST',{event:{title:'改课目标占用',start:'2027-02-01T09:00:00+08:00',end:'2027-02-01T09:45:00+08:00',timezone:'Asia/Shanghai',mute_care:false},allow_conflict:false},randomUUID())).status).toBe(200);
  mode='changed-exception';try{const r=await call('/timetable/recognize','POST',{semester_id:id,file_ids:[fileId]},randomUUID()),draft=await ready(r.body.data.id);expect(draft.status).toBe('ready');expect(draft.issues.some((i:any)=>i.reason.includes('重叠'))).toBe(true);}finally{mode='normal';}
 });
 it('expires draft bodies and file references without claiming a completed recognition',async()=>{
  now=new Date('2027-01-02T01:00:00Z');await (service as any).imports.recover();
  const r=await call('/timetable/imports/'+task.id);expect(r.body.data.status).toBe('failed');expect(r.body.data.error_code).toBe(15003);expect(r.body.data.courses).toBeUndefined();
  expect(await infra.db.timetable_import_files.count({where:{task_id:task.id}})).toBe(0);
  expect((await call('/timetable/import','POST',{import_id:task.id,version:task.version,mode:'merge',courses:[],confirmed:true},randomUUID())).status).toBe(409);
 });
});
