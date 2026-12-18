import {Controller,Get,Post,Delete,Headers,Query,Body,Param,Inject,HttpCode,Res,INestApplication} from '@nestjs/common';
import {Response,raw} from 'express';
import {z} from 'zod';
import {FileService,prepareSchema} from './service';
import {keySchema} from '../profiles/schemas';
import {ApiError} from '../auth/store';
const bearer=(v?:string)=>{if(!v?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return v.slice(7);};
export function configureFileRoutes(app:INestApplication){const parser=raw({type:'application/octet-stream',limit:10*1024*1024});app.use('/api/v1/files/upload',(req:any,res:any,next:any)=>parser(req,res,(error:any)=>next(error?new ApiError(error.status===413?413:400,error.status===413?15002:90001,'上传内容超限或格式无效'):undefined)));}
@Controller('files')
export class FileController{
 constructor(@Inject(FileService) private service:FileService){}
 @Get('config') config(@Headers('authorization') a:string){return this.service.config(bearer(a));}
 @Post('prepare') @HttpCode(200) prepare(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.prepare(bearer(a),prepareSchema.parse(b),keySchema.parse(k));}
 @Post('upload') @HttpCode(200) upload(@Query() q:unknown,@Body() b:Buffer){const v=z.object({file_id:z.uuid(),upload_token:z.string().max(2048)}).strict().parse(q);return this.service.upload(v.file_id,v.upload_token,b);}
 @Post('complete') @HttpCode(200) complete(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){const v=z.object({file_id:z.uuid()}).strict().parse(b);return this.service.complete(bearer(a),v.file_id,keySchema.parse(k));}
 @Get(':id/content') async content(@Param('id') id:string,@Query('access_token') token:string,@Res() res:Response){const f=await this.service.content(id,token);res.set({'Content-Type':f.mime,'Content-Length':String(f.bytes.length),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'inline'}).send(f.bytes);}
 @Get(':id/access') access(@Headers('authorization') a:string,@Param('id') id:string){return this.service.access(bearer(a),id);}
 @Get(':id') detail(@Headers('authorization') a:string,@Param('id') id:string){return this.service.detail(bearer(a),id);}
 @Delete(':id') delete(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string){return this.service.delete(bearer(a),id,keySchema.parse(k));}
}
