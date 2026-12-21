import {Controller,Get,Post,Patch,Delete,Headers,Query,Body,Param,Inject,HttpCode,Res} from '@nestjs/common';
import {z} from 'zod';
import {ChatService} from './service';
import {ApiError} from '../auth/store';
import {keySchema} from '../profiles/schemas';
import {version,postSchema,editSchema} from './schemas';
import {Response} from 'express';
const bearer=(v?:string)=>{if(!v?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return v.slice(7);};
const title=z.string().trim().min(1).max(128);
const page=z.object({cursor:z.string().min(1).max(36).optional(),limit:z.coerce.number().int().min(1).max(100).default(20)}).strict();
const expected=z.object({version:z.coerce.number().int().min(1).max(2147483646)}).strict();
@Controller()
export class ChatController{
 constructor(@Inject(ChatService) private service:ChatService){}
 @Get('conversations') list(@Headers('authorization') a:string,@Query() q:unknown){return this.service.list(bearer(a),z.object({cursor:z.string().min(1).max(36).optional(),limit:z.coerce.number().int().min(1).max(100).default(20)}).strict().parse(q));}
 @Post('conversations') @HttpCode(200) create(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.create(bearer(a),z.object({title}).strict().parse(b),keySchema.parse(k));}
 @Patch('conversations/:id') rename(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.rename(bearer(a),id,z.object({title,version}).strict().parse(b),keySchema.parse(k));}
 @Delete('conversations/:id') delete(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Query() q:unknown){return this.service.clear(bearer(a),id,expected.parse(q).version,keySchema.parse(k),true);}
 @Get('conversations/:id/messages') messages(@Headers('authorization') a:string,@Param('id') id:string,@Query() q:unknown){return this.service.messages(bearer(a),id,page.parse(q));}
 @Delete('conversations/:id/messages') clear(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Query() q:unknown){return this.service.clear(bearer(a),id,expected.parse(q).version,keySchema.parse(k));}
 @Post('conversations/:id/messages') @HttpCode(202) post(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.post(bearer(a),id,postSchema.parse(b),keySchema.parse(k));}
 @Patch('messages/:id') @HttpCode(202) edit(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.edit(bearer(a),id,editSchema.parse(b),keySchema.parse(k));}
 @Delete('messages/:id') deleteMessage(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Query() q:unknown){return this.service.deleteMessage(bearer(a),id,expected.parse(q).version,keySchema.parse(k));}
 @Post('messages/:id/regenerate') @HttpCode(202) regenerate(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string){return this.service.regenerate(bearer(a),id,keySchema.parse(k));}
 @Post('messages/:id/select') @HttpCode(200) select(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.select(bearer(a),id,z.object({version}).strict().parse(b).version,keySchema.parse(k));}
 @Get('generations/:id') task(@Headers('authorization') a:string,@Param('id') id:string){return this.service.task(bearer(a),id);}
 @Post('generations/:id/cancel') @HttpCode(200) cancel(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string){return this.service.cancel(bearer(a),id,keySchema.parse(k));}
 @Post('message-actions/:id/confirm') @HttpCode(200) confirm(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.action(bearer(a),id,z.object({version,selected_fields:z.array(z.string().min(1).max(80)).min(1).max(50).optional()}).strict().parse(b),keySchema.parse(k),true);}
 @Post('message-actions/:id/reject') @HttpCode(200) reject(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.action(bearer(a),id,z.object({version}).strict().parse(b),keySchema.parse(k),false);}
 @Get('generations/:id/stream') async stream(@Headers('authorization') a:string,@Headers('last-event-id') cursor:string|undefined,@Param('id') id:string,@Res() res:Response){
  const token=bearer(a);if(cursor!==undefined&&!/^\d{1,10}$/.test(cursor))throw new ApiError(400,90001,'事件游标无效');let last=cursor===undefined?0:Number(cursor),batch=await this.service.streamBatch(token,id,last),closed=false;
  res.on('close',()=>closed=true);res.status(200).setHeader('Content-Type','text/event-stream; charset=utf-8');res.setHeader('X-Accel-Buffering','no');res.flushHeaders();const deadline=Date.now()+180000;let keepalive=Date.now();
  let waited=false;
  const send=async(value:string)=>{
   if(closed)return false;if(res.write(value))return true;
   await new Promise<void>(resolve=>{
    const timer=setTimeout(()=>{closed=true;res.destroy();done();},10000);
    function done(){clearTimeout(timer);res.off('drain',done);res.off('close',done);res.off('error',done);resolve();}
    res.once('drain',done);res.once('close',done);res.once('error',done);
   });waited=true;return !closed&&Date.now()<deadline;
  };
  try{while(!closed&&Date.now()<deadline){
   for(const event of batch.events){
    if(closed||Date.now()>=deadline)return;
    if(waited){await this.service.streamBatch(token,id,last);waited=false;}
    if(!await send(`id: ${event.id}\nevent: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`))return;last=event.id;
   }
   if(batch.terminal&&last>=batch.last_event_id)break;
   if(Date.now()-keepalive>=15000){if(!await send(': keepalive\n\n'))return;keepalive=Date.now();}
   await new Promise(r=>setTimeout(r,250));if(!closed)batch=await this.service.streamBatch(token,id,last);
  }}catch(error){if(!closed)await send('event: error\ndata: '+JSON.stringify({code:error instanceof ApiError?error.code:90008,message:'事件流已结束，请查询任务',request_id:res.getHeader('X-Request-ID'),retryable:false})+'\n\n');}finally{res.end();}
 }
}
