import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { Queue } from 'bullmq';
import { z } from 'zod';
const envSchema=z.object({DATABASE_URL:z.string().url().startsWith('mysql://'),REDIS_URL:z.string().url().refine(v=>v.startsWith('redis://')||v.startsWith('rediss://')),JWT_SECRET:z.string().min(32),PORT:z.coerce.number().int().min(1).max(65535).default(3000)});
export function config(env:NodeJS.ProcessEnv){const r=envSchema.safeParse(env);if(!r.success)throw Error('Invalid configuration: '+r.error.issues.map(i=>i.path.join('.')).join(', '));return r.data;}
export class Infrastructure {
 readonly db=new PrismaClient();readonly redis:Redis;readonly queue:Queue;
 private closing?:Promise<void>;
 constructor(url:string){
  this.redis=new Redis(url,{lazyConnect:true,maxRetriesPerRequest:1,retryStrategy:()=>null,connectTimeout:3000,commandTimeout:3000});
  this.redis.on('error',()=>{});
  const u=new URL(url);
  this.queue=new Queue('anban-infrastructure',{connection:{host:u.hostname,port:Number(u.port||6379),username:u.username?decodeURIComponent(u.username):undefined,password:u.password?decodeURIComponent(u.password):undefined,db:Number(u.pathname.slice(1)||0),tls:u.protocol==='rediss:'?{}:undefined,enableOfflineQueue:false,maxRetriesPerRequest:1,retryStrategy:()=>null},skipVersionCheck:false});
  this.queue.on('error',()=>{});
 }
 async ready(){await this.db.$queryRaw`SELECT 1`;if(this.redis.status==='wait')await this.redis.connect();await this.redis.ping();}
 close():Promise<void>{
  return this.closing??=(async()=>{
   try{await this.queue.close();}
   finally{
    try{
     if(this.redis.status!=='end')await new Promise<void>(resolve=>{
      this.redis.once('end',()=>resolve());
      this.redis.disconnect();
     });
    }finally{await this.db.$disconnect();}
   }
  })();
 }
}
