import {expect,it} from 'vitest';
import {jwtVerify} from 'jose';
import {readAiConfig} from '../src/ai/config';
import {AiActivityProvider} from '../src/ai/activity';
import {localSettings} from '../src/ai/local';

const config=readAiConfig({AI_SERVICE_ENABLED:'true',AI_SERVICE_URL:'http://127.0.0.1:8100',
 AI_ALLOW_LOOPBACK_HTTP:'true',AI_TASK_SECRET:'t'.repeat(40),AI_SERVICE_SECRET:'s'.repeat(40)})!;
const row={id:'photo1',title:'光影',category_id:'photography',instructions:'找光影',duration_min:5,constraints:{}};
const db:any={user_settings:{findUnique:async()=>({timezone:'Asia/Tokyo'})},user_interests:{findMany:async()=>[]},activity_templates:{findMany:async()=>[row,{...row,duration_min:9}]}};
const context={userId:'user1',feedback:[{text:'private'}]};
const item={title:'光影',category_id:'photography',instructions:'找光影',duration_minutes:5,rationale:'五分钟',direction:'familiar'};
const reply=(data:unknown)=>Response.json({code:0,request_id:'r',message:'success',data});

it('refuses to share the App signing key with either API11 credential',()=>{
 const env={AI_SERVICE_ENABLED:'true',AI_SERVICE_URL:'https://ai.test',
  AI_SERVICE_SECRET:config.serviceSecret,AI_TASK_SECRET:config.taskSecret};
 for(const JWT_SECRET of [config.serviceSecret,config.taskSecret])
  expect(()=>readAiConfig({...env,JWT_SECRET})).toThrow();
});

it('sends a task grant without tools and maps verified API11 templates to catalog IDs',async()=>{
 const provider=new AiActivityProvider(config,db,async(url,init)=>{
  expect(url).toBe(config.url+'/internal/v1/activities/recommend');
  const body=JSON.parse(String(init?.body)),headers=new Headers(init?.headers);
  expect(body.templates).toHaveLength(1);
  expect(body.context.timezone).toBe('Asia/Tokyo');
  expect(JSON.stringify(body)).not.toMatch(/user1|private/);
  const verify=(s:string,k:string)=>jwtVerify(s,new TextEncoder().encode(k));
  expect((await verify(headers.get('X-Task-Grant')!,config.taskSecret)).payload)
   .toMatchObject({task_id:body.context.task_id,sub:'user1',tools:[]});
  expect((await verify(headers.get('authorization')!.slice(7),config.serviceSecret)).payload.sub).toBe(config.caller);
  return reply([item]);
 });
 expect(await provider.recommend({available_minutes:5,description:'拍照'},context))
  .toEqual([{template_id:'photo1',direction:'discovery',rationale:'五分钟'}]);
});

it('rejects mismatches, duplicate templates, invented IDs and upstream failures',async()=>{
 for(const data of [[{...item,title:'other'}],[item,item],[{...item,id:'fake'}],null]){
  const provider=new AiActivityProvider(config,db,async()=>data?reply(data):new Response('',{status:401}));
  await expect(provider.recommend({description:'拍照'},context)).rejects.toMatchObject({status:503,code:20001});
 }
});

it('local AI only runs on separate loopback ports and never inherits app credentials',()=>{
 const env=localSettings(config,3000);
 expect(env.AI_SERVICE_SECRET).toBe(config.serviceSecret);
 expect(env).not.toHaveProperty('DATABASE_URL');
 expect(env).not.toHaveProperty('JWT_SECRET');
 expect(()=>localSettings({...config,url:'https://example.com'},3000)).toThrow();
 expect(()=>localSettings(config,8100)).toThrow();
});

import {AiJobs} from '../src/ai/jobs';
it('uses tool-free jobs and never passes session identity, storage or object keys to AI',async()=>{
 const seen:string[]=[];
 const jobs=new AiJobs(config,async(url,init)=>{
  const body=JSON.parse(String(init?.body));
  expect(body.context.tools).toEqual([]);
  expect(JSON.stringify(body)).not.toMatch(/secret-path|session-private|user-private/);
  const token=new Headers(init?.headers).get('X-Task-Grant')!;
  const {payload}=await jwtVerify(token,new TextEncoder().encode(config.taskSecret));
  expect(payload).toMatchObject({task_id:body.context.task_id,tools:[],sub:'user-private'});
  seen.push(String(url));
  return reply(body.feedback?{class:'temporary'}:{courses:[],issues:[]});
 });
 const actor={id:'user-private',sessionId:'session-private',version:1};
 const feedback={id:'f',entry:{rating:3,allow_personalization:true},version:1,outcome:'completed',recommendation_id:'r'};
 await jobs.analyze(feedback,actor.id);
 const ctx={user:actor.id,timezone:'Asia/Shanghai',scene:{scene:'free_time',muted:false},source:'secret-path'};
 await jobs.evaluate(ctx,'action_due');
 await jobs.generate(ctx,'action_follow_up');
 const r=jobs.timetable(async()=>({url:'https://files.test/a',expires_at:new Date(Date.now()+60000).toISOString()}));
 await r.recognize({actor,user_id:actor.id,semester_version:1,semester_id:'s',semester:{timezone:'Asia/Shanghai'},courses:[],files:[{id:'f',object_key:'secret-path'}]} as any,new AbortController().signal);
 expect(seen).toEqual(['feedback/analyze','care/evaluate','care/generate','timetable/recognize'].map(p=>config.url+'/internal/v1/'+p));
});

it('passes only confirmed labels to AI and lets explicit interests override them',async()=>{
 const sent:any[]=[];
 const provider=new AiActivityProvider(config,db,async(_url,init)=>{
  sent.push(JSON.parse(String(init?.body)));
  return reply([]);
 });
 await provider.recommend({description:'休息一下'},{...context,topics:['阅读']});
 await provider.recommend({description:'休息一下',interests:['音乐']},{...context,topics:['阅读']});
 expect(sent[0].context.preferences).toEqual(['阅读']);
 expect(JSON.stringify(sent[0])).not.toContain('private');
 expect(sent[1].context.preferences).toBeUndefined();
 expect(sent[1].filters.interests).toEqual(['音乐']);
});
