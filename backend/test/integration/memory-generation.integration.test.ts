import 'reflect-metadata';
import {beforeAll,afterAll,it,expect} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {randomUUID} from 'node:crypto';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {MemoryService} from '../../src/memory/service';
import {ChatService} from '../../src/chat/service';
import {createModule,configure} from '../../src/app';
const run=process.env.ANBAN_ISOLATED_TEST;if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let infra:Infrastructure,auth:AuthService,chat:ChatService,memory:MemoryService,app:any,token:string,base:string,topic:string,now=new Date();const contexts:any[]=[];let release:(()=>void)|undefined,entered:(()=>void)|undefined;
async function call(path:string,method='GET',body?:unknown){const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
async function terminal(id:string){for(let i=0;i<300;i++){const r=(await call('/generations/'+id)).body.data;if(['completed','failed'].includes(r?.state))return r;await new Promise(r=>setTimeout(r,20));}throw Error('timeout');}
beforeAll(async()=>{infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);memory=new MemoryService(infra.db,auth,()=>now);const provider={async *generate(context:any,signal:AbortSignal){contexts.push(context);yield {type:'delta',block_id:'t',text:'before'};if(context.input.text==='gate'){entered?.();await new Promise<void>(r=>{release=r;signal.addEventListener('abort',()=>r(),{once:true});});}yield {type:'delta',block_id:'t',text:'late-private'};yield {type:'done'};}};chat=new ChatService(infra.db,auth,infra.redis,provider,()=>now,undefined,memory);app=await NestFactory.create(createModule(auth,undefined,undefined,undefined,undefined,chat,undefined,memory),{logger:false});configure(app);await app.listen(0,'127.0.0.1');base=(await app.getUrl())+'/api/v1';token=(await auth.register({username:'MemoryWorker01',password:'isolated-memory-password',device_id:'phone',device_name:'Android'})).access_token;topic=(await call('/conversations','POST',{title:'topic'})).body.data.id;});
afterAll(async()=>{release?.();await app?.close();await infra?.close();});
it('uses only confirmed active memories across conversations',async()=>{await call('/memories','POST',{category:'跨会话',content:'confirmed-secret'});const actor=await auth.authorize(token);await infra.db.user_memories.create({data:{id:randomUUID(),user_id:actor.id,category:'到期',content:'expired-secret',status:'active',source:'manual',confirmed_at:now,valid_until:new Date(+now-1000)}});const task=(await call('/conversations/'+topic+'/messages','POST',{text:'normal',mode:'queue'})).body.data;expect((await terminal(task.id)).state).toBe('completed');const context=contexts.find(c=>c.task_id===task.id);expect(context.memories?.map((m:any)=>m.content)).toEqual(['confirmed-secret']);expect(JSON.stringify(context)).not.toContain('expired-secret');});
for(const change of ['revision','expiry','heartbeat'])it('blocks late private fragments after memory '+change,async()=>{await call('/memories','POST',{category:'guard',content:'protected',valid_until:new Date(+now+5000).toISOString()});const ready=new Promise<void>(r=>entered=r),task=(await call('/conversations/'+topic+'/messages','POST',{text:'gate',mode:'queue'})).body.data;await ready;entered=undefined;if(change==='revision'||change==='heartbeat')await call('/memories','POST',{category:'changed',content:'changed'});else now=new Date(+now+6000);if(change==='heartbeat')await new Promise(r=>setTimeout(r,1500));release?.();const done=await terminal(task.id);expect(done.state).toBe('failed');expect(done.error_code).toBe(16001);expect(done.result.text??'').not.toContain('late-private');});
it('does not reuse private history after its memory is deleted',async()=>{const m=(await call('/memories','POST',{category:'forget',content:'old-private-memory'})).body.data;const first=(await call('/conversations/'+topic+'/messages','POST',{text:'old-private-prompt',mode:'queue'})).body.data;await terminal(first.id);await call('/memories/'+m.id+'?version=1','DELETE');now=new Date(+now+1000);const second=(await call('/conversations/'+topic+'/messages','POST',{text:'fresh-question',mode:'queue'})).body.data;await terminal(second.id);const context=contexts.find(c=>c.task_id===second.id);expect(JSON.stringify(context.history)).not.toContain('old-private-prompt');expect(JSON.stringify(context.history)).not.toContain('late-private');});
it.each([-8000,0,8000])('filters history but retains new turns with clock offset %i',async offset=>{
 const before=now;
 try{
  now=new Date(Date.now()+offset);
  const id=(await call('/conversations','POST',{title:'boundary'})).body.data.id;
  async function ask(text:string){
   const task=(await call('/conversations/'+id+'/messages','POST',{text,mode:'queue'})).body.data;
   expect((await terminal(task.id)).state).toBe('completed');
   return JSON.stringify(contexts.find(c=>c.task_id===task.id).history);
  }
  const m=(await call('/memories','POST',{category:'forget',content:'secret'})).body.data;
  await ask('before-cutoff');
  expect((await call('/memories/'+m.id+'?version=1','DELETE')).status).toBe(200);
  expect(await ask('after-cutoff')).not.toContain('before-cutoff');
  const history=await ask('follow-up');
  expect(history).toContain('after-cutoff');
  expect(history).not.toContain('before-cutoff');
 }finally{now=before;}
});
