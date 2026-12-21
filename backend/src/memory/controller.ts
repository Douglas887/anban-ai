import {Controller,Get,Post,Patch,Delete,Body,Headers,Query,Param,Inject,HttpCode} from '@nestjs/common';
import {MemoryService} from './service';
import {entrySchema,pageSchema,confirmSchema,updateSchema,resolutionSchema,versionSchema} from './schemas';
import {keySchema} from '../profiles/schemas';
import {ApiError} from '../auth/store';
import {z} from 'zod';
const bearer=(v?:string)=>{if(!v?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return v.slice(7);};
@Controller('memories')
export class MemoryController{
 constructor(@Inject(MemoryService) readonly service:MemoryService){}
 @Get() list(@Headers('authorization') a:string,@Query() q:unknown){return this.service.list(bearer(a),pageSchema.parse(q));}
 @Post() @HttpCode(200) create(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.create(bearer(a),entrySchema.parse(b),keySchema.parse(k));}
 @Get('candidates') candidates(@Headers('authorization') a:string,@Query() q:unknown){return this.service.candidates(bearer(a),pageSchema.parse(q));}
 @Get('conflicts') conflicts(@Headers('authorization') a:string,@Query() q:unknown){return this.service.candidates(bearer(a),pageSchema.parse(q),true);}
 @Post('candidates/:id/confirm') @HttpCode(200) confirm(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.confirm(bearer(a),id,confirmSchema.parse(b),keySchema.parse(k));}
 @Post('candidates/:id/reject') @HttpCode(200) reject(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.reject(bearer(a),id,versionSchema.parse(b).version,keySchema.parse(k));}
 @Post('conflicts/:id/resolve') @HttpCode(200) resolve(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.resolve(bearer(a),id,resolutionSchema.parse(b),keySchema.parse(k));}
 @Get(':id') detail(@Headers('authorization') a:string,@Param('id') id:string){return this.service.detail(bearer(a),id);}
 @Patch(':id') update(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.update(bearer(a),id,updateSchema.parse(b),keySchema.parse(k));}
 @Delete(':id') delete(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Query() q:unknown){return this.service.delete(bearer(a),id,z.object({version:z.coerce.number().int().positive()}).strict().parse(q).version,keySchema.parse(k));}
}
