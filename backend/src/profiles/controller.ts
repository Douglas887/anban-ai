import {Body,Controller,Get,Patch,Put,Headers,Inject} from '@nestjs/common';
import {ProfileService} from './service';
import {ApiError} from '../auth/store';
import {choices,goalChoices,guide,keySchema,profilePatch,settingsPatch} from './schemas';
const bearer=(value?:string)=>{if(!value?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return value.slice(7);};
@Controller()
export class ProfileController{
 constructor(@Inject(ProfileService) private service:ProfileService){}
 @Get('users/me/overview') overview(@Headers('authorization') auth:string){return this.service.overview(bearer(auth));}
 @Get('users/me/profile') profile(@Headers('authorization') auth:string){return this.service.getProfile(bearer(auth));}
 @Patch('users/me/profile') patchProfile(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Body() body:unknown){return this.service.patchProfile(bearer(auth),keySchema.parse(key),profilePatch.parse(body));}
 @Patch('users/me/onboarding') onboarding(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Body() body:unknown){return this.service.onboarding(bearer(auth),keySchema.parse(key),guide.parse(body));}
 @Get('interests') interests(@Headers('authorization') auth:string){return this.service.catalog(bearer(auth),'interests');}
 @Get('users/me/interests') selectedInterests(@Headers('authorization') auth:string){return this.service.getSelected(bearer(auth),'interests');}
 @Put('users/me/interests') replaceInterests(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Body() body:unknown){return this.service.replace(bearer(auth),keySchema.parse(key),'interests',choices.parse(body));}
 @Get('goals') goals(@Headers('authorization') auth:string){return this.service.catalog(bearer(auth),'goals');}
 @Get('users/me/goals') selectedGoals(@Headers('authorization') auth:string){return this.service.getSelected(bearer(auth),'goals');}
 @Put('users/me/goals') replaceGoals(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Body() body:unknown){return this.service.replace(bearer(auth),keySchema.parse(key),'goals',goalChoices.parse(body));}
 @Get('users/me/settings') settings(@Headers('authorization') auth:string){return this.service.getSettings(bearer(auth));}
 @Patch('users/me/settings') patchSettings(@Headers('authorization') auth:string,@Headers('idempotency-key') key:string,@Body() body:unknown){return this.service.patchSettings(bearer(auth),keySchema.parse(key),settingsPatch.parse(body));}
}
