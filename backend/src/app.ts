import {UpdateController,UpdateService} from './updates/service';
import {ToolsService} from './tools/service';
import {ToolsController} from './tools/routes';
import {NotificationService} from './notifications/service';
import {NotificationController} from './notifications/controller';
import {FeedbackService} from './feedback/service';
import {FeedbackController} from './feedback/controller';
import {ActivityService} from './activity/service';
import {ActivityController} from './activity/controller';
import {MemoryService} from './memory/service';
import {MemoryController} from './memory/controller';
import 'reflect-metadata';
import { Module,Controller,Post,Get,Patch,Body,Headers,Inject,INestApplication,ExceptionFilter,Catch,ArgumentsHost,HttpException,HttpCode,RequestMethod } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z,ZodError } from 'zod';
import { AuthService } from './auth/service';
import { ApiError } from './auth/store';
import {ProfileService} from './profiles/service';
import {ProfileController} from './profiles/controller';
import {HuaweiService} from './huawei/service';
import {HuaweiController} from './huawei/controller';
import {HealthService} from './health/service';
import {HealthController} from './health/controller';
import {CalendarService} from './calendar/service';
import {CalendarController} from './calendar/controller';
import {ChatService} from './chat/service';
import {ChatController} from './chat/controller';
import {FileService} from './files/service';
import {FileController,configureFileRoutes} from './files/controller';
const username=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/).refine(s=>!['admin','administrator','system','anban','root'].includes(s.toLowerCase()));
const password=z.string().min(8).max(128);
const login=z.object({username,password,device_id:z.string().min(1).max(128),device_name:z.string().min(1).max(80)}).strict();
const token=(value:string|undefined)=>{if(!value?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return value.slice(7);};
@Controller('auth')
class AuthController {
 constructor(@Inject(AuthService) private auth:AuthService){}
 @Post('register') @HttpCode(200) register(@Body() input:unknown){return this.auth.register(login.extend({agreement_accepted:z.literal(true)}).parse(input));}
 @Post('login') @HttpCode(200) login(@Body() input:unknown){return this.auth.login(login.parse(input));}
 @Post('refresh') @HttpCode(200) refresh(@Body() input:unknown){return this.auth.refresh(z.object({refresh_token:z.string().min(1).max(512)}).strict().parse(input).refresh_token);}
 @Post('logout') @HttpCode(200) logout(@Headers('authorization') value:string){return this.auth.logout(token(value));}
 @Get('me') me(@Headers('authorization') value:string){return this.auth.identity(token(value));}
 @Get('devices') devices(@Headers('authorization') value:string){return this.auth.devices(token(value));}
 @Patch('password') password(@Headers('authorization') value:string,@Body() input:unknown){const b=z.object({old_password:password,new_password:password}).strict().parse(input);return this.auth.changePassword(token(value),b.old_password,b.new_password);}
}
@Catch()
class Errors implements ExceptionFilter {
 catch(error:unknown,host:ArgumentsHost){
  const ctx=host.switchToHttp(),response=ctx.getResponse(),req=ctx.getRequest();
  const http=error instanceof HttpException?error.getStatus():500;
  const status=error instanceof ApiError?error.status:error instanceof ZodError?400:http;
  const code=error instanceof ApiError?error.code:status===404?90006:status===400?90001:90008;
  response.status(status).json({code,message:error instanceof ApiError?error.message:status===400?'请求字段无效':status===404?'资源不存在':'服务暂不可用',data:null,request_id:req.requestId});
 }
}
import { map } from 'rxjs';
export function createUpdateModule(service:UpdateService){
 @Module({controllers:[UpdateController],providers:[{provide:UpdateService,useValue:service}]})
 class UpdateModule {}
 return UpdateModule;
}
export function configure(app:INestApplication){
 // Leave a margin above the typical idle interval between user actions.
 const server=app.getHttpServer() as import('node:http').Server;
 server.keepAliveTimeout=65000;
 server.headersTimeout=70000;
 app.setGlobalPrefix('api/v1',{exclude:[{path:'internal/v1/tools',method:RequestMethod.ALL},{path:'internal/v1/tools/{*path}',method:RequestMethod.ALL}]});
 app.use((req:any,res:any,next:any)=>{req.requestId=randomUUID();res.setHeader('X-Request-ID',req.requestId);res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');next();});
 configureFileRoutes(app);
 app.useGlobalFilters(new Errors());
 app.useGlobalInterceptors({intercept:(context,next)=>next.handle().pipe(map(data=>({code:0,message:'success',data,request_id:context.switchToHttp().getRequest().requestId})))});
 app.enableShutdownHooks();
}
export function createModule(service:AuthService,profiles?:ProfileService,huawei?:HuaweiService,health?:HealthService,calendar?:CalendarService,chat?:ChatService,files?:FileService,memory?:MemoryService,activity?:ActivityService,feedback?:FeedbackService,notifications?:NotificationService,tools?:ToolsService){
 @Module({controllers:[AuthController,...(tools?[ToolsController]:[]),...(notifications?[NotificationController]:[]),...(feedback?[FeedbackController]:[]),...(activity?[ActivityController]:[]),...(memory?[MemoryController]:[]),...(profiles?[ProfileController]:[]),...(huawei?[HuaweiController]:[]),...(health?[HealthController]:[]),...(calendar?[CalendarController]:[]),...(chat?[ChatController]:[]),...(files?[FileController]:[])],providers:[...(tools?[{provide:ToolsService,useValue:tools}]:[]),...(notifications?[{provide:NotificationService,useValue:notifications}]:[]),...(feedback?[{provide:FeedbackService,useValue:feedback}]:[]),...(activity?[{provide:ActivityService,useValue:activity}]:[]),...(memory?[{provide:MemoryService,useValue:memory}]:[]),{provide:AuthService,useValue:service},...(profiles?[{provide:ProfileService,useValue:profiles}]:[]),...(huawei?[{provide:HuaweiService,useValue:huawei}]:[]),...(health?[{provide:HealthService,useValue:health}]:[]),...(calendar?[{provide:CalendarService,useValue:calendar}]:[]),...(chat?[{provide:ChatService,useValue:chat}]:[]),...(files?[{provide:FileService,useValue:files}]:[])]})
 class AppModule{}
 return AppModule;
}
