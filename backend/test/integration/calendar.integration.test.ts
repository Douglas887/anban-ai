import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {spawn,ChildProcess} from 'node:child_process';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
const db=new PrismaClient();
let child:ChildProcess,base:string,token:string,other:string,termId:string,courseId:string,uid:string;
const login={username:'Calendar_01',password:'isolated-calendar-password',device_id:'calendar-phone',device_name:'Android'};
const term={name:'2027春季',starts_on:'2027-01-04',weeks:4,timezone:'Asia/Shanghai',slots:[{slot:1,start:'08:00',end:'08:45'},{slot:2,start:'08:55',end:'09:40'}]};
const course={name:'摄影',times:[{weekday:1,first_slot:1,last_slot:2,weeks:[1,3]}]};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function call(path:string,method='GET',body?:unknown,key?:string,as=token){
 const r=await fetch(base+path,{method,headers:{...(as?{Authorization:'Bearer '+as}:{}),...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});
 return {status:r.status,body:await r.json()};
}
beforeAll(async()=>{
 const port=await new Promise<number>(r=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=(s.address() as {port:number}).port;s.close(()=>r(p));});});
 base='http://127.0.0.1:'+port+'/api/v1';child=spawn(process.execPath,['dist/main.js'],{env:{...process.env,HUAWEI_ENABLED:'false',PORT:String(port)},stdio:'ignore'});
 for(let i=0;i<60;i++){try{if((await call('/auth/me')).status===401)break;}catch{}await sleep(250);}
 token=(await call('/auth/register','POST',{...login,agreement_accepted:true})).body.data.access_token;
 other=(await call('/auth/register','POST',{...login,username:'Calendar_02',agreement_accepted:true})).body.data.access_token;
 uid=(await db.users.findUniqueOrThrow({where:{username:'calendar_01'}})).id;
});
afterAll(async()=>{if(child&&child.exitCode===null)await new Promise<void>(r=>{child.once('exit',()=>r());child.kill();});await db.$disconnect();});
describe.sequential('API05 isolated timetable and schedule',()=>{
 it('starts with an empty own timetable and validates semester slots',async()=>{
  expect((await call('/semesters')).body.data).toEqual([]);expect((await call('/semesters','GET',undefined,undefined,'')).status).toBe(401);
  expect((await call('/semesters','POST',{...term,slots:[{slot:1,start:'10:00',end:'09:00'}]},randomUUID())).status).toBe(400);
  const key=randomUUID(),r=await Promise.all([1,2].map(()=>call('/semesters','POST',term,key)));expect(r.map(x=>x.status)).toEqual([200,200]);
  termId=r[0].body.data.id;expect(r[1].body.data.id).toBe(termId);expect(r[0].body.data.version).toBe(1);
  expect((await call('/semesters','POST',term,randomUUID())).status).toBe(409);
 });
 it('persists a course, exposes real expanded occurrences and rejects stale or foreign writes',async()=>{
  const key=randomUUID(),r=await call('/courses','POST',{semester_id:termId,course,version:1},key);expect(r.status).toBe(200);courseId=r.body.data.id;expect(r.body.data.version).toBe(2);
  expect((await call('/courses','POST',{semester_id:termId,course,version:1},key)).body.data).toEqual(r.body.data);
  const table=await call('/timetable?semester_id='+termId+'&start_date=2027-01-04&end_date=2027-01-18');expect(table.status).toBe(200);expect(table.body.data.occurrences).toHaveLength(2);
  expect(table.body.data.occurrences[0].start).toBe('2027-01-04T00:00:00.000Z');expect(table.body.data.version).toBe(2);
  expect((await call('/users/me/overview')).body.data.timetable_configured).toBe(true);
  expect((await call('/users/me/overview','GET',undefined,undefined,other)).body.data.timetable_configured).toBe(false);
  expect((await call('/courses/'+courseId,'PATCH',{course,version:1},randomUUID())).status).toBe(409);
  expect((await call('/timetable?semester_id='+termId,'GET',undefined,undefined,other)).status).toBe(404);
  expect((await call('/courses/'+courseId,'PATCH',{course,version:2},randomUUID(),other)).status).toBe(404);
 });
 it('cancels a specific lesson and releases the actual interval',async()=>{
  const r=await call('/timetable/exceptions','POST',{course_id:courseId,kind:'cancel',original_day:'2027-01-04',version:2},randomUUID());expect(r.status).toBe(200);expect(r.body.data.version).toBe(3);
  const table=await call('/timetable?semester_id='+termId+'&start_date=2027-01-04&end_date=2027-01-04');expect(table.body.data.occurrences).toEqual([]);
  const free=await call('/schedules/free-time?date=2027-01-04&min_duration_minutes=30');expect(free.status).toBe(200);expect(free.body.data).toEqual([{start:'2027-01-03T16:00:00.000Z',end:'2027-01-04T16:00:00.000Z'}]);
 });
 it('requires explicit lesson index when a course has multiple lessons on the same day',async()=>{
  const updated={name:'摄影',times:[{weekday:1,first_slot:1,last_slot:1,weeks:[1]},{weekday:1,first_slot:2,last_slot:2,weeks:[1]}]};
  expect((await call('/courses/'+courseId,'PATCH',{course:updated,version:3},randomUUID())).status).toBe(200);
  const body={course_id:courseId,kind:'cancel',original_day:'2027-01-04',version:4};
  expect((await call('/timetable/exceptions','POST',body,randomUUID())).status).toBe(400);
  expect((await call('/timetable/exceptions','POST',{...body,schedule_index:1},randomUUID())).body.data.version).toBe(5);
  const table=(await call('/timetable?semester_id='+termId+'&start_date=2027-01-04&end_date=2027-01-04')).body.data;
  expect(table.occurrences).toHaveLength(1);expect(table.occurrences[0].end).toBe('2027-01-04T00:45:00.000Z');
  expect((await call('/courses','POST',{semester_id:termId,course:{name:'冲突课程',times:[updated.times[0]]},version:5},randomUUID())).status).toBe(409);
 });
 it('does not fabricate screenshot recognition when AI is unavailable',async()=>{
  const id=randomUUID();await db.files.create({data:{id,user_id:uid,storage:'local',object_key:'isolated/'+id,mime:'image/png',size_bytes:100n,status:'ready',purpose:'timetable'}});
  const r=await call('/timetable/recognize','POST',{semester_id:termId,file_ids:[id]},randomUUID());expect(r.status).toBe(503);expect(r.body.code).toBe(20001);
  expect((await call('/huawei/authorize','POST')).body.code).toBe(12003);
 });
});
