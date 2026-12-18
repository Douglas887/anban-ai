import 'reflect-metadata';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {randomUUID} from 'node:crypto';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {CalendarService} from '../../src/calendar/service';
import {createModule,configure} from '../../src/app';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let app:any,infra:Infrastructure,service:CalendarService,base:string,token:string,other:string,uid:string,eventId:string,newId:string;
let now=new Date('2026-12-17T04:00:00Z');
const event={title:'阅读',start:'2027-01-04T10:00:00+08:00',end:'2027-01-04T11:00:00+08:00',timezone:'Asia/Shanghai',mute_care:true,reminder_minutes:10,repeat:{frequency:'weekly',weekdays:[1],until:'2027-01-31'}};
async function call(path:string,method='GET',body?:unknown,key?:string,as=token){const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+as,...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
beforeAll(async()=>{
 infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();const auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);
 service=new CalendarService(infra.db,auth,infra.redis,()=>new Date(now));
 app=await NestFactory.create(createModule(auth,undefined,undefined,undefined,service),{logger:false});configure(app);await app.listen(0,'127.0.0.1');base=(await app.getUrl())+'/api/v1';
 const input={username:'CalEvents_01',password:'isolated-events-password',device_id:'phone',device_name:'Android'};
 token=(await auth.register(input)).access_token;other=(await auth.register({...input,username:'CalEvents_02'})).access_token;uid=(await auth.authorize(token)).id;
});
afterAll(async()=>{await app?.close();await infra?.close();});
describe.sequential('API05 personal events and scenes',()=>{
 it('persists one recurring event for concurrent retries and expands only its owner',async()=>{
  const key=randomUUID(),input={event,allow_conflict:false},r=await Promise.all([1,2].map(()=>call('/personal-events','POST',input,key)));
  expect(r.map(x=>x.status)).toEqual([200,200]);eventId=r[0].body.data.id;expect(r[1].body.data.id).toBe(eventId);
  expect(r[0].body.data.checked_until).toBe('2027-01-31');
  const list=await call('/personal-events?start_date=2027-01-04&end_date=2027-01-18');
  expect(list.body.data.map((x:any)=>x.occurrence_date)).toEqual(['2027-01-04','2027-01-11','2027-01-18']);
  expect((await call('/personal-events?start_date=2027-01-04&end_date=2027-01-18','GET',undefined,undefined,other)).body.data).toEqual([]);
 });
 it('requires explicit conflict consent and serializes competing reservations',async()=>{
  const body={event:{...event,title:'重叠',repeat:undefined},allow_conflict:false};
  expect((await call('/personal-events','POST',body,randomUUID())).body.code).toBe(14002);
  expect((await call('/personal-events','POST',{...body,allow_conflict:true},randomUUID())).status).toBe(200);
  const single={title:'预约',start:'2027-01-05T12:00:00+08:00',end:'2027-01-05T13:00:00+08:00',timezone:'Asia/Shanghai',mute_care:false};
  const r=await Promise.all([1,2].map(()=>call('/personal-events','POST',{event:single,allow_conflict:false},randomUUID())));expect(r.map(x=>x.status).sort()).toEqual([200,409]);
 });
 it('changes a single instance without moving the rest or allowing stale versions',async()=>{
  const input={event:{...event,start:'2027-01-12T12:00:00+08:00',end:'2027-01-12T13:00:00+08:00'},scope:'single',occurrence_date:'2027-01-11',version:1,allow_conflict:false};
  const r=await call('/personal-events/'+eventId,'PATCH',input,randomUUID());expect(r.status).toBe(200);expect(r.body.data.version).toBe(2);
  const list=(await call('/personal-events?start_date=2027-01-11&end_date=2027-01-12')).body.data.filter((x:any)=>x.id===eventId);
  expect(list).toHaveLength(1);expect(list[0].occurrence_date).toBe('2027-01-11');expect(list[0].details.start).toBe('2027-01-12T04:00:00.000Z');
  expect((await call('/personal-events/'+eventId,'PATCH',input,randomUUID())).status).toBe(409);
  expect((await call('/personal-events/'+eventId,'PATCH',{...input,version:2},randomUUID(),other)).status).toBe(404);
 });
 it('splits future instances, migrates future exceptions and preserves the earlier series',async()=>{
  expect((await call('/personal-events/'+eventId,'PATCH',{event:{...event,start:'2027-01-26T10:00:00+08:00',end:'2027-01-26T11:00:00+08:00'},scope:'single',occurrence_date:'2027-01-25',version:2,allow_conflict:false},randomUUID())).status).toBe(200);
  const future={...event,start:'2027-01-18T14:00:00+08:00',end:'2027-01-18T15:00:00+08:00',repeat:{frequency:'weekly',weekdays:[1],until:'2027-02-01'}};
  const r=await call('/personal-events/'+eventId,'PATCH',{event:future,scope:'future',occurrence_date:'2027-01-18',version:3,allow_conflict:false},randomUUID());expect(r.status).toBe(200);newId=r.body.data.id;expect(newId).not.toBe(eventId);
  const list=(await call('/personal-events?start_date=2027-01-04&end_date=2027-02-01')).body.data;
  expect(list.some((x:any)=>x.id===eventId&&x.occurrence_date==='2027-01-04')).toBe(true);
  expect(list.find((x:any)=>x.id===newId&&x.occurrence_date==='2027-01-18').details.start).toBe('2027-01-18T06:00:00.000Z');
  expect(list.find((x:any)=>x.id===newId&&x.occurrence_date==='2027-01-25').details.start).toBe('2027-01-26T02:00:00.000Z');
  expect(await infra.db.personal_event_exceptions.count({where:{event_id:newId}})).toBe(1);
 });
 it('deletes upcoming instances while preserving instances that already started',async()=>{
  const past={title:'历史晨练',start:'2026-12-14T00:00:00+08:00',end:'2026-12-14T00:30:00+08:00',timezone:'Asia/Shanghai',mute_care:false,repeat:{frequency:'daily',until:'2026-12-31'}};
  const r=await call('/personal-events','POST',{event:past,allow_conflict:false},randomUUID());expect(r.status).toBe(200);
  const key=randomUUID(),path='/personal-events/'+r.body.data.id+'?scope=all&occurrence_date=2026-12-14&version=1';
  expect((await call(path,'DELETE',undefined,key)).body.data.changed).toBe(true);
  expect((await call(path,'DELETE',undefined,key)).body.data.changed).toBe(true);
  const list=(await call('/personal-events?start_date=2026-12-14&end_date=2026-12-31')).body.data.filter((x:any)=>x.id===r.body.data.id);
  expect(list.map((x:any)=>x.occurrence_date)).toEqual(['2026-12-14','2026-12-15','2026-12-16','2026-12-17']);
 });
 it('uses class precedence for scene muting and keeps suggestions read-only',async()=>{
  const term=await call('/semesters','POST',{name:'场景学期',starts_on:'2027-01-04',weeks:2,timezone:'Asia/Shanghai',slots:[{slot:1,start:'08:00',end:'09:00'}]},randomUUID());expect(term.status).toBe(200);
  now=new Date('2027-01-04T00:30:00Z');expect((await call('/schedules/current-scene')).body.data.scene).toBe('unknown');
  expect((await call('/courses','POST',{semester_id:term.body.data.id,version:1,course:{name:'人工智能',times:[{weekday:1,first_slot:1,last_slot:1,weeks:[1,2]}]}},randomUUID())).status).toBe(200);
  now=new Date('2027-01-04T00:30:00Z');expect((await call('/schedules/current-scene')).body.data).toMatchObject({scene:'in_class',muted:true});
  expect((await call('/schedules/current-scene','GET',undefined,undefined,other)).body.data.scene).toBe('unknown');
  const before=await infra.db.personal_events.count({where:{user_id:uid}});
  const r=await call('/schedules/suggestions','POST',{date:'2027-01-04',duration_minutes:15,preferences:['evening']});expect(r.status).toBe(200);expect(r.body.data[0].start).toBe('2027-01-04T10:00:00.000Z');
  expect(await infra.db.personal_events.count({where:{user_id:uid}})).toBe(before);
  expect((await call('/schedules/check-conflicts','POST',{start:'2027-01-04T08:15:00+08:00',end:'2027-01-04T08:30:00+08:00'})).body.data.conflicts).toHaveLength(1);
 });
 it('checks conflicts in the tail of the final overnight recurrence',async()=>{
  const existing={title:'末次跨日冲突',start:'2027-02-02T12:00:00Z',end:'2027-02-02T13:00:00Z',timezone:'UTC',mute_care:false};
  expect((await call('/personal-events','POST',{event:existing,allow_conflict:false},randomUUID(),other)).status).toBe(200);
  const overnight={...existing,start:'2027-02-01T10:00:00Z',end:'2027-02-03T10:00:00Z',repeat:{frequency:'weekly',weekdays:[1],until:'2027-02-01'}};
  expect((await call('/personal-events','POST',{event:overnight,allow_conflict:false},randomUUID(),other)).body.code).toBe(14002);
 });
 it('rejects nonexistent recurrence times even when overlap is explicitly allowed',async()=>{
  const invalid={title:'不存在的夏令时时刻',start:'2027-03-01T02:30:00-05:00',end:'2027-03-01T03:30:00-05:00',timezone:'America/New_York',mute_care:false,repeat:{frequency:'daily',until:'2027-03-16'}};
  const r=await call('/personal-events','POST',{event:invalid,allow_conflict:true},randomUUID(),other);
  expect(r.status).toBe(422);expect(r.body.code).toBe(14003);
 });
 it('deletes future moved exceptions from an already truncated series',async()=>{
  const source={...event,title:'截断系列',start:'2027-01-04T16:00:00+08:00',end:'2027-01-04T17:00:00+08:00'};
  const created=await call('/personal-events','POST',{event:source,allow_conflict:true},randomUUID(),other);expect(created.status).toBe(200);const id=created.body.data.id;
  expect((await call('/personal-events/'+id,'PATCH',{event:{...source,start:'2027-02-01T16:00:00+08:00',end:'2027-02-01T17:00:00+08:00',repeat:undefined},scope:'single',occurrence_date:'2027-01-11',version:1,allow_conflict:true},randomUUID(),other)).status).toBe(200);
  expect((await call('/personal-events/'+id,'PATCH',{event:{...source,start:'2027-01-18T16:00:00+08:00',end:'2027-01-18T17:00:00+08:00'},scope:'future',occurrence_date:'2027-01-18',version:2,allow_conflict:true},randomUUID(),other)).status).toBe(200);
  now=new Date('2027-01-20T04:00:00Z');
  try{
   const path='/personal-events/'+id+'?scope=all&occurrence_date=2027-01-11&version=3',r=await call(path,'DELETE',undefined,randomUUID(),other);expect(r.body.data.changed).toBe(true);
   const remaining=(await call('/personal-events?start_date=2027-02-01&end_date=2027-02-01','GET',undefined,undefined,other)).body.data;expect(remaining.some((e:any)=>e.id===id)).toBe(false);
   expect((await call('/personal-events/'+id+'?scope=all&occurrence_date=2027-01-11&version=4','DELETE',undefined,randomUUID(),other)).body.data.changed).toBe(false);
  }finally{now=new Date('2027-01-04T00:30:00Z');}
 });
 it('offers other available periods after a fully busy preferred period',async()=>{
  const blocked={title:'晚间安排',start:'2027-01-06T18:00:00+08:00',end:'2027-01-07T00:00:00+08:00',timezone:'Asia/Shanghai',mute_care:false};
  expect((await call('/personal-events','POST',{event:blocked,allow_conflict:true},randomUUID(),other)).status).toBe(200);
  const r=await call('/schedules/suggestions','POST',{date:'2027-01-06',duration_minutes:30,preferences:['evening']},undefined,other);
  expect(r.body.data.length).toBeGreaterThan(0);expect(Date.parse(r.body.data[0].end)).toBeLessThanOrEqual(Date.parse(blocked.start));
 });
});
