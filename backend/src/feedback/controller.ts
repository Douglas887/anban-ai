import {Controller,Get,Post,Patch,Delete,Body,Headers,Query,Param,Inject,HttpCode} from '@nestjs/common';
import {z} from 'zod';
import {FeedbackService} from './service';
import {entrySchema,updateSchema} from './schemas';
import {cursorSchema} from '../activity/schemas';
import {keySchema} from '../profiles/schemas';
import {ApiError} from '../auth/store';
const token=(v?:string)=>{if(!v?.startsWith('Bearer '))throw new ApiError(401,10001,'Please sign in');return v.slice(7);};
@Controller()
export class FeedbackController{
 constructor(@Inject(FeedbackService) readonly s:FeedbackService){}
 @Post('actions/:id/feedback') @HttpCode(200) action(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.create(token(a),'action',id,entrySchema.parse(b),keySchema.parse(k));}
 @Post('recommendations/:id/feedback') @HttpCode(200) rec(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.create(token(a),'recommendation',id,entrySchema.parse(b),keySchema.parse(k));}
 @Get('feedback/tags') tags(@Headers('authorization') a:string){return this.s.tags(token(a));}
 @Get('feedback/history') history(@Headers('authorization') a:string,@Query() q:unknown){return this.s.history(token(a),cursorSchema.parse(q));}
 @Patch('feedback/:id') update(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.update(token(a),id,updateSchema.parse(b),keySchema.parse(k));}
 @Delete('feedback/:id') delete(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Query() q:unknown){return this.s.delete(token(a),id,z.object({version:z.coerce.number().int().positive().max(2147483646)}).strict().parse(q).version,keySchema.parse(k));}
}
