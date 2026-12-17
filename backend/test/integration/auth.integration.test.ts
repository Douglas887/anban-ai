import 'reflect-metadata';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { spawn,ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Worker,QueueEvents } from 'bullmq';
import Redis from 'ioredis';
import { AuthService } from '../../src/auth/service';
import { MysqlStore } from '../../src/database/store';
import { Infrastructure } from '../../src/infra';

const runId=process.env.ANBAN_ISOLATED_TEST;
if(!runId||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+runId))throw Error('Use npm run test:integration; refusing non-isolated database');
const db=new PrismaClient(), store=new MysqlStore(db);
let child:ChildProcess,base:string;
const credential={username:'Student_01',password:'isolated-password',device_id:'installation-a',device_name:'Android'};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function start(){
 const port=await new Promise<number>((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=(s.address() as {port:number}).port;s.close(()=>resolve(p));});});
 base='http://127.0.0.1:'+port+'/api/v1';
 let bootOutput='';
 child=spawn(process.execPath,['dist/main.js'],{env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
 const capture=(chunk:Buffer)=>{bootOutput=(bootOutput+chunk.toString()).slice(-16000);};child.stdout!.on('data',capture);child.stderr!.on('data',capture);
 for(let i=0;i<60;i++){try{if((await fetch(base+'/auth/me')).status===401)return;}catch{}if(child.exitCode!==null){const codes=[...new Set(bootOutput.match(/\b(?:EADDRINUSE|EACCES|EPERM|ETIMEDOUT|ECONNREFUSED|P10\d\d)\b/g)??[])];throw Error('Backend failed to boot against isolated services; exit='+child.exitCode+' codes='+codes.join(','));}await sleep(250);}
 throw Error('Backend startup timeout');
}
async function stop(){if(child&&child.exitCode===null){await new Promise<void>(r=>{child.once('exit',()=>r());child.kill();});}}
async function call(path:string,method='GET',body?:unknown,token?:string){
 const r=await fetch(base+path,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
 return {status:r.status,body:await r.json(),retry:r.headers.get('Retry-After')};
}
beforeAll(start);
afterAll(async()=>{await stop();await db.$disconnect();});
describe.sequential('real MySQL and Redis authentication',()=>{
 it('persists registration, only grants user role, preserves accounts across restart',async()=>{
  const r=await call('/auth/register','POST',{...credential,agreement_accepted:true});expect(r.status).toBe(200);
  expect(r.body.data.user.username).toBe('student_01');
  const u=await db.users.findUniqueOrThrow({where:{username:'student_01'},include:{roles:{include:{role:true}}}});
  expect(u.roles.map(x=>x.role.code)).toEqual(['user']);expect(u.password_hash).not.toContain(credential.password);
  const duplicate=await call('/auth/register','POST',{...credential,agreement_accepted:true});expect(duplicate.status).toBe(409);expect(duplicate.body.code).toBe(10003);
  await stop();await start();
  expect((await call('/auth/login','POST',credential)).status).toBe(200);
 });
 it('allows only the last concurrent device login and only one concurrent refresh',async()=>{
  const first=(await call('/auth/login','POST',credential)).body.data;
  const results=await Promise.all(['b','c'].map(device_id=>call('/auth/login','POST',{...credential,device_id})));
  expect(results.map(x=>x.status)).toEqual([200,200]);
  expect((await call('/auth/me','GET',undefined,first.access_token)).body.code).toBe(10002);
  const identities=await Promise.all(results.map(x=>call('/auth/me','GET',undefined,x.body.data.access_token)));
  expect(identities.map(x=>x.status).sort()).toEqual([200,401]);
  const active=results[identities.findIndex(x=>x.status===200)].body.data;
  const refresh=await Promise.all([1,2].map(()=>call('/auth/refresh','POST',{refresh_token:active.refresh_token})));
  expect(refresh.map(x=>x.status).sort()).toEqual([200,401]);
  expect(refresh.find(x=>x.status===401)!.body.code).toBe(10004);
  const account=await db.users.findUniqueOrThrow({where:{username:'student_01'}});
  expect(await db.user_sessions.count({where:{user_id:account.id,revoked_at:null}})).toBe(1);
 });
 it('rolls back session and password mutations when a locked transaction fails',async()=>{
  const u=await store.find('student_01');const before=u!.version;
  // The user UPDATE succeeds first, then a duplicate device key forces a real SQL failure.
  await expect(store.locked(u!.id,async x=>{
   x.version+=20;x.passwordHash='not-a-password';
   x.devices.push({...x.devices[0],id:randomUUID()});
  })).rejects.toMatchObject({code:'P2002'});
  const after=await store.findId(u!.id);expect(after!.version).toBe(before);expect(after!.passwordHash).toBe(u!.passwordHash);
 });
 it('revokes old access and refresh on password change and logout',async()=>{
  const session=(await call('/auth/login','POST',credential)).body.data;
  const change=await call('/auth/password','PATCH',{old_password:credential.password,new_password:'replacement-isolated-password'},session.access_token);
  expect(change.status).toBe(200);
  expect((await call('/auth/me','GET',undefined,session.access_token)).status).toBe(401);
  expect((await call('/auth/refresh','POST',{refresh_token:session.refresh_token})).status).toBe(401);
  expect((await call('/auth/login','POST',credential)).status).toBe(401);
  const next=(await call('/auth/login','POST',{...credential,password:'replacement-isolated-password'})).body.data;
  expect((await call('/auth/logout','POST',undefined,next.access_token)).status).toBe(200);
  expect((await call('/auth/me','GET',undefined,next.access_token)).status).toBe(401);
  expect((await call('/auth/refresh','POST',{refresh_token:next.refresh_token})).status).toBe(401);
 });
 it('persists 30-day idle expiry and the 90-day absolute limit using a controlled clock',async()=>{
  let time=Date.parse('2026-12-16T00:00:00Z');
  const service=new AuthService(store,process.env.JWT_SECRET!,()=>new Date(time));
  let session=await service.register({...credential,username:'Deadline_01'});
  const absolute=session.absolute_expires_at;
  for(let i=0;i<3;i++){time+=29*86400000;session=await service.refresh(session.refresh_token);}
  expect(session.refresh_expires_at).toBe(absolute);time+=3*86400000;
  await expect(service.refresh(session.refresh_token)).rejects.toMatchObject({code:10004});
  const idle=await service.register({...credential,username:'Idle_01'});
  time+=31*86400000;
  await expect(service.refresh(idle.refresh_token)).rejects.toMatchObject({code:10004});
 });
 it('runs and retries a real BullMQ job, and releases infrastructure connections',async()=>{
  const infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();
  const u=new URL(process.env.REDIS_URL!);
  const connection={host:u.hostname,port:Number(u.port),password:u.password,db:0};
  const events=new QueueEvents(infra.queue.name,{connection});await events.waitUntilReady();
  let attempts=0;
  const worker=new Worker(infra.queue.name,async job=>{if(attempts++===0)throw Error('retry probe');return job.data.value+1;},{connection});
  try{
   const job=await infra.queue.add('isolated-probe',{value:41},{jobId:randomUUID(),attempts:2,backoff:{type:'fixed',delay:10}});
   expect(await job.waitUntilFinished(events,20000)).toBe(42);
   expect((await infra.queue.getJob(job.id!))!.attemptsMade).toBe(2);
  }finally{await worker.close();await events.close();await Promise.all([infra.close(),infra.close()]);}
  expect(infra.redis.status).toBe('end');
 });
 it('limits actual HTTP requests via Redis and recovers after clearing the isolated rate bucket',async()=>{
  const redis=new Redis(process.env.REDIS_URL!);
  try{
   // This Redis belongs exclusively to the disposable runner.
   for(const key of await redis.keys('anban:auth-rate:*'))await redis.del(key);
   const left=60000-Date.now()%60000;
   if(left<6000)await sleep(left+20);
   const results=[];
   for(let i=0;i<31;i++)results.push(await call('/auth/login','POST',{...credential,password:'wrong-password'}));
   expect(results.slice(0,30).every(x=>x.status===401)).toBe(true);
   expect(results[30].status).toBe(429);expect(results[30].body.code).toBe(90007);expect(results[30].retry).toBe('60');
   for(const key of await redis.keys('anban:auth-rate:*'))await redis.del(key);
   expect((await call('/auth/login','POST',{...credential,password:'replacement-isolated-password'})).status).toBe(200);
  }finally{redis.disconnect();}
 });
 it('returns a bounded error when Redis accepts connections but stops responding',async()=>{
  const name=process.env.ANBAN_TEST_REDIS_CONTAINER!;
  if(name!=='anban-test-redis-'+runId)throw Error('Refusing to pause non-isolated service');
  const sessions=await db.user_sessions.count();
  execFileSync('docker',['pause',name],{stdio:'ignore'});
  try{
   const response=await fetch(base+'/auth/login',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...credential,password:'replacement-isolated-password'}),
    signal:AbortSignal.timeout(5000),
   });
   expect(response.status).toBe(503);
   expect((await response.json()).code).toBe(90008);
  }finally{execFileSync('docker',['unpause',name],{stdio:'ignore'});}
  await sleep(100);
  expect(await db.user_sessions.count()).toBe(sessions);
  expect((await call('/auth/login','POST',{...credential,password:'replacement-isolated-password'})).status).toBe(200);
 });
});
