import { PrismaClient,Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Store,User,ApiError } from '../auth/store';
const include={devices:true,sessions:true} as const;
function decode(row:any):User{return {id:row.id,publicId:row.public_id,username:row.username,passwordHash:row.password_hash,status:row.status,version:row.auth_version,onboardingStatus:row.onboarding_status,onboardingStep:row.onboarding_step??undefined,devices:row.devices.map((d:any)=>({id:d.id,key:d.installation_key,label:d.label,seen:d.last_seen_at})),sessions:row.sessions.map((s:any)=>({id:s.id,deviceId:s.device_id,version:s.auth_version,refreshHash:s.refresh_hash,expires:s.expires_at,absolute:s.absolute_expires_at,revoked:!!s.revoked_at}))};}
export class MysqlStore implements Store {
 constructor(private db:PrismaClient){}
 async create(u:User){try{await this.db.$transaction(async tx=>{
  const role=await tx.roles.upsert({where:{code:'user'},create:{code:'user'},update:{}});
  await tx.users.create({data:{id:u.id,public_id:u.publicId,username:u.username,password_hash:u.passwordHash,roles:{create:{role_id:role.id}}}});
 });}catch(e){if(e instanceof Prisma.PrismaClientKnownRequestError&&e.code==='P2002')throw new ApiError(409,10003,'账号不可用');throw e;}}
 async find(username:string){const r=await this.db.users.findUnique({where:{username},include});return r?decode(r):undefined;}
 async findId(id:string){const r=await this.db.users.findUnique({where:{id},include});return r?decode(r):undefined;}
 async locked<T>(id:string,action:(u:User)=>Promise<T>){
  return this.db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`;
   const row=await tx.users.findUniqueOrThrow({where:{id},include});const u=decode(row);const oldVersion=u.version;const result=await action(u);
   await tx.users.update({where:{id},data:{password_hash:u.passwordHash,auth_version:u.version}});
   for(const d of u.devices)await tx.user_devices.upsert({where:{id:d.id},create:{id:d.id,user_id:id,installation_key:d.key,label:d.label,last_seen_at:d.seen},update:{label:d.label,last_seen_at:d.seen}});
   for(const s of u.sessions)await tx.user_sessions.upsert({where:{id:s.id},create:{id:s.id,user_id:id,device_id:s.deviceId,auth_version:s.version,refresh_hash:s.refreshHash,expires_at:s.expires,absolute_expires_at:s.absolute,revoked_at:s.revoked?new Date():null},update:{refresh_hash:s.refreshHash,expires_at:s.expires,revoked_at:s.revoked?new Date():null}});
   if(u.version>oldVersion)await tx.login_logs.create({data:{id:randomUUID(),user_id:id,result:u.sessions.some(s=>!s.revoked)?'login':'revoked'}});
   return result;
  },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted,timeout:15000});
 }
}
