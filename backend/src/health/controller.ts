import {Controller,Get,Post,Delete,Query,Headers,Body,Param,Inject,HttpCode} from '@nestjs/common';
import {z} from 'zod';
import {HealthService} from './service';
import {ApiError} from '../auth/store';
import {keySchema} from '../profiles/schemas';
import {dateSchema,metricSchema,rangeSchema,listSchema,pageSchema,manualSchema,trendSchema,correctionSchema} from './schemas';
const bearer=(s?:string)=>{if(!s?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return s.slice(7);};
@Controller('health')
export class HealthController{
 constructor(@Inject(HealthService) private service:HealthService){}
 @Get('overview') overview(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.overview(bearer(auth),z.object({date:dateSchema.optional()}).strict().parse(q).date);}
 @Get('summaries') summaries(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.summaries(bearer(auth),rangeSchema.parse(q));}
 @Get('baselines') baselines(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.baselines(bearer(auth),z.object({date:dateSchema,metric:metricSchema}).strict().parse(q));}
 @Get('trends') trends(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.trends(bearer(auth),trendSchema.parse(q));}
 @Get('sleep') sleep(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.readings(bearer(auth),'sleep_duration',listSchema.parse(q));}
 @Get('heart-rate') heart(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.readings(bearer(auth),'heart_rate',listSchema.parse(q));}
 @Get('steps') steps(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.readings(bearer(auth),'steps',listSchema.parse(q));}
 @Get('activities') activities(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.readings(bearer(auth),'activity_duration',listSchema.parse(q));}
 @Get('manual-records') manualList(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.manualList(bearer(auth),listSchema.parse(q));}
 @Post('manual-records') @HttpCode(200) manualCreate(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Body() b:unknown){return this.service.manualCreate(bearer(auth),manualSchema.parse(b),keySchema.parse(key));}
 @Delete('manual-records/:id') manualDelete(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Param('id') id:string){return this.service.manualDelete(bearer(auth),id,keySchema.parse(key));}
 @Get('corrections') corrections(@Headers('authorization') auth:string,@Query() q:unknown){return this.service.corrections(bearer(auth),pageSchema.parse(q));}
 @Get('corrections/:id') correction(@Headers('authorization') auth:string,@Param('id') id:string){return this.service.correction(bearer(auth),id);}
 @Post('corrections') @HttpCode(200) correct(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Body() b:unknown){return this.service.correct(bearer(auth),correctionSchema.parse(b),keySchema.parse(key));}
 @Post('corrections/:id/revoke') @HttpCode(200) revoke(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Param('id') id:string,@Body() b:unknown){return this.service.revokeCorrection(bearer(auth),id,z.object({version:z.number().int().min(1).max(2147483646)}).strict().parse(b).version,keySchema.parse(key));}
}
