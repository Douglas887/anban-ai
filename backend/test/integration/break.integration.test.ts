import 'reflect-metadata';
import {randomBytes} from 'node:crypto';
import {startBreakAi} from '../fixtures/break-ai';
import {ToolsService} from '../../src/tools/service';
import {ToolQueries} from '../../src/tools/queries';
import {readToolsConfig} from '../../src/tools/config';
import {ProfileService} from '../../src/profiles/service';
import {HealthService} from '../../src/health/service';
import {randomUUID} from 'node:crypto';
import {NestFactory} from '@nestjs/core';
import {it,expect} from 'vitest';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {ChatService} from '../../src/chat/service';
import {ActivityService} from '../../src/activity/service';
import {CalendarService} from '../../src/calendar/service';
import {FeedbackService} from '../../src/feedback/service';
import {MemoryService} from '../../src/memory/service';
import {configure,createModule} from '../../src/app';

const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||new URL(process.env.DATABASE_URL!).pathname!=='/anban_test_'+run)throw Error('Use isolated runner');

it('five-minute chat creates a real recommendation, tracks active time and records explicit feedback',async()=>{
 const infra=new Infrastructure(process.env.REDIS_URL!);
 await infra.ready();
 const auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);
 const memory=new MemoryService(infra.db,auth);
 const feedback=new FeedbackService(infra.db,auth,memory);
 const calendar=new CalendarService(infra.db,auth,infra.redis);
 let now=Date.now();
 const activity=new ActivityService(infra.db,auth,calendar,()=>new Date(now),undefined,feedback);
 const candidate={title:'观察光影',instructions:'不妨观察一下光影',duration_minutes:5,category_id:'photography',direction:'discovery',rationale:'适合短暂课间'};
 let bridge:Awaited<ReturnType<typeof startBreakAi>>|undefined;
 const provider={async *generate(ctx:any,signal:AbortSignal){
   if(ctx.input.text==='无效候选'){
    for(const [id,data] of Object.entries({
     forged:{...candidate,recommendation_id:'fake'},wrongDuration:{...candidate,duration_minutes:4},
     unknown:{...candidate,title:'未登记模板'},
    }))yield {type:'block',block_id:id,block_type:'activity_card',data};
    yield {type:'done'};
    return;
   }
   if(bridge&&ctx.input.text!=='中断'){
    yield* bridge.provider.generate(ctx,signal);
    return;
   }
   yield {type:'delta',block_id:'text',text:'试试摄影'};
   yield {type:'block',block_id:'photo',block_type:'activity_card',data:candidate};
   if(ctx.input.text==='中断')throw Error('interrupted');
   yield {type:'done'};
 }};
 const chat=new ChatService(infra.db,auth,infra.redis,provider,()=>new Date(),undefined,memory,feedback);
 const config=readToolsConfig({AI_TOOLS_ENABLED:'true',AI_TASK_SECRET:randomBytes(48).toString('hex'),
  AI_TOOLS_SERVICE_SECRET:randomBytes(48).toString('hex')})!;
 const profiles=new ProfileService(infra.db,auth,infra.redis,feedback);
 const tools=new ToolsService(config,chat,new ToolQueries(profiles,new HealthService(infra.db,auth),calendar,activity,memory,feedback));
 chat.toolScopeGuard=(tx,user,task)=>tools.verifyTaskScope(tx,user,task);
 const app=await NestFactory.create(createModule(auth,profiles,undefined,undefined,calendar,chat,undefined,memory,activity,feedback,undefined,tools),{logger:false});
 try{
  configure(app);await app.listen(0,'127.0.0.1');
  const base=await app.getUrl()+'/api/v1';
  if(process.env.ANBAN_BREAK_INTEROP==='1'){
   bridge=await startBreakAi(new URL(base).port,config,(id,attempt)=>tools.chatAuthority(id,attempt,true));
  }
  const register=async(username:string)=>(await auth.register({username,password:'isolated-break-password',device_id:'phone',device_name:'Android'})).access_token;
  const token=await register('BreakOwner01'),other=await register('BreakOther01');
  async function call(path:string,body?:unknown,status=200,key=randomUUID(),as=token){
   const r=await fetch(base+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+as,'Content-Type':'application/json','Idempotency-Key':key},body:body?JSON.stringify(body):undefined});
   const response=await r.json();expect(r.status,path+' '+response.code).toBe(status);return response.data;
  }
  const topic=await call('/conversations',{title:'课间'});
  async function ask(text:string){
   const task=await call('/conversations/'+topic.id+'/messages',{text,mode:'queue'},202);
   for(let i=0;i<150;i++){
    const result=await call('/generations/'+task.id);
    if(['completed','failed'].includes(result.state))return result;
    await new Promise(r=>setTimeout(r,30));
   }
   throw Error('generation timeout');
  }
  const invalid=await ask('无效候选');
  expect(invalid.result.blocks.map((b:any)=>b.type)).toEqual(['text','text','text']);
  expect(await infra.db.activity_recommendations.count({where:{message_id:invalid.result.id}})).toBe(0);
  const failed=await ask('中断');
  expect(failed.state).toBe('failed');
  expect(await infra.db.activity_recommendations.count({where:{message_id:failed.result.id}})).toBe(0);
  const done=await ask('还有五分钟，想拍照');
  expect(done.state).toBe('completed');
  const card=done.result.blocks.find((b:any)=>b.type==='activity_card');
  expect(card).toMatchObject({recommendation_id:expect.any(String),data:{title:candidate.title,duration_minutes:5}});
  const id=card.recommendation_id;
  expect(card.data.instructions).toBe('观察身边物品的光影，可自行拍照记录。');
  if(bridge)expect(await infra.db.ai_tool_grants.findFirst({where:{task_id:done.id}}))
   .toMatchObject({tools:['get_activity_templates'],metrics:[],memory_ids:[],allow_details:false});
  expect(await infra.db.activity_recommendations.findMany({where:{message_id:done.result.id}})).toMatchObject([{id,template_id:'ref_photography_v1',status:'recommended'}]);
  const events=await infra.db.generation_events.findMany({where:{task_id:done.id},orderBy:{seq:'asc'}});
  if(bridge)expect(events).toContainEqual(expect.objectContaining({kind:'tool_end',payload:expect.objectContaining({tool_name:'get_activity_templates',ok:true})}));
  expect(events.slice(-2)).toMatchObject([{kind:'block',payload:card},{kind:'done'}]);
  const accept='/recommendations/'+id+'/accept',plan={planned_minutes:5},key=randomUUID();
  await call(accept,plan,404,randomUUID(),other);
  let a=await call(accept,plan,200,key);
  expect(await call(accept,plan,200,key)).toEqual(a);
  expect(a).toMatchObject({recommendation_id:id,status:'accepted',planned_minutes:5});
  const path='/actions/'+a.id+'/';
  a=await call(path+'start',{version:a.version});
  now+=120000;
  a=await call(path+'pause',{version:a.version});
  expect(a.elapsed_seconds).toBe(120);
  now+=60000;
  a=await call(path+'resume',{version:a.version});
  now+=180000;
  expect(await call(path+'progress')).toMatchObject({elapsed_seconds:300,status:'running'});
  await call(path+'complete',{version:a.version},400);
  const complete={version:a.version,confirmed:true},ck=randomUUID();
  a=await call(path+'complete',complete,200,ck);
  expect(a).toMatchObject({status:'completed',elapsed_seconds:300});
  expect(await call(path+'complete',complete,200,ck)).toEqual(a);
  const entry={rating:4,allow_personalization:false},fk=randomUUID();
  const saved=await call(path+'feedback',entry,200,fk);
  expect(saved).toMatchObject({recommendation_id:id,outcome:'completed',entry});
  expect(await call(path+'feedback',entry,200,fk)).toEqual(saved);
  expect(await call('/growth/overview')).toMatchObject({completed:1,duration_seconds:300});
  expect(await infra.db.user_feedback.count({where:{recommendation_id:id}})).toBe(1);
 }finally{await bridge?.close();await app.close();await infra.close();}
});
