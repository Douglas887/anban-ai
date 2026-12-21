import 'reflect-metadata';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {ChatService} from '../../src/chat/service';
import {createModule,configure} from '../../src/app';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let app:any,infra:Infrastructure,auth:AuthService,chat:ChatService,base:string,token:string,other:string,topic:string,main:string,first:any;
export async function until(fn:()=>Promise<any>){for(let i=0;i<200;i++){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,25));}throw Error('Condition not reached');}
async function call(path:string,method='GET',body?:unknown,key?:string,as=token){const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+as,...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
beforeAll(async()=>{
 infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);chat=new ChatService(infra.db,auth,infra.redis);
 app=await NestFactory.create(createModule(auth,undefined,undefined,undefined,undefined,chat),{logger:false});configure(app);await app.listen(0,'127.0.0.1');base=(await app.getUrl())+'/api/v1';
 const input={username:'ChatBasic_01',password:'isolated-chat-password',device_id:'phone',device_name:'Android'};token=(await auth.register(input)).access_token;other=(await auth.register({...input,username:'ChatBasic_02'})).access_token;
});
afterAll(async()=>{await app?.close();await infra?.close();});
describe.sequential('API06 conversations and offline generation',()=>{
 it('rolls back messages, task and sequence when idempotency persistence fails',async()=>{
  const id=(await call('/conversations','POST',{title:'事务回滚'},randomUUID())).body.data.id,key=randomUUID(),name=process.env.ANBAN_TEST_MYSQL_CONTAINER!;
  if(!name.startsWith('anban-test-mysql-')||!name.endsWith(run!))throw Error('Refusing nonisolated SQL');
  const sql=(statement:string)=>execFileSync('docker',['exec','-i',name,'sh','-c','MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"'],{input:'DELIMITER $$\n'+statement+'$$\n',stdio:['pipe','pipe','pipe']});
  sql("CREATE TRIGGER anban_test_chat_failure BEFORE INSERT ON idempotency_records FOR EACH ROW BEGIN IF NEW.idem_key = '"+key+"' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated failure'; END IF; END");
  try{
   expect((await call('/conversations/'+id+'/messages','POST',{text:'回滚正文',mode:'queue'},key)).status).toBe(500);
   expect(await infra.db.messages.count({where:{conversation_id:id}})).toBe(0);expect(await infra.db.ai_generation_tasks.count({where:{conversation_id:id}})).toBe(0);
   expect(await infra.db.conversations.findUnique({where:{id}})).toMatchObject({next_seq:1,version:1});
  }finally{sql('DROP TRIGGER anban_test_chat_failure');}
 });
 it('creates exactly one main conversation under concurrent reads and isolates users',async()=>{
  const r=await Promise.all([call('/conversations'),call('/conversations')]);expect(r.map(x=>x.status)).toEqual([200,200]);main=r[0].body.data.items.find((c:any)=>c.kind==='main').id;expect(r[1].body.data.items.find((c:any)=>c.kind==='main').id).toBe(main);
  expect((await call('/conversations/'+main+'?version=1','DELETE',undefined,randomUUID())).status).toBe(409);
  expect((await call('/conversations/'+main+'/messages','GET',undefined,undefined,other)).status).toBe(404);
 });
 it('creates and renames a topic with idempotency and optimistic version checking',async()=>{
  const key=randomUUID(),r=await Promise.all([1,2].map(()=>call('/conversations','POST',{title:'午后摄影'},key)));expect(r[0].status).toBe(200);topic=r[0].body.data.id;expect(r[1].body.data.id).toBe(topic);
  expect((await call('/conversations/'+topic,'PATCH',{title:'室内摄影',version:1},randomUUID())).body.data.version).toBe(2);
  expect((await call('/conversations/'+topic,'PATCH',{title:'旧版本',version:1},randomUUID())).status).toBe(409);
 });
 it('persists an offline task as an explicit failure without fabricated assistant text',async()=>{
  const key=randomUUID(),input={text:'五分钟能做什么？',mode:'queue'},r=await call('/conversations/'+topic+'/messages','POST',input,key);expect(r.status).toBe(202);first=r.body.data;
  expect((await call('/conversations/'+topic+'/messages','POST',input,key)).body.data.id).toBe(first.id);
  const task=await until(async()=>{const r=await call('/generations/'+first.id);return r.body.data?.state==='failed'?r.body.data:undefined;});expect(task.error_code).toBe(20001);expect(task.result.text??'').toBe('');
  const list=(await call('/conversations/'+topic+'/messages?limit=1')).body.data;expect(list.items).toHaveLength(1);expect(list.has_more).toBe(true);
  expect((await call('/generations/'+first.id,'GET',undefined,undefined,other)).status).toBe(404);
 });
 it('only edits the latest prompt and invalidates the old generation and idempotent copies',async()=>{
  const msg=(await call('/conversations/'+topic+'/messages')).body.data.items.find((m:any)=>m.sender==='user');
  const r=await call('/messages/'+msg.id,'PATCH',{text:'改成十分钟',version:1},randomUUID());expect(r.status).toBe(202);
  expect((await call('/messages/'+msg.id,'PATCH',{text:'旧版本',version:1},randomUUID())).status).toBe(409);
  expect((await call('/generations/'+first.id)).status).toBe(404);
  const latest=await call('/conversations/'+topic+'/messages','POST',{text:'另一个问题',mode:'queue'},randomUUID());expect(latest.status).toBe(202);
  expect((await call('/messages/'+msg.id,'PATCH',{text:'不能改旧提问',version:2},randomUUID())).status).toBe(409);
 });
 it('clears a conversation without replaying removed content or deleting the topic',async()=>{
  const key=randomUUID(),r=await call('/conversations/'+topic+'/messages','POST',{text:'需要清除的正文',mode:'queue'},key);expect(r.status).toBe(202);
  const detail=(await call('/conversations')).body.data.items.find((c:any)=>c.id===topic);
  expect((await call('/conversations/'+topic+'/messages?version='+detail.version,'DELETE',undefined,randomUUID())).status).toBe(200);
  expect((await call('/conversations/'+topic+'/messages')).body.data.items).toEqual([]);
  expect((await call('/conversations/'+topic+'/messages','POST',{text:'需要清除的正文',mode:'queue'},key)).status).toBe(409);
  expect((await call('/generations/'+r.body.data.id)).status).toBe(404);
  const uid=(await auth.authorize(token)).id;expect(await infra.db.messages.count({where:{conversation:{user_id:uid},body:{not:null}}})).toBe(0);
  expect(await infra.db.generation_events.count({where:{task:{conversation_id:topic}}})).toBe(0);
 });
});
