import {ActivityService} from '../src/activity/service';
import {it,expect} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {AuthService} from '../src/auth/service';
import {createModule,configure} from '../src/app';
it('API08 exposes catalog instead of missing route',async()=>{const app=await NestFactory.create(createModule({} as AuthService,undefined,undefined,undefined,undefined,undefined,undefined,undefined,{} as ActivityService),{logger:false});configure(app);await app.listen(0,'127.0.0.1');try{const r=await fetch((await app.getUrl())+'/api/v1/activities/categories');expect(r.status).toBe(401);}finally{await app.close();}});
