import {Controller,Get,Post,Patch,Delete,Headers,Query,Body,Param,Inject,HttpCode} from '@nestjs/common';
import {z} from 'zod';
import {CalendarService} from './service';
import {ApiError} from '../auth/store';
import {keySchema} from '../profiles/schemas';
import {dateSchema} from '../health/schemas';
import {termSchema,courseSchema,exceptionSchema,versionSchema,eventCreateSchema,eventUpdateSchema,rangeSchema,instantSchema} from './schemas';
import {confirmSchema} from './imports';
const bearer=(v?:string)=>{if(!v?.startsWith('Bearer '))throw new ApiError(401,10001,'请登录');return v.slice(7);};
const id=z.string().min(1).max(36);
@Controller()
export class CalendarController{
 constructor(@Inject(CalendarService) private service:CalendarService){}
 @Get('semesters') semesters(@Headers('authorization') a:string){return this.service.semesters(bearer(a));}
 @Post('semesters') @HttpCode(200) createSemester(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.createSemester(bearer(a),termSchema.parse(b),keySchema.parse(k));}
 @Get('timetable') timetable(@Headers('authorization') a:string,@Query() q:unknown){return this.service.timetable(bearer(a),z.object({semester_id:id,start_date:dateSchema.optional(),end_date:dateSchema.optional()}).strict().parse(q));}
 @Post('courses') @HttpCode(200) createCourse(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.createCourse(bearer(a),z.object({semester_id:id,course:courseSchema,version:versionSchema}).strict().parse(b),keySchema.parse(k));}
 @Patch('courses/:id') updateCourse(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.updateCourse(bearer(a),id,z.object({course:courseSchema,version:versionSchema}).strict().parse(b),keySchema.parse(k));}
 @Delete('courses/:id') deleteCourse(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Query() q:unknown){return this.service.deleteCourse(bearer(a),id,z.object({version:z.coerce.number().int().min(1).max(2147483646)}).strict().parse(q).version,keySchema.parse(k));}
 @Post('timetable/exceptions') @HttpCode(200) exception(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.exception(bearer(a),exceptionSchema.parse(b),keySchema.parse(k));}
 @Get('schedules/free-time') freeTime(@Headers('authorization') a:string,@Query() q:unknown){const v=z.object({date:dateSchema,min_duration_minutes:z.coerce.number().int().min(1).max(1440).default(5)}).strict().parse(q);return this.service.freeTime(bearer(a),v.date,v.min_duration_minutes);}
 @Post('timetable/recognize') @HttpCode(202) recognize(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.recognize(bearer(a),z.object({semester_id:id,file_ids:z.array(id).min(1).max(10)}).strict().parse(b),keySchema.parse(k));}
 @Get('timetable/imports/:id') importStatus(@Headers('authorization') a:string,@Param('id') id:string){return this.service.importStatus(bearer(a),id);}
 @Post('timetable/import') @HttpCode(200) confirm(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.confirmImport(bearer(a),confirmSchema.parse(b),keySchema.parse(k));}
 @Get('personal-events') events(@Headers('authorization') a:string,@Query() q:unknown){return this.service.events(bearer(a),rangeSchema.parse(q));}
 @Post('personal-events') @HttpCode(200) createEvent(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Body() b:unknown){return this.service.createEvent(bearer(a),eventCreateSchema.parse(b),keySchema.parse(k));}
 @Patch('personal-events/:id') updateEvent(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Body() b:unknown){return this.service.updateEvent(bearer(a),id,eventUpdateSchema.parse(b),keySchema.parse(k));}
 @Delete('personal-events/:id') deleteEvent(@Headers('authorization') a:string,@Headers('idempotency-key') k:string,@Param('id') id:string,@Query() q:unknown){return this.service.deleteEvent(bearer(a),id,z.object({scope:z.enum(['single','future','all']),occurrence_date:dateSchema,version:z.coerce.number().int().min(1).max(2147483646)}).strict().parse(q),keySchema.parse(k));}
 @Post('schedules/check-conflicts') @HttpCode(200) check(@Headers('authorization') a:string,@Body() b:unknown){return this.service.checkConflicts(bearer(a),z.object({start:instantSchema,end:instantSchema,exclude_event_id:id.optional()}).strict().parse(b));}
 @Post('schedules/suggestions') @HttpCode(200) suggestions(@Headers('authorization') a:string,@Body() b:unknown){return this.service.suggestions(bearer(a),z.object({date:dateSchema,duration_minutes:z.number().int().min(1).max(1440),preferences:z.array(z.string().trim().min(1).max(40)).max(20).optional()}).strict().parse(b));}
 @Get('schedules/current-scene') scene(@Headers('authorization') a:string){return this.service.currentScene(bearer(a));}
}
