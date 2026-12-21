import {it,expect} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {createModule,configure} from '../src/app';
it('API09 registers all six authenticated feedback routes',async()=>{const app=await NestFactory.create((createModule as any)({},undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,{}),{logger:false});configure(app);await app.listen(0,'127.0.0.1');try{for(const [method,path] of [['POST','actions/x/feedback'],['POST','recommendations/x/feedback'],['GET','feedback/tags'],['GET','feedback/history'],['PATCH','feedback/x'],['DELETE','feedback/x']]){const r=await fetch((await app.getUrl())+'/api/v1/'+path,{method});expect(r.status,path).toBe(401);}}finally{await app.close();}});
