import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { Module } from '@nestjs/common';
import { config,Infrastructure } from './infra';
import { MysqlStore } from './database/store';
import { AuthService } from './auth/service';
import { createModule,configure } from './app';
async function main(){
 const c=config(process.env),infra=new Infrastructure(c.REDIS_URL);
 try{
  await infra.ready();
  @Module({imports:[createModule(new AuthService(new MysqlStore(infra.db),c.JWT_SECRET)),ScheduleModule.forRoot()]})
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
  const shutdown=()=>void infra.close();
  process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
  await app.listen(c.PORT,'127.0.0.1');
 }catch{await infra.close();throw Error('Backend startup failed; verify MySQL, Redis and configuration');}
}
main().catch(()=>{console.error('Backend startup failed; verify MySQL, Redis and configuration');process.exitCode=1;});
