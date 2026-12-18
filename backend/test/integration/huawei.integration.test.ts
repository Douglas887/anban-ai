import 'reflect-metadata';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {spawn,ChildProcess} from 'node:child_process';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {NestFactory} from '@nestjs/core';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {ApiError} from '../../src/auth/store';
import {createModule,configure} from '../../src/app';
import {HuaweiService} from '../../src/huawei/service';
import {HuaweiOAuth,HealthSyncDriver,SyncPage} from '../../src/huawei/provider';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let child:ChildProcess,base:string,token:string;
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
beforeAll(async()=>{
 const port=await new Promise<number>(resolve=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=(s.address() as {port:number}).port;s.close(()=>resolve(p));});});
 base='http://127.0.0.1:'+port+'/api/v1';
 child=spawn(process.execPath,['dist/main.js'],{env:{...process.env,HUAWEI_ENABLED:'false',PORT:String(port)},stdio:'ignore'});
 for(let i=0;i<60;i++){try{if((await fetch(base+'/auth/me')).status===401)break;}catch{}await sleep(250);}
 const r=await fetch(base+'/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'Huawei_01',password:'isolated-huawei-password',device_id:'test-phone',device_name:'Android',agreement_accepted:true})});
 token=(await r.json()).data.access_token;
});
afterAll(async()=>{if(child&&child.exitCode===null)await new Promise<void>(r=>{child.once('exit',()=>r());child.kill();});});
it('reports unconfigured Huawei honestly while preserving base business',async()=>{
 let r=await fetch(base+'/huawei/status',{headers:{Authorization:'Bearer '+token}});
 expect(r.status).toBe(200);expect((await r.json()).data).toMatchObject({status:'none',scopes:[],data_access:'unverified'});
 r=await fetch(base+'/huawei/authorize',{method:'POST',headers:{Authorization:'Bearer '+token}});
 expect(r.status).toBe(503);expect((await r.json()).code).toBe(12003);
 expect((await fetch(base+'/huawei/status')).status).toBe(401);
 expect((await fetch(base+'/huawei/authorize',{method:'POST'})).status).toBe(401);
 const db=new PrismaClient();
 try{
  const user=await db.users.findUniqueOrThrow({where:{username:'huawei_01'}});
  // A database-only grant fixture must not enable reading in the real composition root.
  await db.external_authorizations.create({data:{id:randomUUID(),user_id:user.id,status:'active',scopes:['test-scope']}});
  r=await fetch(base+'/health/sync',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify({trigger:'manual'})});
  expect(r.status).toBe(503);expect((await r.json()).code).toBe(12003);
  expect((await fetch(base+'/health/sync/status',{headers:{Authorization:'Bearer '+token}})).status).toBe(404);
 }finally{await db.$disconnect();}
});

