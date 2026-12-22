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
import {ToolQueries} from '../../src/tools/queries';
import {readToolsConfig} from '../../src/tools/config';
import {registry} from '../../src/tools/registry';
import {TaskScope} from '../../src/tools/auth';
const run=process.env.ANBAN_ISOLATED_TEST;if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
let infra:Infrastructure,auth:AuthService,chat:ChatService,cal:CalendarService,tools:ToolsService,token:string,user:string,topic:string;
const c=readToolsConfig({AI_TOOLS_ENABLED:'true',AI_TOOLS_SERVICE_SECRET:'inbound-'+randomUUID(),AI_TASK_SECRET:'task-'+randomUUID()})!;
const sign=(secret:string,iss:string,aud:string,sub:string,claims:any={})=>new SignJWT(claims).setProtectedHeader({alg:'HS256'}).setIssuer(iss).setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime('100s').sign(new TextEncoder().encode(secret));
let service:string;
const empty={tools:[],metrics:[],memory_ids:[],allow_details:false};
async function fixture(scope:Partial<TaskScope>={}){
 const task=await chat.post(token,topic,{text:'tools',mode:'queue'},randomUUID()) as any;
 await infra.db.ai_generation_tasks.update({where:{id:task.id},data:{state:'running',attempt:1,lease_until:new Date(Date.now()+120000)}});
 const grant=await tools.registerTaskGrant(task.id,1,{...empty,...scope});
 const jwt=await sign(c.taskSecret,c.taskIssuer,c.taskAudience,user,{task_id:task.id,grant_version:1,...tools.scopeOf(grant)});
 return {task,grant,jwt};
}
beforeAll(async()=>{infra=new Infrastructure(process.env.REDIS_URL!);await infra.ready();auth=new AuthService(new MysqlStore(infra.db),process.env.JWT_SECRET!);const memory=new MemoryService(infra.db,auth),feedback=new FeedbackService(infra.db,auth,memory);cal=new CalendarService(infra.db,auth,infra.redis);chat=new ChatService(infra.db,auth,infra.redis,undefined,()=>new Date(),undefined,memory,feedback);await chat.runner.queue.pause();tools=new ToolsService(c,chat,new ToolQueries(new ProfileService(infra.db,auth),new HealthService(infra.db,auth),cal,new ActivityService(infra.db,auth,cal),memory,feedback));chat.toolScopeGuard=(tx,u,t)=>tools.verifyTaskScope(tx,u,t);
 token=(await auth.register({username:'Tools_'+run!.slice(0,10),password:'isolated-tools-password',device_id:'test',device_name:'test'})).access_token;user=(await auth.authorize(token)).id;topic=(await chat.create(token,{title:'tools'},randomUUID()) as any).id;service='Bearer '+await sign(c.serviceSecret,c.issuer,c.audience,c.caller);
});
afterAll(async()=>{await chat?.runner.queue.resume();await chat?.onModuleDestroy();await cal?.onModuleDestroy();await infra?.close();});
it('defaults empty, restricts discovery and preserves immutable per-attempt grants',async()=>{const f=await fixture();expect((await tools.list(service,f.jwt)).tools).toEqual([]);await expect(tools.registerTaskGrant(f.task.id,1,{...empty,tools:['get_user_profile']})).rejects.toMatchObject({status:409});expect((await tools.registerTaskGrant(f.task.id,1,empty)).id).toBe(f.grant.id);});
it('validates both credentials, owner, attempt, lease and exact scope before replay',async()=>{const f=await fixture({tools:['get_user_profile']});expect((await tools.list(service,f.jwt)).tools.map(t=>t.name)).toEqual(['get_user_profile']);for(const value of [undefined,'Bearer '+f.jwt])await expect(tools.list(value,f.jwt)).rejects.toMatchObject({status:403});const forged=await sign(c.taskSecret,c.taskIssuer,c.taskAudience,user,{task_id:f.task.id,grant_version:2,...tools.scopeOf(f.grant)});await expect(tools.list(service,forged)).rejects.toMatchObject({status:403});await tools.revokeTaskGrant(f.task.id,1);await expect(tools.list(service,f.jwt)).rejects.toMatchObject({status:403});});
it('requeries same call and rolls back invalid calls; conflicts on changed arguments',async()=>{const f=await fixture({tools:['get_user_profile','get_user_preferences']});const invoke=(name:string,args:any={})=>tools.invoke(service,f.jwt,{tool_name:name,call_id:'once',arguments:args});expect((await invoke('get_user_profile')).result).toEqual({});await infra.db.user_profiles.create({data:{user_id:user,nickname:'Changed'}});expect((await invoke('get_user_profile')).result).toMatchObject({nickname:'Changed'});await expect(invoke('get_user_preferences')).rejects.toMatchObject({status:409});await expect(tools.invoke(service,f.jwt,{tool_name:'get_user_profile',call_id:'bad',arguments:{user_id:'other'}})).rejects.toMatchObject({status:422});expect(await infra.db.ai_tool_calls.count({where:{grant_id:f.grant.id}})).toBe(1);});
it('rejects detail escalation, metrics and dates outside the immutable range',async()=>{const f=await fixture({tools:['get_manual_records','get_free_time'],start_date:'2026-12-01',end_date:'2026-12-31'});await expect(tools.invoke(service,f.jwt,{tool_name:'get_manual_records',call_id:'d',arguments:{start_date:'2026-12-01',end_date:'2026-12-02'}})).rejects.toMatchObject({status:403});await expect(tools.invoke(service,f.jwt,{tool_name:'get_free_time',call_id:'o',arguments:{date:'2027-01-01'}})).rejects.toMatchObject({status:403});});
it('executes all 15 registered queries against real domain data and validates every result',async()=>{
 const aid=randomUUID();await infra.db.external_authorizations.create({data:{id:aid,user_id:user,provider:'huawei',status:'active',generation:1,scopes:['isolated-read']}});
 await infra.db.user_settings.upsert({where:{user_id:user},create:{user_id:user,feedback_use:true},update:{feedback_use:true}});
 const term=await cal.createSemester(token,{name:'Tool term',starts_on:'2026-12-01',weeks:4,timezone:'Asia/Shanghai',slots:[{slot:1,start:'09:00',end:'10:00'}]},randomUUID()) as any;
 const health=new HealthService(infra.db,auth),activity=new ActivityService(infra.db,auth,cal),memory=new MemoryService(infra.db,auth),feedback=new FeedbackService(infra.db,auth,memory);
 await health.manualCreate(token,{kind:'exercise',at:'2026-12-02T10:00:00+08:00',duration_minutes:10},randomUUID());
 await cal.createCourse(token,{semester_id:term.id,version:1,course:{name:'Scoped course',times:[{weekday:2,first_slot:1,last_slot:1,weeks:[1,2,3]}]}},randomUUID());
 await cal.createEvent(token,{event:{title:'Scoped event',start:'2026-12-02T11:00:00+08:00',end:'2026-12-02T12:00:00+08:00',timezone:'Asia/Shanghai',mute_care:false},allow_conflict:true},randomUUID());
 const mem=await memory.create(token,{category:'preference',content:'Scoped memory'},randomUUID()) as any;
 const recs=await activity.recommend(token,{},randomUUID()) as any[];await activity.accept(token,recs[0].id,{},randomUUID());await activity.skip(token,recs[1].id,randomUUID());
 const fb=await feedback.create(token,'recommendation',recs[1].id,{text:'Scoped feedback',allow_personalization:true},randomUUID()) as any;
 await infra.db.user_feedback.update({where:{id:fb.id},data:{created_at:new Date('2026-12-02T00:00:00Z')}});
 const src=await infra.db.health_data_sources.create({data:{id:randomUUID(),authorization_id:aid,source_key:'isolated'}});
 await infra.db.step_records.create({data:{id:randomUUID(),source_id:src.id,record_key:'one',measured_at:new Date('2026-12-02T01:00:00Z'),ends_at:new Date('2026-12-02T02:00:00Z'),generation:1,steps:50}});
 const f=await fixture({tools:[...registry.values()].filter(t=>t.implemented).map(t=>t.name),metrics:['steps','heart_rate','sleep_duration','activity_duration'],allow_details:true,memory_ids:[mem.id],start_date:'2026-11-02',end_date:'2026-12-31',authorization_id:aid,authorization_generation:1});
 const range={start_date:'2026-12-01',end_date:'2026-12-02'};
 const args:Record<string,unknown>={get_user_profile:{},get_user_preferences:{},get_health_overview:{date:'2026-12-02'},get_health_trends:{metric:'steps',...range,include_details:true},get_health_baselines:{metric:'steps',date:'2026-12-02'},get_manual_records:range,get_timetable:{semester_id:term.id,...range},get_personal_events:range,get_free_time:{date:'2026-12-02'},get_current_scene:{},get_user_memories:{},get_activity_templates:{page_size:1},get_activity_history:{},get_feedback_history:{},get_growth_overview:{}};
 for(const [name,arguments_] of Object.entries(args)){const result=await tools.invoke(service,f.jwt,{tool_name:name,call_id:name,arguments:arguments_});expect(registry.get(name as any)!.output.safeParse(result.result).success,name).toBe(true);}
 expect(await infra.db.ai_tool_calls.count({where:{grant_id:f.grant.id}})).toBe(15);
 const again=(name:string)=>tools.invoke(service,f.jwt,{tool_name:name,call_id:name,arguments:args[name]});
 expect(((await again('get_manual_records')).result as any).items).toHaveLength(1);
 expect(((await again('get_timetable')).result as any).courses).toHaveLength(1);
 expect((await again('get_personal_events')).result).toHaveLength(1);
 expect((await again('get_user_memories')).result).toHaveLength(1);
 await memory.delete(token,mem.id,1,randomUUID());expect((await again('get_user_memories')).result).toEqual([]);
 await feedback.update(token,fb.id,{version:1,entry:{text:'private now',allow_personalization:false}},randomUUID());expect(((await again('get_feedback_history')).result as any).items).toHaveLength(0);
 await infra.db.user_settings.update({where:{user_id:user},data:{feedback_use:false}});await expect(again('get_feedback_history')).rejects.toMatchObject({status:403});

 await infra.db.external_authorizations.update({where:{id:aid},data:{scopes:[]}});await expect(tools.list(service,f.jwt)).rejects.toMatchObject({status:403});
});
it('serializes concurrent call IDs and caps unique calls without caching query bodies',async()=>{
 const f=await fixture({tools:['get_user_profile']});const v={tool_name:'get_user_profile',call_id:'parallel',arguments:{}};
 await Promise.all([tools.invoke(service,f.jwt,v),tools.invoke(service,f.jwt,v)]);expect(await infra.db.ai_tool_calls.count({where:{grant_id:f.grant.id}})).toBe(1);
 await infra.db.ai_tool_calls.createMany({data:Array.from({length:99},(_,i)=>({id:randomUUID(),grant_id:f.grant.id,call_id:'fill'+i,tool_name:'get_user_profile',input_digest:'a'.repeat(64)}))});
 await expect(tools.invoke(service,f.jwt,{...v,call_id:'overflow'})).rejects.toMatchObject({status:429});expect((await tools.invoke(service,f.jwt,v)).call_id).toBe('parallel');
 expect(JSON.stringify(await infra.db.ai_tool_calls.findMany({where:{grant_id:f.grant.id}}))).not.toContain('Changed');
});
it('invalidates tool access on lease and session expiry before a repeated call',async()=>{
 const f=await fixture({tools:['get_user_profile']});const v={tool_name:'get_user_profile',call_id:'expire',arguments:{}};await tools.invoke(service,f.jwt,v);
 await infra.db.ai_generation_tasks.update({where:{id:f.task.id},data:{lease_until:new Date(Date.now()-1)}});await expect(tools.invoke(service,f.jwt,v)).rejects.toMatchObject({status:403});
 const next=await fixture({tools:['get_user_profile']});const task=await infra.db.ai_generation_tasks.findUniqueOrThrow({where:{id:next.task.id}});await infra.db.user_sessions.update({where:{id:task.requested_session_id},data:{revoked_at:new Date()}});await expect(tools.list(service,next.jwt)).rejects.toMatchObject({status:403});
});
it('completed source checks survive grant TTL but never explicit revocation',async()=>{
 // Separate owner/session so the expiry regression above cannot invalidate this fixture.
 token=(await auth.login({username:'Tools_'+run!.slice(0,10),password:'isolated-tools-password',device_id:'test',device_name:'test'})).access_token;
 const f=await fixture({tools:['get_user_profile']});await infra.db.ai_generation_tasks.update({where:{id:f.task.id},data:{state:'completed',lease_until:null}});await infra.db.ai_tool_grants.update({where:{id:f.grant.id},data:{expires_at:new Date(Date.now()-1)}});
 const check=()=>chat.access.user(user,async tx=>tools.verifyTaskScope(tx,user,await chat.rawTask(tx,user,f.task.id),'source'));
 expect((await check())?.id).toBe(f.grant.id);await expect(tools.list(service,f.jwt)).rejects.toMatchObject({status:403});await tools.revokeTaskGrant(f.task.id,1);await expect(check()).rejects.toMatchObject({status:403});
});
it('profile version detects A to B to A while public profile shape stays unchanged',async()=>{
 const profiles=new ProfileService(infra.db,auth);const initial=(await infra.db.users.findUniqueOrThrow({where:{id:user}})).profile_version;
 await profiles.patchProfile(token,randomUUID(),{nickname:'Version B'});const value=await profiles.patchProfile(token,randomUUID(),{nickname:'Changed'});expect(value).not.toHaveProperty('profile_version');expect((await infra.db.users.findUniqueOrThrow({where:{id:user}})).profile_version).toBe(initial+2);
 const snapshot=await chat.access.user(user,tx=>profiles.profileSnapshotInTransaction(tx,user));expect(snapshot.version).toBe(initial+2);
});
it('rejects foreign JWT subjects and foreign tasks before any discovery or call',async()=>{
 const f=await fixture({tools:['get_user_profile']});const otherToken=(await auth.register({username:'ToolsForeign_'+run!.slice(0,8),password:'isolated-foreign-password',device_id:'test',device_name:'test'})).access_token,other=(await auth.authorize(otherToken)).id;
 const claims={task_id:f.task.id,grant_version:1,...tools.scopeOf(f.grant)};const foreignSubject=await sign(c.taskSecret,c.taskIssuer,c.taskAudience,other,claims);await expect(tools.list(service,foreignSubject)).rejects.toMatchObject({status:403});
 const foreignTopic=(await chat.create(otherToken,{title:'foreign'},randomUUID()) as any).id,foreignTask=await chat.post(otherToken,foreignTopic,{text:'foreign',mode:'queue'},randomUUID()) as any;
 await infra.db.ai_generation_tasks.update({where:{id:foreignTask.id},data:{state:'running',attempt:1,lease_until:new Date(Date.now()+120000)}});
 const foreignTaskJWT=await sign(c.taskSecret,c.taskIssuer,c.taskAudience,user,{...claims,task_id:foreignTask.id});await expect(tools.invoke(service,foreignTaskJWT,{tool_name:'get_user_profile',call_id:'foreign',arguments:{}})).rejects.toMatchObject({status:403});
 await expect(tools.definition(service,f.jwt,'not_registered')).rejects.toMatchObject({status:422,code:20003});await expect(tools.definition(service,f.jwt,'get_user_preferences')).rejects.toMatchObject({status:403,code:20002});
});
it('rolls back call metadata when an actual SQL insert fails and permits a clean retry',async()=>{
 const {execFileSync}=await import('node:child_process');const f=await fixture({tools:['get_user_profile']});const name=process.env.ANBAN_TEST_MYSQL_CONTAINER!;if(!name.startsWith('anban-test-mysql-')||!name.endsWith(run!))throw Error('nonisolated SQL');
 const sql=(input:string)=>execFileSync('docker',['exec','-i',name,'sh','-c','MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"'],{input:'DELIMITER $$\n'+input+'$$\n',stdio:['pipe','pipe','pipe']});
 sql("CREATE TRIGGER tools_call_fail BEFORE INSERT ON ai_tool_calls FOR EACH ROW BEGIN IF NEW.grant_id = '"+f.grant.id+"' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'isolated failure'; END IF; END");
 const input={tool_name:'get_user_profile',call_id:'fault',arguments:{}};
 try{await expect(tools.invoke(service,f.jwt,input)).rejects.toThrow();expect(await infra.db.ai_tool_calls.count({where:{grant_id:f.grant.id}})).toBe(0);expect(await infra.db.ai_tool_previews.count({where:{grant_id:f.grant.id}})).toBe(0);}finally{sql('DROP TRIGGER tools_call_fail');}
 expect((await tools.invoke(service,f.jwt,input)).call_id).toBe('fault');expect(await infra.db.ai_tool_calls.count({where:{grant_id:f.grant.id}})).toBe(1);
});
it('returns honest per-query empty states for a separate owner with no health or personal history',async()=>{
 const saved={token,user,topic};try{
 token=(await auth.register({username:'ToolsEmpty_'+run!.slice(0,8),password:'isolated-empty-password',device_id:'test',device_name:'test'})).access_token;user=(await auth.authorize(token)).id;topic=(await chat.create(token,{title:'empty'},randomUUID()) as any).id;
 const aid=randomUUID();await infra.db.external_authorizations.create({data:{id:aid,user_id:user,provider:'huawei',status:'active',generation:1,scopes:['isolated-read']}});await infra.db.user_settings.upsert({where:{user_id:user},create:{user_id:user,feedback_use:true},update:{feedback_use:true}});
 const term=await cal.createSemester(token,{name:'Empty term',starts_on:'2026-12-01',weeks:4,timezone:'Asia/Shanghai',slots:[{slot:1,start:'09:00',end:'10:00'}]},randomUUID()) as any;
 const f=await fixture({tools:[...registry.values()].filter(t=>t.implemented).map(t=>t.name),metrics:['steps'],allow_details:true,start_date:'2026-11-02',end_date:'2026-12-02',authorization_id:aid,authorization_generation:1});
 const range={start_date:'2026-12-02',end_date:'2026-12-02'},inputs:Record<string,any>={get_user_profile:{},get_user_preferences:{},get_health_overview:{date:'2026-12-02'},get_health_trends:{...range,metric:'steps',include_details:true},get_health_baselines:{date:'2026-12-02',metric:'steps'},get_manual_records:range,get_timetable:{...range,semester_id:term.id},get_personal_events:range,get_free_time:{date:'2026-12-02'},get_current_scene:{},get_user_memories:{},get_activity_templates:{category_id:'no-category'},get_activity_history:{},get_feedback_history:{},get_growth_overview:{}};
 const results:Record<string,any>={};for(const [name,arguments_] of Object.entries(inputs))results[name]=(await tools.invoke(service,f.jwt,{tool_name:name,call_id:name,arguments:arguments_})).result;
 expect(results.get_user_profile).toEqual({});expect(results.get_user_preferences).toEqual({interests:[],goals:[]});expect(results.get_health_overview.values.every((v:any)=>v.status==='missing'&&v.value===undefined)).toBe(true);
 expect(results.get_health_baselines.every((b:any)=>b.valid_days===0&&b.mean===undefined)).toBe(true);expect(results.get_health_trends.details).toEqual({items:[],has_more:false});expect(results.get_health_trends.trend.points.every((p:any)=>p.status==='missing'&&p.value===undefined)).toBe(true);
 for(const name of ['get_manual_records','get_activity_history','get_feedback_history'])expect(results[name]).toEqual({items:[],has_more:false});expect(results.get_timetable.courses).toEqual([]);expect(results.get_timetable.exceptions).toEqual([]);expect(results.get_personal_events).toEqual([]);expect(results.get_user_memories).toEqual([]);expect(results.get_activity_templates.items).toEqual([]);expect(results.get_activity_templates.total).toBe(0);expect(results.get_current_scene.scene).toBe('unknown');expect(results.get_free_time).toHaveLength(1);expect(results.get_growth_overview).toEqual({completed:0,duration_seconds:0,active_days:0,categories:0,badges:0});
 }finally{({token,user,topic}=saved);}
});
it('denies seeded out-of-grant 30-day means for direct and embedded baselines and allows the full wider grant',async()=>{
 const aid=(await infra.db.external_authorizations.findUniqueOrThrow({where:{user_id_provider:{user_id:user,provider:'huawei'}}})).id;await infra.db.external_authorizations.update({where:{id:aid},data:{status:'active',scopes:['isolated-read']}});
 const source=await infra.db.health_data_sources.create({data:{id:randomUUID(),authorization_id:aid,source_key:'baseline-window'}}),begin=Date.parse('2026-11-02T00:00:00+08:00');
 await infra.db.step_records.createMany({data:Array.from({length:30},(_,i)=>({id:randomUUID(),source_id:source.id,record_key:'base'+i,measured_at:new Date(begin+i*86400000),ends_at:new Date(begin+(i+1)*86400000),generation:1,steps:100}))});
 const batch=await infra.db.health_sync_batches.create({data:{id:randomUUID(),authorization_id:aid,generation:1,trigger_type:'manual',phase:'recent'}});await infra.db.health_sync_tasks.create({data:{id:randomUUID(),batch_id:batch.id,metric:'steps',phase:'recent',state:'success',range_start:new Date(begin),range_end:new Date(begin+30*86400000),covered_from:new Date(begin),covered_to:new Date(begin+30*86400000)}});
 const base={tools:['get_health_baselines','get_health_trends'],metrics:['steps'] as TaskScope['metrics'],authorization_id:aid,authorization_generation:1,end_date:'2026-12-02'},narrow=await fixture({...base,start_date:'2026-12-02'}),wide=await fixture({...base,start_date:'2026-11-02'});
 try{for(const name of base.tools){const arguments_=name==='get_health_baselines'?{date:'2026-12-02',metric:'steps'}:{start_date:'2026-12-02',end_date:'2026-12-02',metric:'steps'};
 await expect(tools.invoke(service,narrow.jwt,{tool_name:name,call_id:name,arguments:arguments_})).rejects.toMatchObject({status:403,code:20002});
 const value=(await tools.invoke(service,wide.jwt,{tool_name:name,call_id:name,arguments:arguments_})).result as any,baselines=name==='get_health_baselines'?value:value.trend.baselines;expect(baselines.find((b:any)=>b.days===30)).toMatchObject({valid_days:30,mean:100});}
 expect(await infra.db.ai_tool_calls.count({where:{grant_id:narrow.grant.id}})).toBe(0);
 }finally{await chat.cancel(token,narrow.task.id,randomUUID());await chat.cancel(token,wide.task.id,randomUUID());}
});
it('authorizes original and entire moved intervals in semester timezone, including overnight and narrower queries',async()=>{
 const term=await cal.createSemester(token,{name:'Boundary NY',starts_on:'2026-11-30',weeks:4,timezone:'America/New_York',slots:[{slot:1,start:'09:00',end:'10:00'}]},randomUUID()) as any;
 const course=await cal.createCourse(token,{semester_id:term.id,version:1,course:{name:'Boundary course',times:[{weekday:2,first_slot:1,last_slot:1,weeks:[1,2,3]}]}},randomUUID()) as any;
 await cal.exception(token,{course_id:course.id,schedule_index:0,kind:'move',original_day:'2026-12-08',start:'2026-12-01T23:00:00-05:00',end:'2026-12-02T01:00:00-05:00',version:2},randomUUID());
 const narrow=await fixture({tools:['get_timetable'],allow_details:true,start_date:'2026-12-01',end_date:'2026-12-02'}),wide=await fixture({tools:['get_timetable'],allow_details:true,start_date:'2026-12-01',end_date:'2026-12-08'});
 const input={tool_name:'get_timetable',call_id:'move',arguments:{semester_id:term.id,start_date:'2026-12-01',end_date:'2026-12-01'}};
 try{await expect(tools.invoke(service,narrow.jwt,input)).rejects.toMatchObject({status:403});const result=(await tools.invoke(service,wide.jwt,input)).result as any;expect(result.exceptions).toHaveLength(1);expect(result.courses.map((x:any)=>x.id)).toContain(course.id);
 await cal.exception(token,{course_id:course.id,schedule_index:0,kind:'move',original_day:'2026-12-01',start:'2026-12-08T09:00:00-05:00',end:'2026-12-08T10:00:00-05:00',version:3},randomUUID());await expect(tools.invoke(service,narrow.jwt,input)).rejects.toMatchObject({status:403});
 }finally{await chat.cancel(token,narrow.task.id,randomUUID());await chat.cancel(token,wide.task.id,randomUUID());}
});
it('rejects overlapping event and raw health spans outside a grant and preserves full values inside a wider grant',async()=>{
 await cal.createEvent(token,{event:{title:'Boundary overnight',start:'2026-12-01T23:00:00+08:00',end:'2026-12-02T01:00:00+08:00',timezone:'Asia/Shanghai',mute_care:false},allow_conflict:true},randomUUID());
 const aid=(await infra.db.external_authorizations.findUniqueOrThrow({where:{user_id_provider:{user_id:user,provider:'huawei'}}})).id,src=await infra.db.health_data_sources.create({data:{id:randomUUID(),authorization_id:aid,source_key:'raw-boundary'}});
 const raw=await infra.db.step_records.create({data:{id:randomUUID(),source_id:src.id,record_key:'right',measured_at:new Date('2026-12-02T23:00:00+08:00'),ends_at:new Date('2026-12-03T00:00:00+08:00'),generation:1,steps:999}});
 const left=await infra.db.step_records.create({data:{id:randomUUID(),source_id:src.id,record_key:'left',measured_at:new Date('2026-11-01T23:00:00+08:00'),ends_at:new Date('2026-11-02T01:00:00+08:00'),generation:1,steps:777}});
 const base={tools:['get_personal_events','get_health_trends'],metrics:['steps'] as TaskScope['metrics'],allow_details:true,authorization_id:aid,authorization_generation:1},narrowEvent=await fixture({...base,start_date:'2026-12-02',end_date:'2026-12-02'}),narrowHealth=await fixture({...base,start_date:'2026-11-02',end_date:'2026-12-02'}),wide=await fixture({...base,start_date:'2026-11-01',end_date:'2026-12-02'});
 const eventInput={tool_name:'get_personal_events',call_id:'event',arguments:{start_date:'2026-12-02',end_date:'2026-12-02'}},healthInput={tool_name:'get_health_trends',call_id:'raw',arguments:{metric:'steps',start_date:'2026-11-02',end_date:'2026-12-02',include_details:true,limit:100}};
 try{await expect(tools.invoke(service,narrowEvent.jwt,eventInput)).rejects.toMatchObject({status:403});expect(((await tools.invoke(service,wide.jwt,eventInput)).result as any[]).some(e=>e.details.title==='Boundary overnight')).toBe(true);
 await expect(tools.invoke(service,narrowHealth.jwt,healthInput)).rejects.toMatchObject({status:403});const details=((await tools.invoke(service,wide.jwt,healthInput)).result as any).details.items;expect(details.find((r:any)=>r.id===raw.id).value.value).toBe(999);expect(details.find((r:any)=>r.id===left.id).value.value).toBe(777);
 }finally{for(const f of [narrowEvent,narrowHealth,wide])await chat.cancel(token,f.task.id,randomUUID());}
});
