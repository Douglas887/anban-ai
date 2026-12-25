import 'reflect-metadata';
import {beforeAll,afterAll,it,expect} from 'vitest';
import {createServer,ServerResponse} from 'node:http';
import {randomUUID} from 'node:crypto';
import {jwtVerify} from 'jose';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {ChatService} from '../../src/chat/service';
import {MemoryService} from '../../src/memory/service';
import {FeedbackService} from '../../src/feedback/service';
import {AiChatProvider} from '../../src/ai/chat';
import {readAiConfig} from '../../src/ai/config';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let infra:Infrastructure,auth:AuthService,chat:ChatService,token:string,topic:string,memory:MemoryService;
let posts=0,closed=0;const grants:any[]=[],requests:any[]=[];const held=new Map<string,ServerResponse>();
const serviceSecret='isolated-service-'+randomUUID(),taskSecret='isolated-task-'+randomUUID();
const frame=(n:number,event:string,data:unknown)=>`id: ${n}\r\nevent: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
const server=createServer(async(req,res)=>{try{
 await jwtVerify(req.headers.authorization!.slice(7),new TextEncoder().encode(serviceSecret));
 if(req.method==='GET'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:0,message:'success',request_id:'test',data:req.url?.endsWith('/health')?{status:'ready'}:req.url?.endsWith('/version')?{protocol_version:'1.0',service_version:'test'}:{protocol_version:'1.0',capabilities:{text_chat:true,streaming:true},max_images:0,max_context_tokens:32768,block_types:['text']}}));return;}
 const {payload}=await jwtVerify(req.headers['x-task-grant'] as string,new TextEncoder().encode(taskSecret));grants.push(payload);let body='';for await(const chunk of req)body+=chunk;const data=JSON.parse(body);requests.push(data);posts++;const id=data.context.task_id;
 res.setHeader('Content-Type','text/event-stream');res.write(frame(1,'start',{generation_id:id}));res.write(frame(2,'delta',{block_id:'t',text:'你好'}));res.on('close',()=>{closed++;held.delete(id);});
 if(data.input.text==='gate'){held.set(id,res);return;}
 if(data.input.text==='broken'){res.end();return;}
 res.end(frame(3,'block',{block_id:'t',type:'text',data:{text:'你好'}})+frame(4,'done',{generation_id:id}));
 }catch{res.writeHead(401).end();}});
async function wait(fn:()=>Promise<any>){for(let i=0;i<400;i++){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Timed out');}
async function post(text:string){return chat.post(token,topic,{text,mode:'queue'},randomUUID()) as Promise<any>;}
async function terminal(id:string){return wait(async()=>{const task=await infra.db.ai_generation_tasks.findUnique({where:{id},include:{result:true}});return task&&['completed','failed','cancelled'].includes(task.state)?task:undefined;});}
beforeAll(async()=>{
 infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);memory=new MemoryService(infra.db,auth);const feedback=new FeedbackService(infra.db,auth,memory);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as any).port;
 const config=readAiConfig({AI_SERVICE_ENABLED:'true',AI_SERVICE_URL:`http://127.0.0.1:${port}`,AI_ALLOW_LOOPBACK_HTTP:'true',AI_SERVICE_SECRET:serviceSecret,AI_TASK_SECRET:taskSecret})!;
 chat=new ChatService(infra.db,auth,infra.redis,new AiChatProvider(config,(id,attempt)=>chat.aiAuthority(id,attempt)),()=>new Date(),undefined,memory,feedback);
 token=(await auth.register({username:'Bridge_'+run!.slice(0,10),password:'isolated-bridge-password',device_id:'test',device_name:'test'})).access_token;
 topic=(await chat.create(token,{title:'桥接'},randomUUID()) as any).id;
});
afterAll(async()=>{for(const res of held.values())res.end();await chat?.onModuleDestroy();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await infra?.close();});
it('binds task authority to real SQL owner, attempt, lease and current session',async()=>{
 await chat.runner.queue.pause();try{
  const task=await post('authority');await expect(chat.aiAuthority(task.id,1)).rejects.toThrow();
  await infra.db.ai_generation_tasks.update({where:{id:task.id},data:{state:'running',attempt:3,lease_until:new Date(Date.now()+30000)}});
  const a=await chat.aiAuthority(task.id,3),actor=await auth.authorize(token);expect(a).toMatchObject({sub:actor.id,task_id:task.id,grant_version:3});expect(a.expires_at).toBeLessThanOrEqual(Date.now()+30000);
  await expect(chat.aiAuthority(task.id,2)).rejects.toThrow();await infra.db.ai_generation_tasks.update({where:{id:task.id},data:{lease_until:new Date(Date.now()-1)}});await expect(chat.aiAuthority(task.id,3)).rejects.toThrow();
  await chat.cancel(token,task.id,randomUUID());
 }finally{await chat.runner.queue.resume();}
});
it('persists HTTP text stream once and replays without invoking upstream again',async()=>{
 const task=await post('hello'),done=await terminal(task.id);expect(done.state).toBe('completed');expect(done.result.body).toBe('你好');const before=posts;
 expect((await chat.task(token,task.id)).state).toBe('completed');const events=await chat.streamBatch(token,task.id,0);expect(events.events.map(e=>e.event)).toEqual(['start','delta','block','done']);await chat.streamBatch(token,task.id,1);expect(posts).toBe(before);
 const grant=grants.find(g=>g.task_id===task.id);expect(grant).toMatchObject({sub:(await auth.authorize(token)).id,grant_version:1,tools:[],metrics:[],allow_details:false});expect(JSON.stringify(requests)).not.toContain(token);
});
it('fails interrupted upstream rather than persisting completed',async()=>{const task=await post('broken'),done=await terminal(task.id);expect(done.state).toBe('failed');expect(done.result.status).toBe('interrupted');expect(done.error_code).toBe(20002);});
it.each(['cancel','memory','feedback','logout'])('closes upstream and prevents late completion after %s',async(mode)=>{
 const task=await post('gate');await wait(async()=>held.has(task.id));await wait(async()=>(await infra.db.messages.findUnique({where:{generation_task_id:task.id}}))?.body==='你好');const before=closed;
 if(mode==='cancel')await chat.cancel(token,task.id,randomUUID());else if(mode==='logout')await auth.logout(token);else{const user=(await auth.authorize(token)).id;await chat.access.user(user,tx=>tx.users.update({where:{id:user},data:mode==='memory'?{memory_version:{increment:1}}:{feedback_version:{increment:1}}}));}
 const done=await terminal(task.id);await wait(async()=>closed>before);expect(done.state).toBe(mode==='cancel'?'cancelled':'failed');expect(done.result.body).toBe('你好');expect(await infra.db.generation_events.count({where:{task_id:task.id,kind:'done'}})).toBe(0);
});