describe.sequential('isolated foundation with test upstream and empty pages only',()=>{
 let infra:Infrastructure,auth:AuthService,service:HuaweiService,app:any,uid:string;
 let exchanged=0,refreshed=0,heartFailures=0,failSleep=false,failBackfill=false,invalidWindow=false,narrowRefresh=false,paged=false;
 const persisted=new Map<string,number>();
 let exchangeGate:(()=>Promise<void>)|undefined,readGate:((input:Parameters<HealthSyncDriver['read']>[0])=>Promise<void>)|undefined;
 const windows:{metric:string;from:Date;to:Date}[]=[];
 const scopes=['step','sleep','heartrate'].map(x=>'https://www.huawei.com/healthkit/'+x+'.read');
 async function account(){
  const result=await auth.register({username:'hw_'+randomUUID().replaceAll('-','').slice(0,12),password:'isolated-password',device_id:'phone',device_name:'Android',agreement_accepted:true});
  token=result.access_token;uid=(await auth.authorize(token)).id;return token;
 }
 async function call(path:string,method='GET',body?:unknown,key?:string,as=token){
  const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+as,...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});
  return {status:r.status,body:await r.json()};
 }
 async function state(){const r=await call('/huawei/authorize','POST');expect(r.status).toBe(200);return new URL(r.body.data.authorize_url).searchParams.get('state')!;}
 const callback=(s:string)=>call('/huawei/callback?state='+s+'&code=test-one-use-code');
 async function until<T>(read:()=>Promise<T>,ready:(v:T)=>boolean){for(let i=0;i<160;i++){const value=await read();if(ready(value))return value;await sleep(100);}throw Error('Foundation condition timed out');}
 async function completed(){return until(()=>call('/health/sync/status'),r=>['success','partial','failed','revoked'].includes(r.body.data?.status));}
 beforeAll(async()=>{
  if(child&&child.exitCode===null)await new Promise<void>(r=>{child.once('exit',()=>r());child.kill();});child=undefined as any;
  infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);
  const provider=new HuaweiOAuth({enabled:true,clientId:'isolated-app',clientSecret:'isolated-secret',redirectUri:'https://example.com/api/v1/huawei/callback',scopes,encryptionKey:Buffer.alloc(32,13).toString('base64'),keyRef:'test'},async(_url,init)=>{
   const input=new URLSearchParams(String(init?.body));
   if(input.get('grant_type')==='refresh_token')refreshed++;else{exchanged++;await exchangeGate?.();}
   return new Response(JSON.stringify({access_token:'isolated-upstream-access',refresh_token:'isolated-upstream-refresh',expires_in:3600,token_type:'Bearer',scope:(narrowRefresh&&input.get('grant_type')==='refresh_token'?[scopes[0]]:scopes).join(' ')}),{status:200});
  });
  const driver:HealthSyncDriver={requiredScopes:{steps:scopes[0],sleep_duration:scopes[1],heart_rate:scopes[2]},async read(input){
   windows.push({metric:input.metric,from:input.from,to:input.to});await readGate?.(input);
   if(input.metric==='heart_rate'&&heartFailures){heartFailures--;throw new ApiError(503,12002,'test upstream unavailable');}
   if(input.metric==='sleep_duration'&&failSleep)throw new ApiError(503,12002,'test upstream unavailable');
   if(failBackfill&&input.metric==='sleep_duration'&&+input.to-+input.from>20*86400000)throw new ApiError(503,12002,'test backfill unavailable');
   if(paged&&!input.cursor)return {nextCursor:'test-page-2',coveredFrom:input.from,coveredTo:new Date((+input.from+ +input.to)/2)};
   return {coveredFrom:input.from,coveredTo:invalidWindow?new Date(+input.from+1000):input.to};
  },async persist(_tx,context,_page:SyncPage){persisted.set(context.userId,(persisted.get(context.userId)??0)+1);return {received:0,applied:0};}};
  service=new HuaweiService(infra.db,auth,infra.redis,provider,driver);
  app=await NestFactory.create(createModule(auth,undefined,service),{logger:false});configure(app);await app.listen(0,'127.0.0.1');
  base=(await app.getUrl())+'/api/v1';
 });
 afterAll(async()=>{await app?.close();await infra?.close();});
 it('consumes state once, rejects replaced flow and encrypts credentials',async()=>{
  await account();await service.queue.pause();
  const old=await state(),current=await state(),before=exchanged;
  expect((await callback(old)).body.code).toBe(12004);expect(exchanged).toBe(before);
  expect((await callback(current)).body.data).toMatchObject({status:'active',data_access:'unverified'});
  expect((await callback(current)).body.code).toBe(12004);expect(exchanged).toBe(before+1);
  const grant=await infra.db.external_authorizations.findFirstOrThrow({where:{user_id:uid},include:{credentials:true}});
  expect(JSON.stringify(grant)).not.toContain('isolated-upstream-');
  const key=randomUUID(),r=await call('/huawei/authorization?history=keep','DELETE',undefined,key);
  expect(r.status).toBe(202);expect((await call('/huawei/authorization?history=keep','DELETE',undefined,key)).body.data.id).toBe(r.body.data.id);
  expect((await call('/huawei/authorization?history=delete','DELETE',undefined,key)).status).toBe(409);
  expect(await infra.db.authorization_credentials.count({where:{authorization_id:grant.id}})).toBe(0);
  await service.queue.resume();await until(()=>service.cleanup(token,r.body.data.id),x=>x.status==='completed');
  const own=token;await account();expect((await call('/huawei/cleanup/'+r.body.data.id)).status).toBe(404);
  expect((await call('/huawei/status','GET',undefined,undefined,own)).body.data.status).toBe('revoked');
 });
 it('ties callback to the original active app session',async()=>{
  await account();const s=await state();await auth.logout(token);
  expect((await callback(s)).status).toBe(401);
 });
 it('cannot reactivate authorization when revocation wins token exchange race',async()=>{
  await account();let release!:()=>void,entered!:()=>void;
  const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
  exchangeGate=async()=>{entered();await gate;};
  const pending=callback(await state());await started;
  try{expect((await call('/huawei/authorization?history=keep','DELETE',undefined,randomUUID())).status).toBe(202);}finally{release();exchangeGate=undefined;}
  expect((await pending).body.code).toBe(12004);
  expect((await call('/huawei/status')).body.data.status).toBe('revoked');
 });
 it('runs seven-day first and thirty-day backfill, independently retries and emits SSE',async()=>{
  await account();heartFailures=1;const before=windows.length;
  expect((await callback(await state())).status).toBe(200);
  const result=await completed();expect(result.body.data.status).toBe('success');
  const batch=result.body.data.id,rows=await infra.db.health_sync_tasks.findMany({where:{batch_id:batch}});
  expect(rows).toHaveLength(6);expect(rows.filter(x=>x.phase==='initial')).toHaveLength(3);
  for(const t of rows)expect(+t.range_end-+t.range_start).toBe((t.phase==='initial'?7:23)*86400000);
  expect(rows.find(x=>x.phase==='initial'&&x.metric==='heart_rate')!.attempts).toBe(2);
  expect(windows.slice(before).length).toBe(7);
  const grant=await infra.db.external_authorizations.findFirstOrThrow({where:{user_id:uid}});
  const details=await call('/health/sync/'+batch);expect(details.status).toBe(200);
  expect((await call('/health/sync/history')).body.data.items[0].id).toBe(batch);
  const stream=await fetch(base+'/health/sync/'+batch+'/stream',{headers:{Authorization:'Bearer '+token,'Last-Event-ID':'7'}});
  const events=await stream.text();expect(events).toContain('id: 8\nevent: progress');expect(events).toContain('event: done');expect(events).not.toContain('"code":0');
  await infra.db.authorization_credentials.update({where:{authorization_id:grant.id},data:{expires_at:new Date(0)}});
  await infra.db.health_sync_batches.update({where:{id:batch},data:{created_at:new Date(Date.now()-120000)}});
  const key=randomUUID(),sync=await call('/health/sync','POST',{trigger:'manual'},key);
  expect(sync.status).toBe(202);expect((await call('/health/sync','POST',{trigger:'manual'},key)).body.data.id).toBe(sync.body.data.id);
  await completed();expect(refreshed).toBeGreaterThan(0);
  const owner=token;await account();expect((await call('/health/sync/'+batch)).status).toBe(404);
  expect((await call('/health/sync/status','GET',undefined,undefined,owner)).status).toBe(200);
 });
 it('keeps failed metric independent and deletes only the revoked owner history',async()=>{
  await account();failSleep=true;
  try{
   expect((await callback(await state())).status).toBe(200);const result=await completed();expect(result.body.data.status).toBe('partial');
   expect(result.body.data.metrics.find((x:any)=>x.metric==='sleep_duration').status).toBe('failed');
   const r=await call('/huawei/authorization?history=delete','DELETE',undefined,randomUUID());
   await until(()=>service.cleanup(token,r.body.data.id),x=>x.status==='completed');
   expect((await call('/health/sync/status')).status).toBe(404);
   const g=await infra.db.external_authorizations.findFirstOrThrow({where:{user_id:uid}});expect(g.last_synced_at).toBeNull();
  }finally{failSleep=false;}
 });
 it('blocks a late page from persisting after revocation',async()=>{
  await account();let release!:()=>void,entered!:()=>void;
  const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
  readGate=async()=>{entered();await gate;};
  expect((await callback(await state())).status).toBe(200);await started;
  try{expect((await call('/huawei/authorization?history=keep','DELETE',undefined,randomUUID())).status).toBe(202);}finally{release();readGate=undefined;}
  await sleep(400);
  expect(persisted.get(uid)??0).toBe(0);expect((await call('/health/sync/status')).body.data.status).toBe('revoked');
  expect(await infra.db.health_sync_logs.count({where:{status:'running',task:{batch:{authorization:{user_id:uid}}}}})).toBe(0);
 });
 it('keeps remaining scopes usable when refresh narrows the grant',async()=>{
  await account();await service.queue.pause();narrowRefresh=true;
  try{
   expect((await callback(await state())).status).toBe(200);
   const g=await infra.db.external_authorizations.findFirstOrThrow({where:{user_id:uid}});
   await infra.db.authorization_credentials.update({where:{authorization_id:g.id},data:{expires_at:new Date(0)}});
   await service.queue.resume();const result=await completed();
   expect(result.body.data.status).toBe('success');
   expect(result.body.data.metrics.find((m:any)=>m.metric==='steps').status).toBe('success');
   expect(result.body.data.metrics.filter((m:any)=>m.metric!=='steps').every((m:any)=>m.status==='skipped')).toBe(true);
   expect((await call('/huawei/status')).body.data).toMatchObject({status:'active',scopes:[scopes[0]]});
  }finally{narrowRefresh=false;await service.queue.resume();}
 });
 it('does not publish a full sync for an incomplete terminal window',async()=>{
  await account();invalidWindow=true;
  try{
   expect((await callback(await state())).status).toBe(200);expect((await completed()).body.data.status).toBe('failed');
   expect(persisted.get(uid)??0).toBe(0);
   expect((await call('/huawei/status')).body.data.last_sync_at).toBeUndefined();
  }finally{invalidWindow=false;}
 });
 it('recovers committed queued tasks and reports unsupported deletion without false success',async()=>{
  await account();await service.queue.pause();
  expect((await callback(await state())).status).toBe(200);
  const batch=(await call('/health/sync/status')).body.data.id;
  const waiting=await service.queue.getWaiting();expect(waiting).toHaveLength(3);
  for(const job of waiting)await job.remove();expect(await service.queue.getWaiting()).toHaveLength(0);
  await service.recover();expect(await service.queue.getWaiting()).toHaveLength(3);
  await service.queue.resume();expect((await completed()).body.data.status).toBe('success');
  const t=await infra.db.health_sync_tasks.findFirstOrThrow({where:{batch_id:batch}});
  await infra.db.health_sync_logs.update({where:{task_id_attempt:{task_id:t.id,attempt:1}},data:{applied:1,received:1}});
  const r=await call('/huawei/authorization?history=delete','DELETE',undefined,randomUUID());
  const job=await until(()=>service.cleanup(token,r.body.data.id),x=>x.status==='failed');
  expect(job.error_code).toBe(12003);expect((await call('/huawei/authorize','POST')).status).toBe(409);
  expect((await call('/health/sync/'+batch)).status).toBe(200);
 });
 it('covers a window across two pages without losing coverage on the final page',async()=>{
  await account();paged=true;
  try{
   expect((await callback(await state())).status).toBe(200);const result=await completed();expect(result.body.data.status).toBe('success');
   const rows=await infra.db.health_sync_tasks.findMany({where:{batch_id:result.body.data.id}});
   expect(rows.every(t=>Number(t.covered_from)===+t.range_start&&Number(t.covered_to)===+t.range_end&&t.cursor_value===null)).toBe(true);
   expect(persisted.get(uid)).toBe(12);
  }finally{paged=false;}
 });
 it('does not skip a failed older window on the next manual sync',async()=>{
  await account();failBackfill=true;
  try{
   expect((await callback(await state())).status).toBe(200);const failed=await completed();expect(failed.body.data.status).toBe('partial');
   failBackfill=false;
   await infra.db.health_sync_batches.update({where:{id:failed.body.data.id},data:{created_at:new Date(Date.now()-120000)}});
   await service.queue.pause();
   const r=await call('/health/sync','POST',{trigger:'manual'},randomUUID());expect(r.status).toBe(202);
   const rows=await infra.db.health_sync_tasks.findMany({where:{batch_id:r.body.data.id}});
   expect(+rows.find(t=>t.metric==='sleep_duration')!.range_start).toBeLessThan(Date.now()-29*86400000);
   expect(+rows.find(t=>t.metric==='steps')!.range_start).toBeGreaterThan(Date.now()-2*86400000);
   await service.queue.resume();expect((await completed()).body.data.status).toBe('success');
  }finally{failBackfill=false;await service.queue.resume();}
 });
 it('rejects sync replay after revocation and across a new authorization generation',async()=>{
  await account();expect((await callback(await state())).status).toBe(200);await completed();
  const key=randomUUID(),input={trigger:'manual'};
  expect((await call('/health/sync','POST',input,key)).status).toBe(202);
  const revoke=await call('/huawei/authorization?history=keep','DELETE',undefined,randomUUID());
  await until(()=>service.cleanup(token,revoke.body.data.id),x=>x.status==='completed');
  expect((await call('/health/sync','POST',input,key)).status).toBe(403);
  expect((await callback(await state())).status).toBe(200);
  expect((await call('/health/sync','POST',input,key)).status).toBe(409);await completed();
 });
 it('resumes cancelled backfill coverage after keep and reauthorization',async()=>{
  await account();let release!:()=>void,entered!:()=>void;
  const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
  readGate=async input=>{if(+input.to-+input.from>20*86400000){entered();await gate;}};
  try{
   expect((await callback(await state())).status).toBe(200);await started;
   const r=await call('/huawei/authorization?history=keep','DELETE',undefined,randomUUID());
   release();readGate=undefined;
   await until(()=>service.cleanup(token,r.body.data.id),x=>x.status==='completed');
   await service.queue.pause();expect((await callback(await state())).status).toBe(200);
   const batch=(await call('/health/sync/status')).body.data.id;
   const tasks=await infra.db.health_sync_tasks.findMany({where:{batch_id:batch}});
   expect(tasks.every(t=>+t.range_start<Date.now()-29*86400000)).toBe(true);
   await service.queue.resume();expect((await completed()).body.data.status).toBe('success');
  }finally{release?.();readGate=undefined;await service.queue.resume();}
 });
 it('fills older coverage even when revocation happened before backfill was created',async()=>{
  await account();let release!:()=>void;
  const gate=new Promise<void>(r=>release=r);
  readGate=async input=>{if(input.metric==='heart_rate')await gate;};
  try{
   expect((await callback(await state())).status).toBe(200);
   await until(()=>infra.db.health_sync_tasks.count({where:{metric:'steps',state:'success',batch:{authorization:{user_id:uid}}}}),n=>n===1);
   expect(await infra.db.health_sync_tasks.count({where:{phase:'backfill',batch:{authorization:{user_id:uid}}}})).toBe(0);
   const r=await call('/huawei/authorization?history=keep','DELETE',undefined,randomUUID());
   release();readGate=undefined;
   await until(()=>service.cleanup(token,r.body.data.id),x=>x.status==='completed');
   await service.queue.pause();expect((await callback(await state())).status).toBe(200);
   const batch=(await call('/health/sync/status')).body.data.id;
   const task=await infra.db.health_sync_tasks.findFirstOrThrow({where:{batch_id:batch,metric:'steps'}});
   expect(+task.range_start).toBeLessThan(Date.now()-29*86400000);
   await service.queue.resume();expect((await completed()).body.data.status).toBe('success');
  }finally{release?.();readGate=undefined;await service.queue.resume();}
 });
});
