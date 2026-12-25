import {Controller,Get,Post,Delete,Body,Headers,Query,Param,Inject,HttpCode} from '@nestjs/common';
import {z} from 'zod';
import {ActivityService} from './service';
import {filtersSchema,pageSchema,cursorSchema,acceptSchema,scheduleSchema,versionBody,switchSchema,completeSchema} from './schemas';
import {keySchema} from '../profiles/schemas';
import {ApiError} from '../auth/store';
const token=(v?:string)=>{if(!v?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return v.slice(7);};
@Controller()
export class ActivityController{
 constructor(@Inject(ActivityService) readonly s:ActivityService){}
 @Get('activities/categories') categories(@Headers('authorization') a:string){return this.s.categories(token(a));}
 @Get('activities/templates') templates(@Headers('authorization') a:string,@Query() q:unknown){return this.s.templates(token(a),pageSchema.extend({category_id:z.string().min(1).max(64).optional()}).parse(q));}
 @Post('activities/recommendations') @HttpCode(200) recommend(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.s.recommend(token(a),filtersSchema.parse(b),keySchema.parse(k));}
 @Post('recommendations/:id/accept') @HttpCode(200) accept(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.accept(token(a),id,acceptSchema.parse(b),keySchema.parse(k));}
 @Post('recommendations/:id/skip') @HttpCode(200) skip(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){z.object({}).strict().parse(b??{});return this.s.skip(token(a),id,keySchema.parse(k));}
 @Post('recommendations/:id/schedule') @HttpCode(200) schedule(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.schedule(token(a),id,scheduleSchema.parse(b),keySchema.parse(k));}
 @Post('activities/favorites') @HttpCode(200) favorite(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.s.favorite(token(a),z.object({recommendation_id:z.string().uuid()}).strict().parse(b).recommendation_id,keySchema.parse(k));}
 @Get('activities/favorites') favorites(@Headers('authorization') a:string,@Query() q:unknown){return this.s.favorites(token(a),pageSchema.parse(q));}
 @Delete('activities/favorites/:id') favoriteDelete(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string){return this.s.removeFavorite(token(a),id,keySchema.parse(k));}
 @Get('actions/upcoming') upcoming(@Headers('authorization') a:string,@Query() q:unknown){return this.s.list(token(a),cursorSchema.parse(q),'upcoming');}
 @Get('actions/current') current(@Headers('authorization') a:string){return this.s.current(token(a));}
 @Get('actions/history') history(@Headers('authorization') a:string,@Query() q:unknown){return this.s.list(token(a),cursorSchema.parse(q),'history');}
 @Get('actions/:id/progress') progress(@Headers('authorization') a:string,@Param('id') id:string){return this.s.progress(token(a),id);}
 @Post('actions/:id/start') @HttpCode(200) start(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.transition(token(a),id,'start',switchSchema.parse(b),keySchema.parse(k));}
 @Post('actions/:id/resume') @HttpCode(200) resume(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.transition(token(a),id,'resume',switchSchema.parse(b),keySchema.parse(k));}
 @Post('actions/:id/pause') @HttpCode(200) pause(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.transition(token(a),id,'pause',versionBody.parse(b),keySchema.parse(k));}
 @Post('actions/:id/cancel') @HttpCode(200) cancel(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.transition(token(a),id,'cancel',versionBody.parse(b),keySchema.parse(k));}
 @Post('actions/:id/complete') @HttpCode(200) complete(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.s.transition(token(a),id,'complete',completeSchema.parse(b),keySchema.parse(k));}
 @Get('achievements') achievements(@Headers('authorization') a:string,@Query() q:unknown){return this.s.achievements(token(a),pageSchema.parse(q));}
 @Get('growth/overview') growth(@Headers('authorization') a:string){return this.s.growth(token(a));}
}
