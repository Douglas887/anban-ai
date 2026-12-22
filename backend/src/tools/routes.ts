import {Controller,Get,Post,Param,Headers,Body,Inject,HttpCode} from '@nestjs/common';
import {ToolsService} from './service';
@Controller('internal/v1/tools')
export class ToolsController{
 constructor(@Inject(ToolsService) readonly tools:ToolsService){}
 @Get() list(@Headers('authorization') a?:string,@Headers('x-task-grant') g?:string){return this.tools.list(a,g);}
 @Get(':name') definition(@Headers('authorization') a:string,@Headers('x-task-grant') g:string,@Param('name') n:string){return this.tools.definition(a,g,n);}
 @Post('invoke') @HttpCode(200) invoke(@Headers('authorization') a:string,@Headers('x-task-grant') g:string,@Body() v:unknown){return this.tools.invoke(a,g,v);}
}
