import {Prisma,PrismaClient} from '@prisma/client';
import {createHash,randomUUID} from 'node:crypto';
import {AuthService} from '../auth/service';
import {ApiError} from '../auth/store';
import {CalendarAccess,Tx,canonical,json} from '../calendar/access';
export {Tx,json,missing} from '../calendar/access';
export const changed=():never=>{throw new ApiError(409,15005,'对话或消息已变更，请重新获取');};
export class ChatAccess extends CalendarAccess{
 constructor(db:PrismaClient,auth:AuthService){super(db,auth);}
 async mutate(token:string,operation:string,key:string,input:unknown,fn:(tx:Tx,user:string)=>Promise<{data:unknown;conversation_id:string}>,guard?:(tx:Tx,user:string,replay:boolean)=>Promise<void>){
  const actor=await this.auth.authorize(token),digest=createHash('sha256').update(canonical(input)).digest('hex');
  try{return await this.user(actor.id,async tx=>{
   const old=await tx.idempotency_records.findUnique({where:{user_id_operation_idem_key:{user_id:actor.id,operation,idem_key:key}}});
   await guard?.(tx,actor.id,!!old);
   if(old){if(old.request_digest!==digest||+old.expires_at<=Date.now()||(old.result as any)?.deleted)throw new ApiError(409,90002,'幂等标识已使用或过期');return old.result;}
   const result=await fn(tx,actor.id),data=json(result.data);
   await tx.idempotency_records.create({data:{id:randomUUID(),user_id:actor.id,operation,idem_key:key,request_digest:digest,result:data,resource_kind:'conversation',resource_id:result.conversation_id,expires_at:new Date(Date.now()+86400000)}});return data;
  },actor);}catch(e){if(e instanceof Prisma.PrismaClientKnownRequestError&&e.code==='P2002')return changed();throw e;}
 }
 async tombstone(tx:Tx,user:string,conversation:string){await tx.idempotency_records.updateMany({where:{user_id:user,resource_kind:'conversation',resource_id:conversation},data:{result:json({deleted:true})}});}
}
