import {clearToolPreviews} from '../../src/tools/invalidate';
import {eventData} from '../../src/calendar/events';
import {eventAt} from '../../src/calendar/engine';
import 'reflect-metadata';
import {beforeAll,afterAll,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {SignJWT} from 'jose';
import {Infrastructure} from '../../src/infra';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {ChatService} from '../../src/chat/service';
import {CalendarService} from '../../src/calendar/service';
import {HealthService} from '../../src/health/service';
import {ProfileService} from '../../src/profiles/service';
import {ActivityService} from '../../src/activity/service';
import {MemoryService} from '../../src/memory/service';
import {FeedbackService} from '../../src/feedback/service';
import {ToolsService} from '../../src/tools/service';
import {ToolCards} from '../../src/tools/cards';
import {ToolQueries} from '../../src/tools/queries';
import {readToolsConfig} from '../../src/tools/config';
import {previewNames} from '../../src/tools/previews';
const run=process.env.ANBAN_ISOLATED_TEST;if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let infra:Infrastructure,auth:AuthService,chat:ChatService,cal:CalendarService,tools:ToolsService,token:string,user:string,topic:string,activity:ActivityService,memory:MemoryService;
const c=readToolsConfig({AI_TOOLS_ENABLED:'true',AI_TOOLS_SERVICE_SECRET:'i-'+randomUUID(),AI_TASK_SECRET:'t-'+randomUUID()})!;
const sign=(secret:string,iss:string,aud:string,sub:string,claims:any={})=>new SignJWT(claims).setProtectedHeader({alg:'HS256'}).setIssuer(iss).setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime('100s').sign(new TextEncoder().encode(secret));let service:string;
beforeAll(async()=>{infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);memory=new MemoryService(infra.db,auth);const feedback=new FeedbackService(infra.db,auth,memory);cal=new CalendarService(infra.db,auth,infra.redis);activity=new ActivityService(infra.db,auth,cal);chat=new ChatService(infra.db,auth,infra.redis,undefined,()=>new Date(),undefined,memory,feedback);await chat.runner.queue.pause();tools=new ToolsService(c,chat,new ToolQueries(new ProfileService(infra.db,auth),new HealthService(infra.db,auth),cal,activity,memory,feedback));chat.toolScopeGuard=(tx,u,t)=>tools.verifyTaskScope(tx,u,t);chat.toolCards=new ToolCards(tools);token=(await auth.register({username:'Preview_'+run!.slice(0,9),password:'isolated-tools-password',device_id:'test',device_name:'test'})).access_token;user=(await auth.authorize(token)).id;topic=(await chat.create(token,{title:'previews'},randomUUID()) as any).id;service='Bearer '+await sign(c.serviceSecret,c.issuer,c.audience,c.caller);});
afterAll(async()=>{await chat?.runner.queue.resume().catch(()=>{});await chat?.onModuleDestroy();await cal?.onModuleDestroy();await infra?.close();});
const start='2027-01-05T02:00:00Z',end='2027-01-05T03:00:00Z';
async function fixture(name:string,args:any){const task=await chat.post(token,topic,{text:'preview',mode:'queue'},randomUUID()) as any;await infra.db.ai_generation_tasks.update({where:{id:task.id},data:{state:'running',attempt:1,lease_until:new Date(Date.now()+120000)}});const grant=await tools.registerTaskGrant(task.id,1,{tools:[name],allow_details:true,start_date:'2027-01-01',end_date:'2027-01-31'});const jwt=await sign(c.taskSecret,c.taskIssuer,c.taskAudience,user,{task_id:task.id,grant_version:1,...tools.scopeOf(grant)});const invoke=()=>tools.invoke(service,jwt,{tool_name:name,call_id:'one',arguments:args});return {task,grant,jwt,invoke};}
async function bind(f:any,p:any,block='one'){return chat.access.user(user,async tx=>{const task=await chat.rawTask(tx,user,f.task.id);return chat.toolCards!.bind(tx,user,task,{type:'block',block_id:block,block_type:p.operation==='preview_memory_update'?'memory_card':['preview_care_settings','preview_profile_update'].includes(p.operation)?'profile_card':'schedule_card',data:{preview_id:p.preview_id,operation:p.operation,fields:{forged:'ignored'},action_id:'forged'}});});}
async function complete(f:any){await chat.access.user(user,async tx=>chat.finish(tx,user,f.task.id,'completed',undefined,[{block_id:'text',type:'text',data:{text:'preview'}}]));}
async function businessSnapshot() {
 return {
  events:await infra.db.personal_events.findMany({where:{user_id:user},include:{exceptions:true},orderBy:{id:'asc'}}),
  memories:await infra.db.user_memories.findMany({where:{user_id:user},orderBy:{id:'asc'}}),
  activities:await infra.db.user_activities.findMany({where:{user_id:user},orderBy:{id:'asc'}}),
  profile:await infra.db.user_profiles.findUnique({where:{user_id:user}}),
  care:await infra.db.user_settings.findUnique({where:{user_id:user}}),
  versions:await infra.db.users.findUniqueOrThrow({where:{id:user},select:{memory_version:true,profile_version:true}}),
  scheduleLogs:await infra.db.schedule_change_logs.findMany({where:{user_id:user},orderBy:{id:'asc'}}),
  memoryLogs:await infra.db.memory_change_logs.findMany({where:{memory:{user_id:user}},orderBy:{id:'asc'}}),
  activityLogs:await infra.db.activity_status_logs.findMany({where:{activity:{user_id:user}},orderBy:{id:'asc'}}),
 };
}
for(const name of previewNames)it(name+' confirms the real target exactly once and preserves unselected state',async()=>{
 let args:any,id:string|undefined;
 if(name==='preview_create_event')args={event:{title:name,start,end,timezone:'Asia/Shanghai',mute_care:false},allow_conflict:true};
 if(name==='preview_update_event'||name==='preview_delete_event'){
  const e=await cal.createEvent(token,{event:{title:name,start:'2026-10-01T02:00:00Z',end:'2026-10-01T03:00:00Z',timezone:'Asia/Shanghai',mute_care:false,repeat:{frequency:'daily',until:'2027-01-06'}},allow_conflict:true},randomUUID()) as any;
  id=e.id;args={event_id:id,change:{scope:'single',occurrence_date:'2027-01-05',version:1,...(name==='preview_update_event'?{event:{title:'updated',start,end,timezone:'Asia/Shanghai',mute_care:false},allow_conflict:true}:{})}};
 }
 if(name==='preview_profile_update')args={profile:{nickname:'Preview Name',bio:'selected only'}};
 if(name==='preview_memory_update')args={proposal:{category:'preference',content:'person confirmed tool memory'}};
 if(name==='preview_care_settings')args={daily_limit:2,min_gap_min:60};
 if(name==='preview_activity_schedule'){const recs=await activity.recommend(token,{},randomUUID()) as any[];args={recommendation_id:recs[0].id,start,end,timezone:'Asia/Shanghai',allow_conflict:true};}
 const before=await businessSnapshot(),f=await fixture(name,args),p=(await f.invoke()).result as any;
 expect((await f.invoke()).result).toEqual(p);
 expect(await infra.db.ai_tool_previews.count({where:{grant_id:f.grant.id}})).toBe(1);
 expect(await businessSnapshot()).toEqual(before);
 const bound=await bind(f,p);
 expect(bound.block.action_id).not.toBe('forged');
 expect(bound.block.data.fields).toMatchObject(p.changes);
 expect(Object.keys(bound.block.data).sort()).toEqual(['fields','operation','preview_id']);
 expect((await bind(f,p)).block.action_id).toBe(bound.block.action_id);
 await expect(bind(f,p,'another')).rejects.toMatchObject({status:409});
 await complete(f);
 const action=bound.block.action_id,key=randomUUID(),input={version:1,...(name==='preview_profile_update'?{selected_fields:['profile.nickname']}:name==='preview_care_settings'?{selected_fields:['daily_limit']}:{})};
 await expect(chat.action(token,action,input,key,true)).resolves.toEqual({changed:true});
 const after=await businessSnapshot();
 const calendarWrite=['preview_create_event','preview_update_event','preview_delete_event','preview_activity_schedule'].includes(name);
 expect(after.scheduleLogs.length).toBe(before.scheduleLogs.length+(calendarWrite?1:0));
 expect(after.events.length).toBe(before.events.length+(['preview_create_event','preview_activity_schedule'].includes(name)?1:0));
 expect(after.memories.length).toBe(before.memories.length+(name==='preview_memory_update'?1:0));
 if(name==='preview_create_event'){
  const row=after.events.find(e=>!before.events.some(old=>old.id===e.id))!;
  expect(row).toMatchObject({title:name,starts_at:new Date(start),ends_at:new Date(end),version:1});
  expect(after.scheduleLogs.filter(log=>log.resource_id===row.id)).toHaveLength(1);
 }
 if(name==='preview_update_event'||name==='preview_delete_event'){
  const row=after.events.find(e=>e.id===id)!;
  expect(row).toMatchObject({title:name,version:2,starts_at:new Date('2026-10-01T02:00:00Z')});
  expect(row.exceptions).toHaveLength(1);
  const data=eventData(row),target=eventAt(data,'2027-01-05');
  expect(eventAt(data,'2026-12-01')?.title).toBe(name);
  expect(eventAt(data,'2027-01-06')?.title).toBe(name);
  if(name==='preview_update_event'){
   expect(target?.title).toBe('updated');expect(target?.start).toEqual(new Date(start));expect(target?.end).toEqual(new Date(end));
   expect(row.exceptions[0].kind).toBe('modify');
  }else{expect(target).toBeUndefined();expect(row.exceptions[0].kind).toBe('cancel');}
 }
 if(name==='preview_memory_update'){
  const row=after.memories.find(m=>!before.memories.some(old=>old.id===m.id))!;
  expect(row).toMatchObject({content:args.proposal.content,category:'preference',source:'chat',status:'active',version:1});
  expect(after.memoryLogs.length).toBe(before.memoryLogs.length+1);
  expect(after.memoryLogs.find(log=>log.memory_id===row.id)).toMatchObject({operation:'create',version:1});
  expect(after.versions.memory_version).toBe(before.versions.memory_version+1);
 }
 if(name==='preview_profile_update'){
  expect(after.profile).toMatchObject({nickname:'Preview Name',bio:before.profile?.bio??null});
  expect(after.versions.profile_version).toBe(before.versions.profile_version+1);
 }
 if(name==='preview_care_settings'){
  expect(after.care).toMatchObject({daily_limit:2,min_gap_min:before.care?.min_gap_min??120,care_version:(before.care?.care_version??1)+1});
 }
 if(name==='preview_activity_schedule'){
  const row=after.activities.find(a=>a.recommendation_id===args.recommendation_id)!;
  expect(row).toMatchObject({user_id:user,status:'accepted',version:2,planned_min:60,started_at:null,ended_at:null});
  expect(row.planned_event_id).toBeTruthy();
  expect(after.events.find(e=>e.id===row.planned_event_id)).toMatchObject({user_id:user,starts_at:new Date(start),ends_at:new Date(end),version:1});
  expect(after.activityLogs.length).toBe(before.activityLogs.length+2);
  expect(after.activityLogs.filter(log=>log.activity_id===row.id).map(log=>log.to_status)).toEqual(['accepted','accepted']);
 }
 await expect(chat.action(token,action,input,key,true)).resolves.toEqual({changed:true});
 expect(await businessSnapshot()).toEqual(after);
 expect(await infra.db.ai_tool_previews.findUnique({where:{id:p.preview_id}})).toMatchObject({status:'executed',arguments:{},changes:{}});
 await tools.revokeTaskGrant(f.task.id,1);
 await expect(chat.action(token,action,input,key,true)).rejects.toMatchObject({status:403});
});
it('rejects partial quiet hours and hidden fields; rejection writes no business',async()=>{const f=await fixture('preview_care_settings',{quiet_start:'22:00',quiet_end:'07:00'}),p=(await f.invoke()).result as any,a=(await bind(f,p)).block.action_id;await complete(f);await expect(chat.action(token,a,{version:1,selected_fields:['quiet_start']},randomUUID(),true)).rejects.toMatchObject({status:422});await expect(chat.action(token,a,{version:1,selected_fields:['feedback_use']},randomUUID(),true)).rejects.toMatchObject({status:422});expect(await chat.action(token,a,{version:1},randomUUID(),false)).toEqual({changed:true});expect(await infra.db.ai_tool_previews.findUnique({where:{id:p.preview_id}})).toMatchObject({status:'rejected',arguments:{}});});
it('detects a new calendar conflict at confirm and rolls action/business back',async()=>{const input={event:{title:'fresh conflict',start:'2027-01-08T02:00:00Z',end:'2027-01-08T03:00:00Z',timezone:'Asia/Shanghai',mute_care:false},allow_conflict:false},f=await fixture('preview_create_event',input),p=(await f.invoke()).result as any;expect(p.conflicts).toEqual([]);const a=(await bind(f,p)).block.action_id;await complete(f);await cal.createEvent(token,{...input,allow_conflict:true},randomUUID());const before=await infra.db.personal_events.count({where:{user_id:user}});await expect(chat.action(token,a,{version:1},randomUUID(),true)).rejects.toMatchObject({status:409,code:14002});expect(await infra.db.personal_events.count({where:{user_id:user}})).toBe(before);expect(await infra.db.message_actions.findUnique({where:{id:a}})).toMatchObject({status:'pending',version:1});});
it('scope prevents old-memory and cross-date preview reads; target-version races fail',async()=>{const m=await memory.create(token,{category:'preference',content:'not granted'},randomUUID()) as any;const f=await fixture('preview_memory_update',{memory_id:m.id,version:1,proposal:{category:'preference',content:'changed'}});await expect(f.invoke()).rejects.toMatchObject({status:403});await infra.db.ai_generation_tasks.update({where:{id:f.task.id},data:{state:'cancelled'}});const pfix=await fixture('preview_profile_update',{profile:{nickname:'stale'}}),p=(await pfix.invoke()).result as any,a=(await bind(pfix,p)).block.action_id;await complete(pfix);await tools.queries.profiles.patchProfile(token,randomUUID(),{nickname:'race'});await expect(chat.action(token,a,{version:1},randomUUID(),true)).rejects.toMatchObject({status:409});});
it('uses full-length block IDs safely, rejects source deletion even on successful receipt replay',async()=>{const f=await fixture('preview_memory_update',{proposal:{category:'preference',content:'replay guarded'}}),u=await infra.db.users.findUniqueOrThrow({where:{id:user}});await infra.db.ai_generation_tasks.update({where:{id:f.task.id},data:{memory_version:u.memory_version}});const p=(await f.invoke()).result as any,a=(await bind(f,p,'b'.repeat(80))).block.action_id;expect((await infra.db.message_actions.findUniqueOrThrow({where:{id:a}})).action_key).toHaveLength(64);await complete(f);const key=randomUUID();await chat.action(token,a,{version:1},key,true);expect(await chat.action(token,a,{version:1},key,true)).toEqual({changed:true});const input=await infra.db.messages.findUniqueOrThrow({where:{id:f.task.message_id}});await chat.deleteMessage(token,input.id,input.version,randomUUID());const before=await infra.db.user_memories.count({where:{user_id:user}});await expect(chat.action(token,a,{version:1},key,true)).rejects.toBeDefined();expect(await infra.db.user_memories.count({where:{user_id:user}})).toBe(before);});
it('concurrent same-key confirmation commits once and injected action failure rolls the business back',async()=>{let f=await fixture('preview_memory_update',{proposal:{category:'preference',content:'parallel'}}),p=(await f.invoke()).result as any,a=(await bind(f,p)).block.action_id;await complete(f);const key=randomUUID(),before=await infra.db.user_memories.count({where:{user_id:user}});await Promise.all([chat.action(token,a,{version:1},key,true),chat.action(token,a,{version:1},key,true)]);expect(await infra.db.user_memories.count({where:{user_id:user}})).toBe(before+1);
 f=await fixture('preview_memory_update',{proposal:{category:'preference',content:'must rollback'}});p=(await f.invoke()).result as any;a=(await bind(f,p)).block.action_id;await complete(f);const trigger='fail_preview_'+run!.slice(0,8);const {execFileSync}=await import('node:child_process');const container=process.env.ANBAN_TEST_MYSQL_CONTAINER!;if(!container.startsWith('anban-test-mysql-')||!container.endsWith(run!))throw Error('nonisolated SQL');const sql=(input:string)=>execFileSync('docker',['exec','-i',container,'sh','-c','MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"'],{input:'DELIMITER $$\n'+input+'$$\n',stdio:['pipe','pipe','pipe']});sql(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON ai_tool_previews FOR EACH ROW BEGIN IF NEW.id = '${p.preview_id}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated rollback'; END IF; END`);try{await expect(chat.action(token,a,{version:1},randomUUID(),true)).rejects.toBeDefined();expect(await infra.db.user_memories.count({where:{user_id:user,content:'must rollback'}})).toBe(0);expect(await infra.db.message_actions.findUnique({where:{id:a}})).toMatchObject({status:'pending',version:1});}finally{sql(`DROP TRIGGER IF EXISTS ${trigger}`);}});
it('regeneration invalidates pending card metadata before any replacement answer and expiry clears payload',async()=>{const f=await fixture('preview_profile_update',{profile:{bio:'sensitive pending'}}),p=(await f.invoke()).result as any,a=(await bind(f,p)).block.action_id;await complete(f);await chat.regenerate(token,f.task.message_id,randomUUID());expect(await infra.db.ai_tool_previews.findUnique({where:{id:p.preview_id}})).toMatchObject({status:'invalid',arguments:{},changes:{}});await expect(chat.action(token,a,{version:1},randomUUID(),true)).rejects.toBeDefined();});
it('single recurring instance stays inside grant while unbounded whole/future scopes are denied',async()=>{const e=await cal.createEvent(token,{event:{title:'infinite',start:'2026-10-01T02:00:00Z',end:'2026-10-01T03:00:00Z',timezone:'Asia/Shanghai',mute_care:false,repeat:{frequency:'daily'}},allow_conflict:true},randomUUID()) as any;for(const scope of ['future','all']){const f=await fixture('preview_delete_event',{event_id:e.id,change:{scope,occurrence_date:'2027-01-10',version:1}});await expect(f.invoke()).rejects.toMatchObject({status:403});await infra.db.ai_generation_tasks.update({where:{id:f.task.id},data:{state:'cancelled'}});}const f=await fixture('preview_update_event',{event_id:e.id,change:{scope:'single',occurrence_date:'2027-01-10',version:1,event:{title:'one instance',start:'2027-01-10T02:00:00Z',end:'2027-01-10T03:00:00Z',timezone:'Asia/Shanghai',mute_care:false},allow_conflict:true}}),p=(await f.invoke()).result as any;expect(p.changes.event.before.repeat).toBeUndefined();expect(p.changes.allow_conflict.after).toBe(true);const a=(await bind(f,p)).block.action_id;await complete(f);await chat.action(token,a,{version:1},randomUUID(),true);expect(await infra.db.personal_event_exceptions.count({where:{event_id:e.id}})).toBe(1);});
import {NestFactory} from '@nestjs/core';
import request from 'supertest';
import {configure,createModule} from '../../src/app';
it('schedules an existing accepted activity with expired recommendation and rejects started/nonaccepted/planned targets',async()=>{
 const recs=await activity.recommend(token,{},randomUUID()) as any[];
 const accepted=await activity.accept(token,recs[0].id,{},randomUUID()) as any;
 const stored=await infra.db.user_activities.findUniqueOrThrow({where:{id:accepted.id}});
 const snapshot={...(stored.snapshot as object),title:'Authoritative accepted title'};
 await infra.db.user_activities.update({where:{id:accepted.id},data:{snapshot}});
 await infra.db.activity_recommendations.update({where:{id:recs[0].id},data:{expires_at:new Date(Date.now()-1000),title:'Changed recommendation title'}});
 const args={recommendation_id:recs[0].id,start:'2027-01-07T02:00:00Z',end:'2027-01-07T03:00:00Z',timezone:'Asia/Shanghai',allow_conflict:true};
 const f=await fixture('preview_activity_schedule',args),p=(await f.invoke()).result as any;
 expect(p.changes.event.after.title).toBe('Authoritative accepted title');
 const a=(await bind(f,p)).block.action_id;await complete(f);
 const key=randomUUID();await chat.action(token,a,{version:1},key,true);
 const row=await infra.db.user_activities.findUniqueOrThrow({where:{id:accepted.id}});
 expect(row).toMatchObject({status:'accepted',version:2,planned_min:60,started_at:null});
 expect(await infra.db.personal_events.findUnique({where:{id:row.planned_event_id!}})).toMatchObject({title:'Authoritative accepted title',starts_at:new Date(args.start),ends_at:new Date(args.end)});
 const after=await businessSnapshot();await chat.action(token,a,{version:1},key,true);expect(await businessSnapshot()).toEqual(after);
 const other=await activity.accept(token,recs[1].id,{},randomUUID()) as any;
 const otherEvent=await cal.createEvent(token,{event:{title:'Other planned event',start:'2027-01-09T02:00:00Z',end:'2027-01-09T03:00:00Z',timezone:'Asia/Shanghai',mute_care:false},allow_conflict:true},randomUUID()) as any;
 for(const patch of [{started_at:new Date()},{status:'completed'},{planned_event_id:otherEvent.id}]){
  await infra.db.user_activities.update({where:{id:other.id},data:{status:'accepted',started_at:null,planned_event_id:null,...patch}});
  await expect(chat.access.user(user,tx=>tools.previews.prepare(tx,user,'preview_activity_schedule',{...args,recommendation_id:recs[1].id},tools.scopeOf(f.grant)))).rejects.toMatchObject({status:409});
 }
});
it('real grant revocation clears all same-answer card copies without restoring an earlier invalid card',async()=>{
 const before=await businessSnapshot();
 const f=await fixture('preview_profile_update',{profile:{bio:'private-card-A'}});
 const previews=[(await f.invoke()).result as any];
 for(const suffix of ['B','keep'])previews.push((await tools.invoke(service,f.jwt,{tool_name:'preview_profile_update',call_id:suffix,arguments:{profile:{bio:'private-card-'+suffix}}})).result as any);
 const cards=[];for(let i=0;i<previews.length;i++)cards.push((await bind(f,previews[i],'bulk-'+i)).block);
 const text={block_id:'unrelated-text',type:'text' as const,data:{text:'Keep unrelated answer text'}};
 await chat.access.user(user,async tx=>{await chat.finish(tx,user,f.task.id,'completed',undefined,[text,...cards]);});
 const message=await infra.db.messages.findUniqueOrThrow({where:{generation_task_id:f.task.id}});
 expect(JSON.stringify(message.blocks)).toContain('private-card-A');
 // Partial invalidation keeps the two remaining valid cards in the same answer.
 await chat.access.user(user,tx=>clearToolPreviews(tx,user,[previews[0].preview_id]));
 const partial=await infra.db.messages.findUniqueOrThrow({where:{id:message.id}});
 expect((partial.blocks as any[]).map(b=>b.block_id)).toEqual([text.block_id,cards[1].block_id,cards[2].block_id]);
 expect(JSON.stringify(partial.blocks)).not.toContain('private-card-A');
 for(let i=1;i<3;i++)expect(await infra.db.message_actions.findUnique({where:{id:cards[i].action_id}})).toMatchObject({status:'pending',version:1});
 // Persist real stream/card copies and an old idempotency body for the bulk path.
 await chat.access.user(user,async tx=>{for(const card of cards.slice(1))await chat.emit(tx,f.task.id,'block',card);});
 const receiptId=randomUUID();await infra.db.idempotency_records.create({data:{id:receiptId,user_id:user,operation:'chat.action.confirm',idem_key:randomUUID(),request_digest:'a'.repeat(64),result:{old_copy:'private-card-B'},resource_kind:'conversation',resource_id:topic,expires_at:new Date(Date.now()+600000)}});
 expect(await infra.db.generation_events.count({where:{task_id:f.task.id}})).toBeGreaterThan(0);
 await tools.revokeTaskGrant(f.task.id,1);
 const finalMessage=await infra.db.messages.findUniqueOrThrow({where:{id:message.id}});
 expect(finalMessage.blocks).toEqual([text]);
 expect(JSON.stringify(finalMessage.blocks)).not.toContain('private-card-');
 for(let i=0;i<3;i++){
  expect(await infra.db.ai_tool_previews.findUnique({where:{id:previews[i].preview_id}})).toMatchObject({status:'invalid',arguments:{},changes:{},conflicts:[],target_snapshot:{}});
  expect(await infra.db.message_actions.findUnique({where:{id:cards[i].action_id}})).toMatchObject({status:'invalid',payload:{},version:2});
  await expect(chat.action(token,cards[i].action_id,{version:1},randomUUID(),true)).rejects.toMatchObject({status:403});
 }
 expect(await infra.db.generation_events.count({where:{task_id:f.task.id}})).toBe(0);
 expect((await infra.db.idempotency_records.findUniqueOrThrow({where:{id:receiptId}})).result).toEqual({deleted:true});
 expect(await businessSnapshot()).toEqual(before);
 expect(await tools.revokeTaskGrant(f.task.id,1)).toEqual({count:0});
 expect((await infra.db.messages.findUniqueOrThrow({where:{id:message.id}})).blocks).toEqual([text]);
 for(const card of cards)expect(await infra.db.message_actions.findUnique({where:{id:card.action_id}})).toMatchObject({status:'invalid',version:2});
});
it('real internal discovery/definition/invoke and App confirm share the existing HTTP routes',async()=>{const f=await fixture('preview_profile_update',{profile:{bio:'http confirmed'}}),app=await NestFactory.create(createModule(auth,tools.queries.profiles,undefined,undefined,undefined,chat,undefined,undefined,undefined,undefined,undefined,tools),{logger:false});configure(app);await app.init();try{const server=app.getHttpServer();for(const path of ['/internal/v1/tools','/internal/v1/tools/preview_profile_update']){const r=await request(server).get(path).set('Authorization',service).set('X-Task-Grant',f.jwt);expect(r.status).toBe(200);}const r=await request(server).post('/internal/v1/tools/invoke').set('Authorization',service).set('X-Task-Grant',f.jwt).send({tool_name:'preview_profile_update',call_id:'one',arguments:{profile:{bio:'http confirmed'}}});expect(r.status).toBe(200);const p=(await f.invoke()).result as any,a=(await bind(f,p)).block.action_id;await complete(f);const response=await request(server).post('/api/v1/message-actions/'+a+'/confirm').set('Authorization','Bearer '+token).set('Idempotency-Key',randomUUID()).send({version:1});expect(response.status).toBe(200);expect(await infra.db.user_profiles.findUnique({where:{user_id:user}})).toMatchObject({bio:'http confirmed'});}finally{await chat.runner.queue.resume();await app.close();}});
