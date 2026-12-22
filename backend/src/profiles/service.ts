import {careView} from '../notifications/service';
import {FeedbackService} from '../feedback/service';
import {createHash,randomUUID} from 'node:crypto';
import {Prisma,PrismaClient} from '@prisma/client';
import Redis from 'ioredis';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
import {Choice,Guide,ProfilePatch,SettingsPatch,normalize} from './schemas';
type Tx=Prisma.TransactionClient;
type Actor=Awaited<ReturnType<AuthService['authorize']>>;
const visible=<T extends Record<string,unknown>>(value:T)=>Object.fromEntries(Object.entries(value).filter(([,v])=>v!==null&&v!==undefined));
const canonical=(value:any):string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value!==null&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);
const reject=(message:string):never=>{throw new ApiError(422,11001,message);};
export class ProfileService {
 constructor(private db:PrismaClient,private auth:AuthService,private redis?:Redis,private feedback?:FeedbackService){}
 private async verify(tx:Tx,actor:Actor){
  const user=await tx.users.findUnique({where:{id:actor.id}});
  const session=await tx.user_sessions.findUnique({where:{id:actor.sessionId}});
  if(!user||user.status!=='active'||user.auth_version!==actor.version||!session||session.user_id!==actor.id||session.auth_version!==actor.version||session.revoked_at||+session.expires_at<=Date.now()||+session.absolute_expires_at<=Date.now())throw new ApiError(401,10002,'登录会话已失效');
  return user;
 }
 private async read<T>(token:string,fn:(tx:Tx,id:string)=>Promise<T>){
  const actor=await this.auth.authorize(token);
  return this.db.$transaction(async tx=>{await this.verify(tx,actor);return fn(tx,actor.id);},{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 }
 private async write(token:string,operation:string,key:string,input:unknown,fn:(tx:Tx,id:string)=>Promise<unknown>){
  const actor=await this.auth.authorize(token);
  const digest=createHash('sha256').update(canonical(input)).digest('hex');
  const cache='anban:idem:'+actor.id+':'+operation+':'+key;
  let cached=false,cacheAvailable=true;
  try{cached=!!await this.redis?.get(cache);}catch{cacheAvailable=false;}
  const lookup=async(tx:Tx)=>{
   const row=await tx.idempotency_records.findUnique({where:{user_id_operation_idem_key:{user_id:actor.id,operation,idem_key:key}}});
   if(row&&(row.request_digest!==digest||+row.expires_at<=Date.now()))throw new ApiError(409,90002,'幂等标识已使用或已过期，请核对原操作');
   return row;
  };
  if(cached){
   const replay=await this.db.$transaction(async tx=>{await this.verify(tx,actor);return lookup(tx);},{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
   if(replay)return replay.result;
  }
  const result=await this.db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.id} FOR UPDATE`;
   await this.verify(tx,actor);
   const previous=await lookup(tx);if(previous)return previous.result;
   const value=JSON.parse(JSON.stringify(await fn(tx,actor.id))) as Prisma.InputJsonValue;
   await tx.idempotency_records.create({data:{id:randomUUID(),user_id:actor.id,operation,idem_key:key,request_digest:digest,result:value,expires_at:new Date(Date.now()+86400000)}});
   return value;
  },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted,timeout:15000});
  if(cacheAvailable)try{await this.redis?.set(cache,'complete','EX',600);}catch{}
  return result;
 }
 async profileSnapshotInTransaction(tx:Tx,id:string){
  const user=await tx.users.findUniqueOrThrow({where:{id}});
  return {version:user.profile_version,profile:await this.profile(tx,id),interests:await this.selected(tx,id,"interests"),goals:await this.selected(tx,id,"goals")};
 }
 async profile(tx:Tx,id:string){
  const row=await tx.user_profiles.findUnique({where:{user_id:id}});
  return row?visible({nickname:row.nickname,avatar_file_id:row.avatar_file_id,grade:row.grade,bio:row.bio,wake_time:row.wake_time,sleep_time:row.sleep_time}):{};
 }
 private async settings(tx:Tx,id:string){
  const row=await tx.user_settings.findUnique({where:{user_id:id}});
  return {timezone:row?.timezone??'Asia/Shanghai',preview:row?.preview??'summary',push_enabled:row?.push_enabled??false,feedback_use:row?.feedback_use??false,
   care:careView(row)};
 }
 async selected(tx:Tx,id:string,kind:'interests'|'goals'){
  if(kind==='interests')return (await tx.user_interests.findMany({where:{user_id:id},include:{interest:{include:{category:true}}},orderBy:{normalized_name:'asc'}})).map(x=>visible({id:x.interest_id??x.id,name:x.interest?.name??x.custom_name!,category:x.interest?.category.name}));
  return (await tx.user_goals.findMany({where:{user_id:id},include:{goal:true},orderBy:{normalized_name:'asc'}})).map(x=>({id:x.goal_id??x.id,name:x.goal?.name??x.custom_text!}));
 }
 overview(token:string){return this.read(token,async(tx,id)=>{
  const [profile,interests,goals,settings,user,prefs]=await Promise.all([this.profile(tx,id),this.selected(tx,id,'interests'),this.selected(tx,id,'goals'),this.settings(tx,id),tx.users.findUniqueOrThrow({where:{id}}),tx.user_settings.findUnique({where:{user_id:id}})]);
  const parts=[{name:'profile',weight:20,done:!!(profile.nickname||profile.grade||profile.avatar_file_id)},{name:'interests',weight:25,done:interests.length>0},{name:'goals',weight:20,done:goals.length>0},{name:'routine',weight:15,done:!!(profile.wake_time&&profile.sleep_time)},{name:'care',weight:20,done:prefs?.care_configured??false}];
  const authorization=await tx.external_authorizations.findUnique({where:{user_id_provider:{user_id:id,provider:'huawei'}}});
  const timetable=await tx.courses.count({where:{deleted_at:null,semester:{user_id:id}}});
  return {profile,interests,goals,settings,completeness:{percent:parts.filter(p=>p.done).reduce((n,p)=>n+p.weight,0),missing:parts.filter(p=>!p.done).map(p=>p.name)},huawei_authorized:authorization?.status==='active',timetable_configured:timetable>0,onboarding:visible({status:user.onboarding_status,step:user.onboarding_step})};
 });}
 getProfile(token:string){return this.read(token,(tx,id)=>this.profile(tx,id));}
 getSettings(token:string){return this.read(token,(tx,id)=>this.settings(tx,id));}
 getSelected(token:string,kind:'interests'|'goals'){return this.read(token,(tx,id)=>this.selected(tx,id,kind));}
 catalog(token:string,kind:'interests'|'goals'){return this.read(token,async tx=>{
  if(kind==='interests')return (await tx.interests.findMany({include:{category:true},orderBy:{id:'asc'}})).map(x=>({id:x.id,name:x.name,category:x.category.name}));
  return tx.goals.findMany({select:{id:true,name:true},orderBy:{id:'asc'}});
 });}
 patchProfile(token:string,key:string,input:ProfilePatch){return this.write(token,'profile.patch',key,input,async(tx,id)=>{
  return this.patchProfileInTransaction(tx,id,input);
 });}
 async patchProfileInTransaction(tx:Tx,id:string,input:ProfilePatch){
  if(input.avatar_file_id){
   const file=await tx.files.findUnique({where:{id:input.avatar_file_id}});
   if(!file||file.user_id!==id||file.status!=='ready'||file.purpose!=='avatar'||file.expires_at&&+file.expires_at<=Date.now())reject('头像文件不可用');
  }
  await tx.user_profiles.upsert({where:{user_id:id},create:{user_id:id,...input},update:input});
  await tx.users.update({where:{id},data:{profile_version:{increment:1}}});
  return this.profile(tx,id);
 }
 patchSettings(token:string,key:string,input:SettingsPatch){return this.write(token,'settings.patch',key,input,async(tx,id)=>{
  if(input.timezone)try{new Intl.DateTimeFormat('en',{timeZone:input.timezone}).format();}catch{reject('时区无效');}
  const before=await tx.user_settings.findUnique({where:{user_id:id}});
  await tx.user_settings.upsert({where:{user_id:id},create:{user_id:id,...input},update:input});
  if(input.feedback_use!==undefined&&input.feedback_use!==(before?.feedback_use??false))await this.feedback?.invalidate(tx,id);
  return this.settings(tx,id);
 });}
 onboarding(token:string,key:string,input:Guide){return this.write(token,'onboarding.patch',key,input,async(tx,id)=>{
  const u=await tx.users.update({where:{id},data:{onboarding_status:input.status,onboarding_step:input.step??null}});
  return visible({status:u.onboarding_status,step:u.onboarding_step});
 });}
 replace(token:string,key:string,kind:'interests'|'goals',input:Choice){return this.write(token,kind+'.replace',key,input,async(tx,id)=>{
  return this.replaceInTransaction(tx,id,kind,input);
 });}
 async replaceInTransaction(tx:Tx,id:string,kind:'interests'|'goals',input:Choice){
  const ids=[...new Set(input.preset_ids)];
  const catalog=kind==='interests'?await tx.interests.findMany({where:{id:{in:ids}}}):await tx.goals.findMany({where:{id:{in:ids}}});
  if(catalog.length!==ids.length)reject('预设条目不存在');
  const entries=new Map<string,{preset?:string;name:string}>();
  for(const item of catalog)entries.set(normalize(item.name),{preset:item.id,name:item.name});
  for(const text of input.custom){const name=text.normalize('NFKC').trim().replace(/\s+/g,' '),norm=normalize(name);if(!norm||name.length>(kind==='interests'?80:160))reject('自定义条目无效');if(!entries.has(norm))entries.set(norm,{name});}
  const names=[...entries.keys()];
  if(kind==='interests'){
   await tx.user_interests.deleteMany({where:{user_id:id,normalized_name:{notIn:names}}});
   for(const [normalized_name,e] of entries){
    const data={interest_id:e.preset??null,custom_name:e.preset?null:e.name};
    await tx.user_interests.upsert({where:{user_id_normalized_name:{user_id:id,normalized_name}},create:{id:randomUUID(),user_id:id,normalized_name,...data},update:data});
   }
  }else{
   await tx.user_goals.deleteMany({where:{user_id:id,normalized_name:{notIn:names}}});
   for(const [normalized_name,e] of entries){
    const data={goal_id:e.preset??null,custom_text:e.preset?null:e.name};
    await tx.user_goals.upsert({where:{user_id_normalized_name:{user_id:id,normalized_name}},create:{id:randomUUID(),user_id:id,normalized_name,...data},update:data});
   }
  }
  await tx.users.update({where:{id},data:{profile_version:{increment:1}}});
  return this.selected(tx,id,kind);
 }
}
