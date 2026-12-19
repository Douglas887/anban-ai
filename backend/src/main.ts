import {FeedbackService} from './feedback/service';
import {ActivityService} from './activity/service';
import {MemoryService} from './memory/service';
import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { Module } from '@nestjs/common';
import { config,Infrastructure } from './infra';
import { MysqlStore } from './database/store';
import { AuthService } from './auth/service';
import { createModule,configure } from './app';
import {ProfileService} from './profiles/service';
import {HuaweiService} from './huawei/service';
import {HuaweiOAuth,huaweiConfig} from './huawei/provider';
import {HealthService} from './health/service';
import {CalendarService} from './calendar/service';
import {ChatService} from './chat/service';
import {FileService} from './files/service';
import {resolve} from 'node:path';
async function main(){
 const c=config(process.env),infra=new Infrastructure(c.REDIS_URL);
 let huawei:HuaweiService|undefined;
 let calendar:CalendarService|undefined;
 let chat:ChatService|undefined;
 try{
  await infra.ready();
  const auth=new AuthService(new MysqlStore(infra.db),c.JWT_SECRET);
  const health=new HealthService(infra.db,auth);
  huawei=new HuaweiService(infra.db,auth,infra.redis,new HuaweiOAuth(huaweiConfig(process.env)),undefined,(tx,input)=>health.purgeImported(tx,input));
  calendar=new CalendarService(infra.db,auth,infra.redis);
  const files=new FileService(infra.db,auth,{root:process.env.FILE_STORAGE_ROOT??resolve('.local/files'),secret:c.JWT_SECRET,baseUrl:process.env.PUBLIC_API_URL??'http://127.0.0.1:'+c.PORT+'/api/v1'});
  const memory=new MemoryService(infra.db,auth);
  const feedback=new FeedbackService(infra.db,auth,memory);
  const activity=new ActivityService(infra.db,auth,calendar,undefined,undefined,feedback);
  chat=new ChatService(infra.db,auth,infra.redis,undefined,()=>new Date(),(actor,id)=>files.accessForActor(actor,id),memory,feedback);
  @Module({imports:[createModule(auth,new ProfileService(infra.db,auth,infra.redis,feedback),huawei,health,calendar,chat,files,memory,activity,feedback),ScheduleModule.forRoot()],providers:[{provide:'infrastructure-lifecycle',useValue:{onApplicationShutdown:()=>infra.close()}}]})
  class Root{}
  const app=await NestFactory.create(Root);
  configure(app);
  app.use('/api/v1/auth',async(req:any,res:any,next:any)=>{
   if(!['POST','PATCH'].includes(req.method))return next();
   try{
    const key='anban:auth-rate:'+req.socket.remoteAddress+':'+Math.floor(Date.now()/60000);
    const count=Number(await infra.redis.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",1,key));
    if(count>30){res.setHeader('Retry-After','60');return res.status(429).json({code:90007,message:'请求过于频繁',data:null,request_id:req.requestId});}
    next();
   }catch{res.status(503).json({code:90008,message:'服务暂不可用',data:null,request_id:req.requestId});}
  });
  await app.listen(c.PORT,'127.0.0.1');
 }catch{try{await chat?.onModuleDestroy();await calendar?.onModuleDestroy();await huawei?.onModuleDestroy();}finally{await infra.close();}throw Error('Backend startup failed; verify MySQL, Redis and configuration');}
}
main().catch(()=>{console.error('Backend startup failed; verify MySQL, Redis and configuration');process.exitCode=1;});
