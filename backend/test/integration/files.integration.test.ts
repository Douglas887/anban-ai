import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {PrismaClient} from '@prisma/client';

import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {createModule,configure} from '../../src/app';
import {AuthService} from '../../src/auth/service';
import {MysqlStore} from '../../src/database/store';
import {FileService} from '../../src/files/service';
import {configureFileRoutes} from '../../src/files/controller';
const run=process.env.ANBAN_ISOLATED_TEST;
if(!run||!new URL(process.env.DATABASE_URL!).pathname.startsWith('/anban_test_'+run))throw Error('Use isolated runner');
const db=new PrismaClient();
let app:any,root:string,base:string,token:string,other:string,service:FileService;
async function call(path:string,method='GET',body?:unknown,key?:string,as=token){const r=await fetch(base+path,{method,headers:{...(as?{Authorization:'Bearer '+as}:{}),...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
beforeAll(async()=>{root=await mkdtemp(join(tmpdir(),'anban-files-http-'));const auth=new AuthService(new MysqlStore(db),process.env.JWT_SECRET!);service=new FileService(db,auth,{root,secret:process.env.JWT_SECRET!,baseUrl:'http://placeholder/api/v1'});app=await NestFactory.create(createModule(auth,undefined,undefined,undefined,undefined,undefined,service),{logger:false});configure(app);configureFileRoutes(app);await app.listen(0,'127.0.0.1');base=await app.getUrl()+'/api/v1';for(const name of ['Files_01','Files_02']){const r=await call('/auth/register','POST',{username:name,password:'isolated-files-password',device_id:'files',device_name:'Android',agreement_accepted:true});if(name==='Files_01')token=r.body.data.access_token;else other=r.body.data.access_token;}});
afterAll(async()=>{await app?.close();await db.$disconnect();if(root)await rm(root,{recursive:true,force:true});});
const local=(url:string)=>new URL(url).pathname+new URL(url).search;
describe.sequential('API06 private files HTTP',()=>{
 it('returns a request identifier even when the binary parser rejects a body',async()=>{
  const r=await fetch(base+'/files/upload',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.alloc(10*1024*1024+1)});expect(r.status).toBe(413);expect(r.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/);expect((await r.json()).request_id).toBeTruthy();
 });
 it('persists real binary, validates completion, protects references, and revokes signed URLs',async()=>{
  const bytes=await sharp({create:{width:3,height:3,channels:3,background:'blue'}}).png().toBuffer();
  const key=randomUUID(),input={purpose:'chat',mime:'image/png',size_bytes:bytes.length};const prepared=await call('/files/prepare','POST',input,key);expect(prepared.status).toBe(200);const up=prepared.body.data,id=up.file_id;
  expect((await call('/files/prepare','POST',input,key)).body.data.file_id).toBe(id);
  expect((await call('/files/'+id,'GET',undefined,undefined,other)).status).toBe(404);
  expect((await call('/files/complete','POST',{file_id:id},randomUUID())).status).toBe(400);
  const r=await fetch(new URL(base).origin+local(up.upload_url),{method:'POST',headers:up.headers,body:bytes});expect(r.status).toBe(200);
  const done=await call('/files/complete','POST',{file_id:id},randomUUID());expect(done.body.data.status).toBe('ready');expect((await db.files.findUniqueOrThrow({where:{id}})).sha256).toMatch(/^[a-f0-9]{64}$/);
  const access=(await call('/files/'+id+'/access')).body.data;
  const content=await fetch(new URL(base).origin+local(access.url));expect(content.headers.get('content-type')).toContain('image/png');expect(Buffer.from(await content.arrayBuffer())).toEqual(bytes);
  const uid=(await db.files.findUniqueOrThrow({where:{id}})).user_id;await db.file_references.create({data:{id:randomUUID(),file_id:id,owner_type:'test',owner_id:randomUUID(),purpose:'chat'}});
  expect((await call('/files/'+id,'DELETE',undefined,randomUUID())).status).toBe(409);await db.file_references.deleteMany({where:{file_id:id}});
  expect((await call('/files/'+id,'DELETE',undefined,randomUUID())).status).toBe(200);expect((await fetch(new URL(base).origin+local(access.url))).status).toBe(404);
  const next=(await call('/files/prepare','POST',input,randomUUID())).body.data;await call('/auth/logout','POST');expect((await fetch(new URL(base).origin+local(next.upload_url),{method:'POST',headers:next.headers,body:bytes})).status).toBe(401);
 });
});
