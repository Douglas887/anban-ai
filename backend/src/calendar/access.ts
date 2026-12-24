import {Prisma,PrismaClient} from '@prisma/client';
import {createHash,randomUUID} from 'node:crypto';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
export type Tx=Prisma.TransactionClient;
export type Actor=Awaited<ReturnType<AuthService['authorize']>>;
export const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
export const canonical=(v:any):string=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
export const missing=():never=>{throw new ApiError(404,90006,'资源不存在或不可见');};
export const conflict=():never=>{throw new ApiError(409,14001,'课表或日程已变更，请重新获取');};
export class CalendarAccess{
 constructor(readonly db:PrismaClient,readonly auth:AuthService){}
 async verify(tx:Tx,actor:Actor){
  const user=await tx.users.findUnique({where:{id:actor.id}}),session=await tx.user_sessions.findUnique({where:{id:actor.sessionId}});
  if(!user||user.status!=='active'||user.auth_version!==actor.version||!session||session.user_id!==actor.id||session.auth_version!==actor.version||session.revoked_at||+session.expires_at<=Date.now()||+session.absolute_expires_at<=Date.now())throw new ApiError(401,10002,'登录会话已失效');
 }
 async read<T>(token:string,fn:(tx:Tx,id:string)=>Promise<T>){
  const actor=await this.auth.authorize(token);return this.db.$transaction(async tx=>{await this.verify(tx,actor);return fn(tx,actor.id);},{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:30000});
 }
 async user<T>(id:string,fn:(tx:Tx)=>Promise<T>,actor?:Actor){
  return this.db.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`;if(actor)await this.verify(tx,actor);return fn(tx);},{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted,timeout:30000});
 }
 async write(token:string,operation:string,key:string,input:unknown,fn:(tx:Tx,id:string,actor:Actor)=>Promise<unknown>){
  const actor=await this.auth.authorize(token),digest=createHash('sha256').update(canonical(input)).digest('hex');
  try{return await this.user(actor.id,async tx=>{
   const old=await tx.idempotency_records.findUnique({where:{user_id_operation_idem_key:{user_id:actor.id,operation,idem_key:key}}});
   if(old){if(old.request_digest!==digest||+old.expires_at<=Date.now()||(old.result as any)?.deleted)throw new ApiError(409,90002,'幂等标识已使用或过期');return old.result;}
   const result=json(await fn(tx,actor.id,actor));await tx.idempotency_records.create({data:{id:randomUUID(),user_id:actor.id,operation,idem_key:key,request_digest:digest,result,expires_at:new Date(Date.now()+86400000)}});return result;
  },actor);}catch(error){if(error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2002')return conflict();throw error;}
 }
 async log(tx:Tx,user:string,kind:string,id:string,action:string,before:number|null,after:number,snapshotBefore?:unknown,snapshotAfter?:unknown){
  await tx.schedule_change_logs.create({data:{id:randomUUID(),user_id:user,resource_kind:kind,resource_id:id,action,version_before:before,version_after:after,snapshot_before:snapshotBefore===undefined?undefined:json(snapshotBefore),snapshot_after:snapshotAfter===undefined?undefined:json(snapshotAfter)}});
 }
}
