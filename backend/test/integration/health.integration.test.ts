import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {spawn,ChildProcess,execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {HealthService} from '../../src/health/service';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
const db=new PrismaClient();
function isolatedSql(sql:string){
 const name=process.env.ANBAN_TEST_MYSQL_CONTAINER;if(name!=='anban-test-mysql-'+run)throw Error('Refusing non-isolated SQL');
 execFileSync('docker',['exec','-i',name,'sh','-c','MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"'],{input:'DELIMITER $$\n'+sql+'$$\n',stdio:['pipe','pipe','pipe']});
}
let child:ChildProcess,base:string,token:string,other:string,manualId:string,createKey:string,uid:string,otherId:string,grantId:string,sourceId:string,stepId:string,heartId:string,activityId:string,foreignStepId:string;
const login={username:'Health_01',password:'isolated-health-password',device_id:'health-phone',device_name:'Android'};
const entry={kind:'nap',at:'2026-12-14T13:00:00+08:00',duration_minutes:20,description:'用户自述午休'};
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
 other=(await call('/auth/register','POST',{...login,username:'Health_02',agreement_accepted:true})).body.data.access_token;
 uid=(await db.users.findUniqueOrThrow({where:{username:'health_01'}})).id;otherId=(await db.users.findUniqueOrThrow({where:{username:'health_02'}})).id;
});
afterAll(async()=>{if(child&&child.exitCode===null)await new Promise<void>(r=>{child.once('exit',()=>r());child.kill();});await db.$disconnect();});
describe.sequential('API04 isolated health records',()=>{
 it('shows missing data without manufacturing zeros or requiring Huawei authorization',async()=>{
  const r=await call('/health/overview?date=2026-12-14');expect(r.status).toBe(200);
  expect(r.body.data.values).toHaveLength(4);expect(r.body.data.values.every((v:any)=>v.status==='missing'&&v.value===undefined)).toBe(true);
  for(const route of ['sleep','heart-rate','steps','activities','manual-records']){
   const list=await call('/health/'+route+'?start_date=2026-12-13&end_date=2026-12-14');expect(list.status).toBe(200);expect(list.body.data).toEqual({items:[],has_more:false});
  }
  expect((await call('/health/corrections')).body.data).toEqual({items:[],has_more:false});
  expect((await call('/health/baselines?date=2026-12-14&metric=steps')).body.data).toEqual([
   {metric:'steps',days:7,valid_days:0,unit:'steps',label:'missing'},
   {metric:'steps',days:30,valid_days:0,unit:'steps',label:'missing'},
  ]);
  expect((await call('/health/overview','GET',undefined,undefined,'')).status).toBe(401);
 });
 it('persists one self report for concurrent retries and keeps it out of wearable summaries',async()=>{
  createKey=randomUUID();const results=await Promise.all([1,2].map(()=>call('/health/manual-records','POST',entry,createKey)));
  expect(results.map(r=>r.status)).toEqual([200,200]);manualId=results[0].body.data.id;expect(results[1].body.data.id).toBe(manualId);
  const list=await call('/health/manual-records?start_date=2026-12-14&end_date=2026-12-14');expect(list.body.data.items[0].entry).toMatchObject({kind:'nap',duration_minutes:20,description:entry.description});
  expect((await call('/health/overview?date=2026-12-14')).body.data.values.every((v:any)=>v.value===undefined)).toBe(true);
  expect((await call('/health/manual-records','POST',{...entry,description:'不同正文'},createKey)).status).toBe(409);
 });
 it('validates timestamps, exact dates, strict fields and bounded ranges',async()=>{
  for(const body of [{...entry,user_id:otherId},{...entry,at:'2026-12-14T13:00:00'},{...entry,duration_minutes:0}])expect((await call('/health/manual-records','POST',body,randomUUID())).status).toBe(400);
  expect((await call('/health/overview?date=2026-02-30')).status).toBe(400);
  expect((await call('/health/summaries?start_date=2026-12-14&end_date=2026-12-13')).status).toBe(400);
  expect((await call('/health/summaries?start_date=2020-01-01&end_date=2026-12-14')).status).toBe(400);
  expect((await call('/health/trends?metric=steps&range=7d&start_date=2026-12-01&end_date=2026-12-07')).status).toBe(400);
 });
 it('isolates self reports, physically deletes their text and rejects replay of deleted creation',async()=>{
  expect((await call('/health/manual-records?start_date=2026-12-14&end_date=2026-12-14','GET',undefined,undefined,other)).body.data.items).toEqual([]);
  expect((await call('/health/manual-records/'+manualId,'DELETE',undefined,randomUUID(),other)).status).toBe(404);
  const key=randomUUID();expect((await call('/health/manual-records/'+manualId,'DELETE',undefined,key)).body.data).toEqual({changed:true});
  expect((await call('/health/manual-records/'+manualId,'DELETE',undefined,key)).body.data).toEqual({changed:true});
  expect((await call('/health/manual-records','POST',entry,createKey)).status).toBe(409);
  expect((await call('/health/manual-records?start_date=2026-12-14&end_date=2026-12-14')).body.data.items).toEqual([]);
  const idem=await db.idempotency_records.findFirstOrThrow({where:{user_id:uid,idem_key:createKey}});expect(JSON.stringify(idem.result)).not.toContain(entry.description);
 });
 it('rejects stale-session write replay after another device logs in',async()=>{
  const key=randomUUID(),created=await call('/health/manual-records','POST',entry,key);expect(created.status).toBe(200);manualId=created.body.data.id;
  const old=token;token=(await call('/auth/login','POST',{...login,device_id:'replacement-health-phone'})).body.data.access_token;
  expect((await call('/health/manual-records','POST',entry,key,old)).status).toBe(401);
 });
 it('queries normalized SQL fixtures with independent units, ownership and coverage',async()=>{
  grantId=randomUUID();sourceId=randomUUID();stepId=randomUUID();heartId=randomUUID();activityId=randomUUID();foreignStepId=randomUUID();
  const foreignGrant=randomUUID(),foreignSource=randomUUID();
  await db.external_authorizations.createMany({data:[{id:grantId,user_id:uid,status:'active',generation:1},{id:foreignGrant,user_id:otherId,status:'active',generation:1}]});
  await db.health_data_sources.createMany({data:[{id:sourceId,authorization_id:grantId,source_key:'isolated-sql-fixture'},{id:foreignSource,authorization_id:foreignGrant,source_key:'isolated-sql-fixture'}]});
  const common={source_id:sourceId,generation:1,synced_at:new Date('2026-12-16T00:00:00Z')};
  for(let d=8;d<=15;d++)await db.step_records.create({data:{...common,id:d===14?stepId:randomUUID(),record_key:'steps-'+d,measured_at:new Date(Date.UTC(2026,11,d-1,16)),ends_at:new Date(Date.UTC(2026,11,d,16)),steps:d===15?99999:1000}});
  await db.step_records.create({data:{id:foreignStepId,source_id:foreignSource,generation:1,record_key:'foreign',measured_at:new Date('2026-12-13T16:00:00Z'),ends_at:new Date('2026-12-14T16:00:00Z'),steps:9999}});
  await db.heart_rate_records.createMany({data:[
   {...common,id:heartId,record_key:'heart-a',measured_at:new Date('2026-12-14T01:10:00Z'),bpm:60},
   {...common,id:randomUUID(),record_key:'heart-b',measured_at:new Date('2026-12-14T01:40:00Z'),bpm:100},
   {...common,id:randomUUID(),record_key:'heart-c',measured_at:new Date('2026-12-13T01:10:00Z'),bpm:100},
  ]});
  await db.sleep_records.create({data:{...common,id:randomUUID(),record_key:'sleep',measured_at:new Date('2026-12-13T15:00:00Z'),ends_at:new Date('2026-12-14T00:00:00Z'),duration_sec:28800}});
  await db.activity_records.create({data:{...common,id:activityId,record_key:'activity',activity_type:'walking',measured_at:new Date('2026-12-14T09:00:00Z'),ends_at:new Date('2026-12-14T09:30:00Z'),duration_sec:1800}});
  const batch=randomUUID();await db.health_sync_batches.create({data:{id:batch,authorization_id:grantId,generation:1,trigger_type:'isolated_fixture',phase:'incremental',status:'success'}});
  for(const metric of ['sleep_duration','heart_rate','steps','activity_duration']){
   const id=randomUUID();await db.health_sync_tasks.create({data:{id,batch_id:batch,metric,phase:'incremental',range_start:new Date('2026-12-07T16:00:00Z'),range_end:new Date('2026-12-15T16:00:00Z'),covered_from:new Date('2026-12-07T16:00:00Z'),covered_to:new Date('2026-12-15T16:00:00Z'),last_success_at:new Date('2026-12-16T00:00:00Z'),state:'success',attempts:1}});
   await db.health_sync_logs.create({data:{id:randomUUID(),task_id:id,attempt:1,status:'success',received:1,applied:1}});
  }
  const r=await call('/health/overview?date=2026-12-14');expect(r.status).toBe(200);
  const values=Object.fromEntries(r.body.data.values.map((v:any)=>[v.metric,v]));
  expect(values.sleep_duration).toMatchObject({value:480,unit:'min',status:'available'});
  expect(values.heart_rate).toMatchObject({value:80,unit:'bpm',status:'available'});
  expect(values.steps).toMatchObject({value:1000,unit:'steps',status:'available'});
  expect(values.activity_duration).toMatchObject({value:30,unit:'min',status:'available'});
  const mine=await call('/health/steps?start_date=2026-12-14&end_date=2026-12-14');expect(mine.body.data.items.map((r:any)=>r.id)).toEqual([stepId]);
  expect((await call('/huawei/authorize','POST')).body.code).toBe(12003);
 });
 it('binds stable cursors to metric, date filter, timezone and owner',async()=>{
  const path='/health/steps?start_date=2026-12-08&end_date=2026-12-15&limit=1';
  const first=await call(path);expect(first.body.data.has_more).toBe(true);const cursor=first.body.data.next_cursor;
  const next=await call(path+'&cursor='+cursor);expect(next.body.data.items[0].id).toBe(stepId);expect(next.body.data.items[0].id).not.toBe(first.body.data.items[0].id);
  const narrow='/health/steps?start_date=2026-12-14&end_date=2026-12-15&limit=1',narrowFirst=await call(narrow),narrowNext=await call(narrow+'&cursor='+narrowFirst.body.data.next_cursor);
  expect(narrowNext.body.data.items.map((r:any)=>r.id)).toEqual([stepId]);expect(narrowNext.body.data.has_more).toBe(false);
  expect((await call('/health/heart-rate?start_date=2026-12-08&end_date=2026-12-15&cursor='+cursor)).status).toBe(400);
  expect((await call(path+'&cursor='+cursor,'GET',undefined,undefined,other)).status).toBe(400);
  expect((await call(path.replace('2026-12-08','2026-12-09')+'&cursor='+cursor)).status).toBe(400);
  await call('/users/me/settings','PATCH',{timezone:'America/New_York'},randomUUID());
  expect((await call(path+'&cursor='+cursor)).status).toBe(400);
  await call('/users/me/settings','PATCH',{timezone:'Asia/Shanghai'},randomUUID());
 });
 it('excludes comparison day from baselines and weights multi-day heart samples',async()=>{
  const r=await call('/health/baselines?date=2026-12-15&metric=steps');expect(r.status).toBe(200);
  expect(r.body.data[0]).toMatchObject({days:7,valid_days:7,mean:1000,label:'incomparable'});
  expect(r.body.data[1]).toMatchObject({days:30,valid_days:7,label:'insufficient_data'});expect(r.body.data[1].mean).toBeUndefined();
  const trend=await call('/health/trends?metric=heart_rate&start_date=2026-12-13&end_date=2026-12-14&granularity=month');
  expect(trend.body.data).toMatchObject({granularity:'month',aggregation:'weighted_mean'});expect(trend.body.data.points[0]).toMatchObject({value:86.6667,status:'partial'});
  expect((await call('/health/trends?metric=steps&start_date=2026-12-14&end_date=2026-12-14&granularity=hour')).body.code).toBe(13001);
 });
 it('provides hourly heart sample means without inventing finer wearable intervals',async()=>{
  const r=await call('/health/trends?metric=heart_rate&start_date=2026-12-14&end_date=2026-12-14&granularity=hour');expect(r.status).toBe(200);
  expect(r.body.data.points).toHaveLength(24);
  expect(r.body.data.points.find((p:any)=>p.at==='2026-12-14T01:00:00.000Z')).toMatchObject({value:80,status:'available'});
  expect(r.body.data.points.find((p:any)=>p.at==='2026-12-14T02:00:00.000Z')).not.toHaveProperty('value');
 });
 it('keeps unknown interval readings visible and marks their statistics incomparable',async()=>{
  const id=randomUUID();await db.step_records.create({data:{id,source_id:sourceId,generation:1,record_key:'unknown-end',measured_at:new Date('2026-12-16T01:00:00Z'),steps:900}});
  const list=await call('/health/steps?start_date=2026-12-16&end_date=2026-12-16');expect(list.body.data.items.map((r:any)=>r.id)).toContain(id);
  const value=(await call('/health/overview?date=2026-12-16')).body.data.values.find((v:any)=>v.metric==='steps');expect(value.status).toBe('incomparable');expect(value).not.toHaveProperty('value');
 });
 it('creates one correction under optimistic concurrency and preserves raw device values',async()=>{
  const body={record_id:stepId,metric:'steps',kind:'replace',value:1200,version:1},key=randomUUID();
  const r=await Promise.all([call('/health/corrections','POST',body,key),call('/health/corrections','POST',{...body,value:1300},randomUUID())]);
  expect(r.map(x=>x.status).sort()).toEqual([200,409]);
  const win=r.find(x=>x.status===200)!,stored=await db.step_records.findUniqueOrThrow({where:{id:stepId}});
  expect(stored.steps).toBe(1000);expect(stored.version).toBe(2);
  const list=(await call('/health/steps?start_date=2026-12-14&end_date=2026-12-14')).body.data.items[0];
  expect(list.value.value).toBe(1000);expect(list.corrected_value).toBe(win.body.data.value);expect(list.version).toBe(2);
  const detail=await call('/health/corrections/'+win.body.data.id);expect(detail.body.data.current).toBe(true);
  expect((await call('/health/corrections/'+win.body.data.id,'GET',undefined,undefined,other)).status).toBe(404);
 });
 it('supersedes old corrections, revokes only the current one and invalidates derived caches',async()=>{
  const old=(await call('/health/corrections')).body.data.items[0];
  await db.health_daily_summaries.create({data:{id:randomUUID(),user_id:uid,local_day:new Date('2026-12-14T00:00:00Z'),timezone:'Asia/Shanghai',metric:'steps',unit:'steps',value:1,coverage:'complete'}});
  await db.health_baselines.create({data:{id:randomUUID(),user_id:uid,metric:'steps',as_of_day:new Date('2026-12-15T00:00:00Z'),window_days:7,mean_value:1}});
  const r=await call('/health/corrections','POST',{record_id:stepId,metric:'steps',kind:'note',note:'只作本人说明',version:2},randomUUID());expect(r.status).toBe(200);
  const prior=(await call('/health/corrections/'+old.id)).body.data;expect(prior.current).toBe(false);
  expect((await call('/health/corrections/'+old.id+'/revoke','POST',{version:prior.version},randomUUID())).status).toBe(409);
  expect(await db.health_daily_summaries.count({where:{user_id:uid,metric:'steps'}})).toBe(0);expect(await db.health_baselines.count({where:{user_id:uid,metric:'steps'}})).toBe(0);
  const id=r.body.data.id,key=randomUUID(),revoked=await call('/health/corrections/'+id+'/revoke','POST',{version:1},key);
  expect(revoked.body.data).toMatchObject({revoked:true,current:false,version:2,record_version:4});
  expect((await call('/health/corrections/'+id+'/revoke','POST',{version:1},key)).body.data).toEqual(revoked.body.data);
  expect((await call('/health/overview?date=2026-12-14')).body.data.values.find((v:any)=>v.metric==='steps').value).toBe(1000);
 });
 it('excludes invalidated observations without replacing them with a healthy zero',async()=>{
  const r=await call('/health/corrections','POST',{record_id:stepId,metric:'steps',kind:'invalid',version:4},randomUUID());expect(r.status).toBe(200);
  const value=(await call('/health/overview?date=2026-12-14')).body.data.values.find((v:any)=>v.metric==='steps');expect(value.status).toBe('missing');expect(value).not.toHaveProperty('value');
  expect((await call('/health/corrections/'+r.body.data.id+'/revoke','POST',{version:1},randomUUID())).status).toBe(200);
  expect((await call('/health/corrections','POST',{record_id:foreignStepId,metric:'steps',kind:'replace',value:1,version:1},randomUUID())).status).toBe(404);
  expect((await call('/health/corrections','POST',{record_id:activityId,metric:'activity_duration',kind:'replace',value:100,version:1},randomUUID())).status).toBe(422);
 });
 it('rolls back correction, version and cache changes when SQL result persistence fails',async()=>{
  const key=randomUUID(),before=await db.heart_rate_records.findUniqueOrThrow({where:{id:heartId}}),count=await db.health_record_corrections.count({where:{user_id:uid}});
  await db.health_daily_summaries.create({data:{id:randomUUID(),user_id:uid,local_day:new Date('2026-12-14T00:00:00Z'),timezone:'Asia/Shanghai',metric:'heart_rate',unit:'bpm',value:80,coverage:'complete'}});
  isolatedSql("CREATE TRIGGER anban_test_health_failure BEFORE INSERT ON idempotency_records FOR EACH ROW BEGIN IF NEW.idem_key = '"+key+"' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated persistence failure'; END IF; END");
  try{
   expect((await call('/health/corrections','POST',{record_id:heartId,metric:'heart_rate',kind:'replace',value:70,version:1},key)).status).toBe(500);
   const after=await db.heart_rate_records.findUniqueOrThrow({where:{id:heartId}});expect(after.version).toBe(before.version);expect(after.current_correction_id).toBe(before.current_correction_id);expect(after.bpm).toBe(60);
   expect(await db.health_record_corrections.count({where:{user_id:uid}})).toBe(count);
   expect(await db.health_daily_summaries.count({where:{user_id:uid,metric:'heart_rate'}})).toBe(1);
   expect(await db.idempotency_records.count({where:{user_id:uid,idem_key:key}})).toBe(0);
  }finally{isolatedSql('DROP TRIGGER anban_test_health_failure');}
 });
 it('keeps historical readings on keep and locally purges imported data on delete without enabling reads',async()=>{
  const archived=randomUUID(),archivedKey=randomUUID();await db.heart_rate_records.create({data:{id:archived,source_id:sourceId,generation:1,record_key:'archived-test',measured_at:new Date('2026-12-16T01:00:00Z'),bpm:75}});
  const archivedBody={record_id:archived,metric:'heart_rate',kind:'note',note:'归档后仍需删除的测试说明',version:1},archivedCorrection=await call('/health/corrections','POST',archivedBody,archivedKey);expect(archivedCorrection.status).toBe(200);
  await db.heart_rate_records.delete({where:{id:archived}});
  expect((await call('/health/corrections/'+archivedCorrection.body.data.id+'/revoke','POST',{version:1},randomUUID())).body.code).toBe(13002);
  const key=randomUUID(),body={record_id:heartId,metric:'heart_rate',kind:'replace',value:70,note:'待删除的测试说明',version:1};
  expect((await call('/health/corrections','POST',body,key)).status).toBe(200);
  async function waitCleanup(id:string){for(let i=0;i<200;i++){const job=await call('/huawei/cleanup/'+id);if(job.body.data.status==='completed')return;if(job.body.data.status==='failed')throw Error('Local cleanup failed: '+job.body.data.error_code);await sleep(100);}throw Error('Cleanup timeout');}
  const keep=await call('/huawei/authorization?history=keep','DELETE',undefined,randomUUID());await waitCleanup(keep.body.data.id);
  expect((await call('/health/steps?start_date=2026-12-14&end_date=2026-12-14')).body.data.items).toHaveLength(1);
  const remove=await call('/huawei/authorization?history=delete','DELETE',undefined,randomUUID());await waitCleanup(remove.body.data.id);
  expect((await call('/health/steps?start_date=2026-12-14&end_date=2026-12-14')).body.data.items).toEqual([]);
  expect(await db.health_record_corrections.count({where:{user_id:uid}})).toBe(0);expect(await db.health_daily_summaries.count({where:{user_id:uid}})).toBe(0);expect(await db.health_baselines.count({where:{user_id:uid}})).toBe(0);
  expect((await call('/health/corrections/'+archivedCorrection.body.data.id)).status).toBe(404);
  expect(JSON.stringify((await db.idempotency_records.findFirstOrThrow({where:{user_id:uid,idem_key:archivedKey}})).result)).not.toContain(archivedBody.note);
  expect((await call('/health/manual-records?start_date=2026-12-14&end_date=2026-12-14')).body.data.items.some((r:any)=>r.id===manualId)).toBe(true);
  expect((await call('/health/steps?start_date=2026-12-14&end_date=2026-12-14','GET',undefined,undefined,other)).body.data.items[0].id).toBe(foreignStepId);
  expect((await call('/health/corrections','POST',body,key)).status).toBe(409);
  const snapshot=await db.idempotency_records.findFirstOrThrow({where:{user_id:uid,idem_key:key}});expect(JSON.stringify(snapshot.result)).not.toContain(body.note);
  expect((await call('/huawei/authorize','POST')).body.code).toBe(12003);
 });
 it('scopes orphan correction cleanup to its owner and authorization generation',async()=>{
  const source=randomUUID(),old=randomUUID(),current=randomUUID();
  await db.health_data_sources.create({data:{id:source,authorization_id:grantId,source_key:'generation-cleanup-test'}});
  for(const [id,generation] of [[old,1],[current,3]] as const)await db.heart_rate_records.create({data:{id,source_id:source,generation,record_key:id,measured_at:new Date('2026-12-16T02:00:00Z'),bpm:80}});
  const key=randomUUID(),oldC=await call('/health/corrections','POST',{record_id:old,metric:'heart_rate',kind:'note',note:'旧代次归档正文',version:1},key);
  const newC=await call('/health/corrections','POST',{record_id:current,metric:'heart_rate',kind:'note',note:'保留新代次',version:1},randomUUID());
  expect(oldC.status).toBe(200);expect(newC.status).toBe(200);await db.heart_rate_records.delete({where:{id:old}});
  const service=new HealthService(db,new AuthService(new MysqlStore(db),process.env.JWT_SECRET!));
  await db.health_daily_summaries.create({data:{id:randomUUID(),user_id:otherId,local_day:new Date('2026-12-16T00:00:00Z'),timezone:'Asia/Shanghai',metric:'steps',unit:'steps',value:9999,coverage:'complete'}});
  await db.$transaction(tx=>service.purgeImported(tx,{userId:otherId,authorizationId:grantId,throughGeneration:1}));
  expect(await db.health_daily_summaries.count({where:{user_id:otherId}})).toBe(1);
  expect(await db.health_record_corrections.count({where:{id:oldC.body.data.id}})).toBe(1);
  await db.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM users WHERE id = ${uid} FOR UPDATE`;await service.purgeImported(tx,{userId:uid,authorizationId:grantId,throughGeneration:1});});
  expect(await db.health_record_corrections.count({where:{id:oldC.body.data.id}})).toBe(0);
  expect(await db.health_record_corrections.count({where:{id:newC.body.data.id}})).toBe(1);expect(await db.heart_rate_records.count({where:{id:current}})).toBe(1);
  expect(await db.health_daily_summaries.count({where:{user_id:otherId}})).toBe(1);
  expect(JSON.stringify((await db.idempotency_records.findFirstOrThrow({where:{user_id:uid,idem_key:key}})).result)).not.toContain('旧代次归档正文');
 });
 it('invalidates retained aggregate caches even when all source details have been archived',async()=>{
  const who=(await call('/auth/register','POST',{...login,username:'Health_03',agreement_accepted:true})).body.data.access_token;
  const user=(await db.users.findUniqueOrThrow({where:{username:'health_03'}})).id;
  await db.external_authorizations.create({data:{id:randomUUID(),user_id:user}});
  await db.health_daily_summaries.create({data:{id:randomUUID(),user_id:user,local_day:new Date('2026-12-14T00:00:00Z'),timezone:'Asia/Shanghai',metric:'steps',unit:'steps',value:300,coverage:'complete'}});
  await db.health_baselines.create({data:{id:randomUUID(),user_id:user,metric:'steps',as_of_day:new Date('2026-12-15T00:00:00Z'),window_days:7,mean_value:300}});
  const r=await call('/huawei/authorization?history=delete','DELETE',undefined,randomUUID(),who);
  for(let i=0;i<100;i++){if((await call('/huawei/cleanup/'+r.body.data.id,'GET',undefined,undefined,who)).body.data.status==='completed')break;await sleep(100);}
  expect(await db.health_daily_summaries.count({where:{user_id:user}})).toBe(0);expect(await db.health_baselines.count({where:{user_id:user}})).toBe(0);
 });
});
