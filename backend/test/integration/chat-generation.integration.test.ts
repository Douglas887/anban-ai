import 'reflect-metadata';
import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {randomUUID} from 'node:crypto';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {ChatService} from '../../src/chat/service';
import {createModule,configure} from '../../src/app';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let app:any,infra:Infrastructure,auth:AuthService,chat:ChatService,base:string,token:string,topic:string,otherTopic:string;
let release:(()=>void)|undefined,started:(()=>void)|undefined,calls=0;const contexts:any[]=[];
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function wait(fn:()=>Promise<any>){for(let i=0;i<300;i++){const v=await fn();if(v)return v;await sleep(20);}throw Error('Condition not reached');}
async function call(path:string,method='GET',body?:unknown,key?:string,as=token){const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+as,...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
async function post(text:string,id=topic,mode='queue'){const r=await call('/conversations/'+id+'/messages','POST',{text,mode},randomUUID());expect(r.status).toBe(202);return r.body.data;}
async function terminal(id:string){return wait(async()=>{const r=await call('/generations/'+id);return ['completed','failed','cancelled'].includes(r.body.data?.state)?r.body.data:undefined;});}
beforeAll(async()=>{
 infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);
 const provider={images:true,async *generate(context:any,signal:AbortSignal){calls++;contexts.push(context);yield {type:'delta',block_id:'text',text:'先休息'};
  if(context.input.text==='gate'){started?.();await new Promise<void>(r=>{release=r;signal.addEventListener('abort',()=>r(),{once:true});});}
  if(context.input.text==='fail')throw Error('do not expose upstream body');
  if(context.input.text==='long')yield {type:'delta',block_id:'text',text:'字'.repeat(22000)};
  if(context.input.text==='history-one')yield {type:'delta',block_id:'text',text:'v'+calls};
  yield {type:'delta',block_id:'text',text:'五分钟'};yield {type:'block',block_id:'unsafe',block_type:'schedule_card',action_id:'not-trusted',data:{fields:{}}};yield {type:'done'};
 }};
 chat=new ChatService(infra.db,auth,infra.redis,provider,()=>new Date(),async(_actor,id)=>({url:'https://isolated.invalid/'+id,expires_at:new Date(Date.now()+300000).toISOString()}));
 app=await NestFactory.create(createModule(auth,undefined,undefined,undefined,undefined,chat),{logger:false});configure(app);await app.listen(0,'127.0.0.1');base=(await app.getUrl())+'/api/v1';
 token=(await auth.register({username:'ChatWorker_01',password:'isolated-worker-password',device_id:'phone',device_name:'Android'})).access_token;
 topic=(await call('/conversations','POST',{title:'第一主题'},randomUUID())).body.data.id;otherTopic=(await call('/conversations','POST',{title:'第二主题'},randomUUID())).body.data.id;
});
afterAll(async()=>{release?.();await app?.close();await infra?.close();});
describe.sequential('API06 durable generation and replay',()=>{
 it('persists validated fragments, one answer and resumable SSE without invoking the provider again',async()=>{
  const t=await post('普通回答'),done=await terminal(t.id);expect(done.state).toBe('completed');expect(done.result.text).toContain('先休息五分钟');expect(done.result.is_selected).toBe(true);
  expect(done.result.blocks[1].type).toBe('text');expect(JSON.stringify(done)).not.toContain('not-trusted');
  const before=calls,r=await fetch(base+'/generations/'+t.id+'/stream',{headers:{Authorization:'Bearer '+token,'Last-Event-ID':'1'}}),stream=await r.text();expect(r.status).toBe(200);expect(stream).not.toContain('event: start');expect(stream).toContain('event: delta');expect(stream).toContain('event: done');expect(calls).toBe(before);
 });
 it('serializes one conversation while another conversation can finish independently',async()=>{
  const entered=new Promise<void>(r=>started=r),one=await post('gate');await entered;started=undefined;
  const two=await post('queued'),separate=await post('independent',otherTopic);expect((await terminal(separate.id)).state).toBe('completed');expect((await call('/generations/'+two.id)).body.data.state).toBe('queued');
  release?.();expect((await terminal(one.id)).state).toBe('completed');expect((await terminal(two.id)).state).toBe('completed');
  const separateContext=contexts.find(c=>c.task_id===separate.id);expect(separateContext.history).toEqual([]);expect(JSON.stringify(separateContext)).not.toContain(token);
 });
 it('cancels a running generation and ignores late output while retaining valid partial text',async()=>{
  const entered=new Promise<void>(r=>started=r),t=await post('gate');await entered;started=undefined;
  const r=await call('/generations/'+t.id+'/cancel','POST',{},randomUUID());expect(r.status).toBe(200);expect(r.body.data.state).toBe('cancelled');release?.();
  const done=await terminal(t.id);expect(done.result.text).toBe('先休息');expect(done.result.status).toBe('interrupted');
  const events=await infra.db.generation_events.findMany({where:{task_id:t.id},orderBy:{seq:'asc'}});expect(events.filter(e=>['done','error','cancelled'].includes(e.kind))).toHaveLength(1);expect(events.at(-1)?.kind).toBe('cancelled');
 });
 it('preserves partial content after upstream failure and only exposes a sanitized error',async()=>{
  const t=await post('fail'),r=await terminal(t.id);expect(r.state).toBe('failed');expect(r.result.text).toBe('先休息');expect(JSON.stringify(r)).not.toContain('upstream body');
 });
 it('regenerates answer versions and selects exactly one completed answer',async()=>{
  const t=await post('多版本'),one=await terminal(t.id),r=await call('/messages/'+one.result.id+'/regenerate','POST',{},randomUUID());expect(r.status).toBe(202);
  const two=await terminal(r.body.data.id);expect(two.result.version_no).toBe(2);expect(two.result.is_selected).toBe(true);
  const selected=await call('/messages/'+one.result.id+'/select','POST',{version:one.result.version},randomUUID());expect(selected.status).toBe(200);expect(selected.body.data.is_selected).toBe(true);
  expect(await infra.db.messages.count({where:{parent_message_id:one.message_id,is_selected:true}})).toBe(1);
 });
 it('returns 410 for an expired replay cursor while retaining the final answer',async()=>{
  const t=await post('过期重放'),done=await terminal(t.id);await infra.db.generation_events.updateMany({where:{task_id:t.id},data:{expires_at:new Date(Date.now()-1000)}});
  const r=await fetch(base+'/generations/'+t.id+'/stream',{headers:{Authorization:'Bearer '+token,'Last-Event-ID':'1'}});expect(r.status).toBe(410);expect((await r.json()).code).toBe(15003);
  expect((await call('/generations/'+t.id)).body.data.result.text).toBe(done.result.text);
 });
 it('persists valid multibyte answers up to the declared character limit',async()=>{
  const task=await post('long'),done=await terminal(task.id);expect(done.state).toBe('completed');expect(done.result.text).toContain('字'.repeat(22000));
 });
 it('recovers a failed queue delivery that never claimed or invoked the provider',async()=>{
  await chat.runner.queue.pause();let spy:any;
  try{
   const task=await post('recover-before-claim');spy=vi.spyOn(infra.db.ai_generation_tasks,'findUnique').mockRejectedValueOnce(Error('isolated transient initial read'));
   await chat.runner.queue.resume();await wait(async()=>{const job=await chat.runner.queue.getJob(task.id);return await job?.getState()==='failed';});spy.mockRestore();
   await chat.recover();expect((await terminal(task.id)).state).toBe('completed');
  }finally{spy?.mockRestore();await chat.runner.queue.resume();}
 });
 it('uses the selected answer anchored to an earlier prompt after regeneration',async()=>{
  const id=(await call('/conversations','POST',{title:'上下文版本'},randomUUID())).body.data.id;
  const q1=await post('history-one',id),a1=await terminal(q1.id),q2=await post('history-two',id),a2=await terminal(q2.id);
  const r1=await call('/messages/'+a1.result.id+'/regenerate','POST',{},randomUUID()),newOne=await terminal(r1.body.data.id);
  const r2=await call('/messages/'+a2.result.id+'/regenerate','POST',{},randomUUID());await terminal(r2.body.data.id);
  expect(contexts.find(c=>c.task_id===r2.body.data.id).history).toEqual([{role:'user',text:'history-one'},{role:'assistant',text:newOne.result.text}]);
 });
 it('cancels a generation whose captured history includes a deleted prompt',async()=>{
  const id=(await call('/conversations','POST',{title:'删除上下文'},randomUUID())).body.data.id,q1=await post('要删除的私人信息',id);await terminal(q1.id);
  const entered=new Promise<void>(r=>started=r),q2=await post('gate',id);await entered;started=undefined;
  expect((await call('/messages/'+q1.message_id+'?version=1','DELETE',undefined,randomUUID())).status).toBe(200);release?.();
  expect((await terminal(q2.id)).state).toBe('cancelled');
 });
 it('preserves the user supplied order of multiple images in model context',async()=>{
  const ids=['ffffffff-ffff-4fff-8fff-ffffffffffff','00000000-0000-4000-8000-000000000000'],uid=(await auth.authorize(token)).id;
  await infra.db.files.createMany({data:ids.map(id=>({id,user_id:uid,storage:'local',object_key:'isolated/'+id,mime:'image/png',size_bytes:100n,status:'ready',purpose:'chat'}))});
  const r=await call('/conversations/'+topic+'/messages','POST',{text:'比较第一张和第二张',file_ids:ids,mode:'queue'},randomUUID());expect(r.status).toBe(202);expect((await terminal(r.body.data.id)).state).toBe('completed');
  expect(contexts.find(c=>c.task_id===r.body.data.id).images.map((i:any)=>i.url)).toEqual(['https://isolated.invalid/ffffffff-ffff-4fff-8fff-ffffffffffff','https://isolated.invalid/00000000-0000-4000-8000-000000000000']);
 });
 it('rejects unsupported card execution without mutating its pending state',async()=>{
  const t=await post('操作卡边界'),done=await terminal(t.id),id=randomUUID();await infra.db.message_actions.create({data:{id,message_id:done.result.id,kind:'schedule',payload:{preview_id:'not-installed'},action_key:randomUUID()}});
  const r=await call('/message-actions/'+id+'/confirm','POST',{version:1},randomUUID());expect(r.status).toBe(503);expect((await infra.db.message_actions.findUniqueOrThrow({where:{id}})).status).toBe('pending');
  expect((await call('/message-actions/'+id+'/reject','POST',{version:1},randomUUID())).status).toBe(200);expect((await infra.db.message_actions.findUniqueOrThrow({where:{id}})).payload).toEqual({});
 });
 it('stops old-session output after a new login and preserves only already validated text',async()=>{
  const entered=new Promise<void>(r=>started=r),t=await post('gate');await entered;started=undefined;const oldToken=token;
  const login=await auth.login({username:'ChatWorker_01',password:'isolated-worker-password',device_id:'new-phone',device_name:'Android'});token=login.access_token;release?.();
  const done=await terminal(t.id);expect(done.state).toBe('failed');expect(done.error_code).toBe(10002);expect(done.result.text).toBe('先休息');
  expect((await call('/generations/'+t.id,'GET',undefined,undefined,oldToken)).status).toBe(401);
 });
});
