import {Controller,Get,Post,Delete,Query,Headers,Body,Param,Res,Inject,HttpCode} from '@nestjs/common';
import {Response} from 'express';
import {z} from 'zod';
import {HuaweiService} from './service';
import {ApiError} from '../auth/store';
import {keySchema} from '../profiles/schemas';
const bearer=(s?:string)=>{if(!s?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return s.slice(7);};
const metric=z.enum(['sleep_duration','heart_rate','steps','activity_duration']);
@Controller()
export class HuaweiController{
 constructor(@Inject(HuaweiService) private service:HuaweiService){}
 @Post('huawei/authorize') @HttpCode(200) authorize(@Headers('authorization') auth:string){return this.service.authorize(bearer(auth));}
 @Get('huawei/callback') callback(@Query() query:unknown){
  const q=z.object({state:z.string().min(32).max(128),code:z.string().min(1).max(8192).optional(),error:z.string().min(1).max(100).optional()}).refine(v=>!!v.code!==!!v.error).parse(query);
  return this.service.callback(q.state,q.code,q.error);
 }
 @Get('huawei/status') status(@Headers('authorization') auth:string){return this.service.status(bearer(auth));}
 @Delete('huawei/authorization') @HttpCode(202) revoke(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Query() input:unknown){
  const q=z.object({history:z.enum(['keep','delete'])}).strict().parse(input);
  return this.service.revoke(bearer(auth),q.history,keySchema.parse(key));
 }
 @Get('huawei/cleanup/:id') cleanup(@Headers('authorization') auth:string,@Param('id') id:string){return this.service.cleanup(bearer(auth),id);}
 @Post('health/sync') @HttpCode(202) sync(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Body() input:unknown){
  return this.service.sync(bearer(auth),z.object({trigger:z.enum(['manual','startup']),metrics:z.array(metric).min(1).max(4).optional()}).strict().parse(input),keySchema.parse(key));
 }
 @Get('health/sync/status') latest(@Headers('authorization') auth:string){return this.service.latest(bearer(auth));}
 @Get('health/sync/history') history(@Headers('authorization') auth:string,@Query() input:unknown){
  const q=z.object({limit:z.coerce.number().int().min(1).max(100).default(20),cursor:z.string().max(1000).optional()}).strict().parse(input);
  return this.service.history(bearer(auth),q.limit,q.cursor);
 }
 @Get('health/sync/:id') get(@Headers('authorization') auth:string,@Param('id') id:string){return this.service.get(bearer(auth),id);}
 @Get('health/sync/:id/stream') async stream(@Headers('authorization') auth:string,@Headers('last-event-id') after:string|undefined,@Param('id') id:string,@Res() res:Response){
  const token=bearer(auth);let snapshot=await this.service.get(token,id);
  let sequence=z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER-100000).default(0).parse(after),closed=false,last='';
  res.status(200);res.setHeader('Content-Type','text/event-stream; charset=utf-8');res.setHeader('Cache-Control','no-cache, no-store');res.setHeader('Connection','keep-alive');res.flushHeaders();
  res.on('close',()=>{closed=true;});
  const send=(event:string,data:unknown)=>{if(!closed)res.write('id: '+(++sequence)+'\nevent: '+event+'\ndata: '+JSON.stringify(data)+'\n\n');};
  try{
   while(!closed){
    const json=JSON.stringify(snapshot);
    if(json!==last){send('progress',snapshot);last=json;}else res.write(': keepalive\n\n');
    if(['success','partial','failed','revoked'].includes(snapshot.status)){send('done',snapshot);break;}
    await new Promise(resolve=>setTimeout(resolve,1000));if(closed)break;
    snapshot=await this.service.get(token,id);
   }
  }catch(error){send('error',{code:error instanceof ApiError?error.code:90008,message:'同步进度不可用，请查询任务状态',request_id:res.getHeader('X-Request-ID'),retryable:false});}
  finally{if(!closed)res.end();}
 }
}
