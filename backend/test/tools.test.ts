import {it,expect} from 'vitest';
import {readToolsConfig} from '../src/tools/config';
import {registry,availableTools} from '../src/tools/registry';
it('defaults off and requires independent inbound and task secrets',()=>{
 expect(readToolsConfig({})).toBeUndefined();expect(()=>readToolsConfig({AI_TOOLS_ENABLED:'true'})).toThrow();
 const env={AI_TOOLS_ENABLED:'true',AI_TOOLS_SERVICE_SECRET:'i'.repeat(40),AI_TASK_SECRET:'t'.repeat(40)};
 expect(readToolsConfig(env)).toMatchObject({issuer:'anban-ai',caller:'anban-ai',audience:'anban-backend',taskIssuer:'anban-backend',taskAudience:'anban-ai'});
 for(const field of ['JWT_SECRET','AI_SERVICE_SECRET','AI_TASK_SECRET'])expect(()=>readToolsConfig({...env,[field]:env.AI_TOOLS_SERVICE_SECRET})).toThrow();
});
it('keeps all 22 implemented contracts available',()=>{expect(registry.size).toBe(22);expect(availableTools).toHaveLength(22);expect(availableTools.every(t=>t.implemented)).toBe(true);});
it('rejects additional identities and URLs',()=>{const p=registry.get('get_user_profile')!;expect(p.input.safeParse({}).success).toBe(true);for(const key of ['user_id','url'])expect(p.input.safeParse({[key]:'elsewhere'}).success).toBe(false);});
it('enforces CarePatch dependent fields',()=>{expect(registry.get('preview_care_settings')!.input.safeParse({quiet_start:'22:00'}).success).toBe(false);});
import {SignJWT} from 'jose';
import {verifyCredentials} from '../src/tools/auth';
it('requires both tokens with separate directions and bounded expiry',async()=>{
 const c=readToolsConfig({AI_TOOLS_ENABLED:'true',AI_TOOLS_SERVICE_SECRET:'i'.repeat(40),AI_TASK_SECRET:'t'.repeat(40)})!;
 const sign=(secret:string,issuer:string,aud:string,sub:string,claims:any={})=>new SignJWT(claims).setProtectedHeader({alg:'HS256'}).setIssuer(issuer).setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime('100s').sign(new TextEncoder().encode(secret));
 const service=await sign(c.serviceSecret,c.issuer,c.audience,c.caller),task=await sign(c.taskSecret,c.taskIssuer,c.taskAudience,'user',{task_id:'task',grant_version:1,tools:[],metrics:[],allow_details:false});
 expect((await verifyCredentials(c,'Bearer '+service,task)).task_id).toBe('task');
 for(const pair of [[undefined,task],['Bearer '+task,task],['Bearer '+service,service]])await expect(verifyCredentials(c,...pair as [string|undefined,string])).rejects.toMatchObject({status:403,code:20002});
});
it('accepts a rotated long-lived service credential but never a long task grant',async()=>{
 const c=readToolsConfig({AI_TOOLS_ENABLED:'true',AI_TOOLS_SERVICE_SECRET:'i'.repeat(40),AI_TASK_SECRET:'t'.repeat(40)})!;
 const sign=(secret:string,issuer:string,aud:string,sub:string,life:number,claims:any={})=>new SignJWT(claims).setProtectedHeader({alg:'HS256'}).setIssuer(issuer).setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+life).sign(new TextEncoder().encode(secret));
 const service=await sign(c.serviceSecret,c.issuer,c.audience,c.caller,3600),claims={task_id:'t',grant_version:1,tools:[],metrics:[],allow_details:false};
 const task=await sign(c.taskSecret,c.taskIssuer,c.taskAudience,'u',100,claims);
 expect((await verifyCredentials(c,'Bearer '+service,task)).sub).toBe('u');
 await expect(verifyCredentials(c,'Bearer '+service,await sign(c.taskSecret,c.taskIssuer,c.taskAudience,'u',121,claims))).rejects.toMatchObject({status:403});
});
import 'reflect-metadata';
import {NestFactory} from '@nestjs/core';
import request from 'supertest';
import {configure,createModule} from '../src/app';
import {ApiError} from '../src/auth/store';
it('mounts exact internal routes outside App prefix with the shared error envelope',async()=>{
 const deny=()=>{throw new ApiError(403,20002,'工具授权不可用');};
 const tools={list:deny,definition:deny,invoke:deny} as any;
 const app=await NestFactory.create(createModule({} as any,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,tools),{logger:false});configure(app);await app.init();
 try{for(const path of ['/internal/v1/tools','/internal/v1/tools/get_user_profile']){const r=await request(app.getHttpServer()).get(path);expect(r.status).toBe(403);expect(r.body).toMatchObject({code:20002,data:null});expect(r.body.request_id).toBeTruthy();}
 expect((await request(app.getHttpServer()).post('/internal/v1/tools/invoke').send({})).status).toBe(403);
 expect((await request(app.getHttpServer()).get('/api/v1/internal/v1/tools')).status).toBe(404);
 }finally{await app.close();}
});
