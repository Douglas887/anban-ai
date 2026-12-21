import {afterAll,beforeAll,describe,it,expect} from 'vitest';
import {spawn,ChildProcess} from 'node:child_process';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
const db=new PrismaClient();
let child:ChildProcess,base:string,token:string,other:string;
const account={username:'Profile_01',password:'isolated-profile-password',device_id:'profile-phone',device_name:'Android',agreement_accepted:true};
const {agreement_accepted,...loginInput}=account;
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function request(path:string,method='GET',body?:unknown,key?:string,who=token){
 const r=await fetch(base+path,{method,headers:{...(who?{Authorization:'Bearer '+who}:{}),...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});
 return {status:r.status,body:await r.json()};
}
beforeAll(async()=>{
 const port=await new Promise<number>(res=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=(s.address() as {port:number}).port;s.close(()=>res(p));});});
 base='http://127.0.0.1:'+port+'/api/v1';
 child=spawn(process.execPath,['dist/main.js'],{env:{...process.env,PORT:String(port)},stdio:'ignore'});
 for(let i=0;i<60;i++){try{if((await request('/auth/me')).status===401)break;}catch{}await pause(250);}
 token=(await request('/auth/register','POST',account)).body.data.access_token;
 other=(await request('/auth/register','POST',{...account,username:'Profile_02'})).body.data.access_token;
});
afterAll(async()=>{if(child&&child.exitCode===null)await new Promise<void>(r=>{child.once('exit',()=>r());child.kill();});await db.$disconnect();});
describe.sequential('API02 real profile contracts',()=>{
 it('returns honest defaults without inventing health or schedule configuration',async()=>{
  const r=await request('/users/me/overview');expect(r.status).toBe(200);
  expect(r.body.data).toMatchObject({profile:{},interests:[],goals:[],settings:{preview:'summary',feedback_use:false,care:{enabled:false}},completeness:{percent:0},huawei_authorized:false,timetable_configured:false,onboarding:{status:'pending'}});
  expect((await request('/users/me/overview','GET',undefined,undefined,'')).status).toBe(401);
 });
 it('patches only specified fields, supports null clearing and isolates the other user',async()=>{
  let r=await request('/users/me/profile','PATCH',{nickname:'小安',bio:'喜欢拍照'},randomUUID());expect(r.status).toBe(200);
  r=await request('/users/me/profile','PATCH',{nickname:null},randomUUID());expect(r.body.data).toEqual({bio:'喜欢拍照'});
  expect((await request('/users/me/profile','GET',undefined,undefined,other)).body.data).toEqual({});
  expect((await request('/users/me/profile','PATCH',{user_id:'other'},randomUUID())).status).toBe(400);
  expect((await request('/users/me/profile','PATCH',{wake_time:'25:00'},randomUUID())).status).toBe(400);
  expect((await request('/users/me/profile','PATCH',{},randomUUID())).status).toBe(400);
 });
 it('replays identical writes, refuses mismatched keys and serializes duplicate submissions',async()=>{
  const key=randomUUID(),body={nickname:'幂等测试'};
  const results=await Promise.all([1,2].map(()=>request('/users/me/profile','PATCH',body,key)));
  expect(results.map(r=>r.status)).toEqual([200,200]);expect(results[0].body.data).toEqual(results[1].body.data);
  expect((await request('/users/me/profile','PATCH',{nickname:'不同内容'},key)).body.code).toBe(90002);
  expect((await request('/users/me/profile','PATCH',body)).status).toBe(400);
  expect((await request('/users/me/profile','PATCH',body,'not-a-uuid')).status).toBe(400);
 });
 it('deduplicates preset and custom interests, validates IDs and atomically replaces',async()=>{
  const catalog=await request('/interests');expect(catalog.status).toBe(200);
  const photography=catalog.body.data.find((x:any)=>x.id==='photography');expect(photography.name).toBe('摄影');
  const r=await request('/users/me/interests','PUT',{preset_ids:['photography','photography'],custom:[' 摄影 ','建筑摄影','建筑摄影']},randomUUID());
  expect(r.status).toBe(200);expect(r.body.data.map((x:any)=>x.name).sort()).toEqual(['建筑摄影','摄影'].sort());
  const bad=await request('/users/me/interests','PUT',{preset_ids:['missing'],custom:[]},randomUUID());expect(bad.status).toBe(422);
  expect((await request('/users/me/interests')).body.data).toHaveLength(2);
  expect((await request('/users/me/interests','GET',undefined,undefined,other)).body.data).toEqual([]);
 });
 it('persists personal goals and validates timezone while preserving explicit false',async()=>{
  const catalog=await request('/goals');expect(catalog.status).toBe(200);expect(catalog.body.data.some((x:any)=>x.id==='explore_interests')).toBe(true);
  const r=await request('/users/me/goals','PUT',{preset_ids:['explore_interests'],custom:['尝试水彩']},randomUUID());expect(r.status).toBe(200);expect(r.body.data).toHaveLength(2);
  expect((await request('/users/me/settings','PATCH',{timezone:'Invalid/Zone'},randomUUID())).status).toBe(422);
  const settings=await request('/users/me/settings','PATCH',{feedback_use:false,push_enabled:false,preview:'private'},randomUUID());
  expect(settings.status).toBe(200);expect(settings.body.data).toMatchObject({feedback_use:false,push_enabled:false,preview:'private'});
  expect((await request('/users/me/settings')).body.data).toEqual(settings.body.data);
 });
 it('persists skipped onboarding through login and refresh and uses only non-sensitive completeness fields',async()=>{
  expect((await request('/users/me/onboarding','PATCH',{status:'skipped'},randomUUID())).status).toBe(200);
  const login=await request('/auth/login','POST',loginInput);expect(login.body.data.onboarding.status).toBe('skipped');
  const refreshed=await request('/auth/refresh','POST',{refresh_token:login.body.data.refresh_token});
  expect(refreshed.body.data.onboarding.status).toBe('skipped');token=refreshed.body.data.access_token;
  const r=await request('/users/me/overview');expect(r.body.data.completeness.percent).toBe(65);
  expect(r.body.data.completeness.missing).toEqual(['routine','care']);
 });
 it('rejects writes and idempotent replay after a different device logs in',async()=>{
  const old=token,key=randomUUID();
  await request('/users/me/profile','PATCH',{nickname:'旧设备'},key);
  token=(await request('/auth/login','POST',{...loginInput,device_id:'new-phone'})).body.data.access_token;
  expect((await request('/users/me/profile','PATCH',{nickname:'旧设备'},key,old)).body.code).toBe(10002);
 });
 it('accepts only owned ready avatar metadata and allows clearing the reference',async()=>{
  const owner=await db.users.findUniqueOrThrow({where:{username:'profile_01'}});
  const otherUser=await db.users.findUniqueOrThrow({where:{username:'profile_02'}});
  const ready=randomUUID(),foreign=randomUUID(),pending=randomUUID();
  await db.files.createMany({data:[
   {id:ready,user_id:owner.id,storage:'local',object_key:'test/'+ready,mime:'image/jpeg',size_bytes:1n,status:'ready',purpose:'avatar'},
   {id:foreign,user_id:otherUser.id,storage:'local',object_key:'test/'+foreign,mime:'image/jpeg',size_bytes:1n,status:'ready',purpose:'avatar'},
   {id:pending,user_id:owner.id,storage:'local',object_key:'test/'+pending,mime:'image/jpeg',size_bytes:1n,status:'temporary',purpose:'avatar'},
  ]});
  for(const id of [foreign,pending,randomUUID()])expect((await request('/users/me/profile','PATCH',{avatar_file_id:id},randomUUID())).status).toBe(422);
  expect((await request('/users/me/profile','PATCH',{avatar_file_id:ready},randomUUID())).body.data.avatar_file_id).toBe(ready);
  const cleared=await request('/users/me/profile','PATCH',{avatar_file_id:null},randomUUID());expect(cleared.body.data.avatar_file_id).toBeUndefined();
 });
 it('clears explicit empty collections and makes expired idempotency keys conflict',async()=>{
  const key=randomUUID();
  const clear=await request('/users/me/interests','PUT',{preset_ids:[],custom:[]},key);expect(clear.status).toBe(200);expect(clear.body.data).toEqual([]);
  await db.idempotency_records.updateMany({where:{idem_key:key},data:{expires_at:new Date(0)}});
  expect((await request('/users/me/interests','PUT',{preset_ids:[],custom:[]},key)).body.code).toBe(90002);
  expect((await request('/users/me/interests')).body.data).toEqual([]);
 });
 it('persists idempotency and replays safely while Redis is unavailable',async()=>{
  const name=process.env.ANBAN_TEST_REDIS_CONTAINER!;
  if(name!=='anban-test-redis-'+run)throw Error('Not an isolated container');
  const key=randomUUID(),body={bio:'Redis unavailable test'};
  execFileSync('docker',['pause',name],{stdio:'ignore'});
  try{
   const first=await request('/users/me/profile','PATCH',body,key);
   const second=await request('/users/me/profile','PATCH',body,key);
   expect(first.status).toBe(200);expect(second.body.data).toEqual(first.body.data);
   expect(await db.idempotency_records.count({where:{idem_key:key}})).toBe(1);
  }finally{execFileSync('docker',['unpause',name],{stdio:'ignore'});}
 });
});
