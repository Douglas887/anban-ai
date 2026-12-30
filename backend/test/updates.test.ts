import 'reflect-metadata';
import {afterAll,beforeAll,beforeEach,expect,it,vi} from 'vitest';
import {NestFactory} from '@nestjs/core';
import {INestApplication} from '@nestjs/common';
import request from 'supertest';
import {createHash} from 'node:crypto';
import {configure,createUpdateModule} from '../src/app';
import {UpdateService,clientAddress} from '../src/updates/service';
import {verifyArtifact} from '../src/updates/artifact';
import {manifest,releaseUrl} from '../src/updates/policy';

const origin='https://api.example.org';
it('only honors a single overwritten client IP from the configured reverse proxy',()=>{
 expect(clientAddress('::ffff:127.0.0.1','192.0.2.42','127.0.0.1')).toBe('192.0.2.42');
 expect(clientAddress('192.0.2.3','192.0.2.42','127.0.0.1')).toBe('192.0.2.3');
 expect(clientAddress('127.0.0.1','192.0.2.1, 192.0.2.42','127.0.0.1')).toBe('127.0.0.1');
 expect(clientAddress('127.0.0.1','192.0.2.42',undefined)).toBe('127.0.0.1');
});
const bytes=Buffer.from('test apk');
const release={
 platform:'android',channel:'direct',version_code:3,version_name:'1.1.1',notes:['新功能'],
 size_bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
 signer_sha256:'b'.repeat(64),artifact_path:'/releases/android/3/anban-3.apk',
 published_at:new Date('2026-12-30T01:00:00Z'),
};
const policy={enabled:true,active_code:3,min_supported_code:2,active:release,revision:1};
const load=vi.fn(),rate=vi.fn();
let app:INestApplication;
beforeAll(async()=>{
 const service=new UpdateService(load,rate,origin);
 app=await NestFactory.create(createUpdateModule(service),{logger:false});
 configure(app);
 await app.init();
});
afterAll(async()=>app?.close());
beforeEach(()=>{load.mockReset().mockResolvedValue(policy);rate.mockReset().mockResolvedValue(0);});
const path='/api/v1/app/version';
const get=(q:string)=>request(app.getHttpServer()).get(path+'?'+q);
const query='platform=android&channel=direct&version_code=';
it.each([[1,'required'],[2,'optional'],[3,'current'],[4,'current']] as const)('checks version %i anonymously',async(c,status)=>{
 const r=await get(query+c).set('Host','untrusted.example').expect(200);
 expect(r.headers['cache-control']).toBe('no-store');
 expect(r.body).toEqual({code:0,message:'success',request_id:r.headers['x-request-id'],data:{
  status,min_supported_code:2,release:c>=3?null:{
   version_code:3,version_name:'1.1.1',notes:['新功能'],size_bytes:8,sha256:release.sha256,
   download_url:origin+release.artifact_path,published_at:release.published_at.toISOString(),
  }}});
});
it('does not leak a paused target or expose writes',async()=>{
 load.mockResolvedValue({...policy,enabled:false});
 expect((await get(query+'2')).body.data).toEqual({status:'disabled',min_supported_code:null,release:null});
 await request(app.getHttpServer()).post(path).expect(404);
});
it.each(['','platform=ios&channel=direct&version_code=1','platform=android&channel=test&version_code=2',
 ...['','0','-1','+1','1e2','1.5','1&version_code=2','2&extra=3','9007199254740992'].map(v=>query+v)
])('rejects invalid query %s',async q=>{
 const r=await get(q).expect(400);
 expect(r.body).toMatchObject({code:90001,data:null});
 expect(load).not.toHaveBeenCalled();
});
it('reports 429 and Retry-After, without touching MySQL',async()=>{
 rate.mockResolvedValue(14);
 const r=await get(query+'2').expect(429);
 expect(r.headers['retry-after']).toBe('14');
 expect(r.body).toMatchObject({code:90007,data:null});
 expect(load).not.toHaveBeenCalled();
});
it('never reports current on corrupt or unavailable state',async()=>{
 for(const damaged of [{active:null},{min_supported_code:4},{active:{...release,notes:[]}},
  {active:{...release,artifact_path:'/wrong'}},{active:{...release,published_at:null}}]){
  load.mockResolvedValue({...policy,...damaged});
  expect((await get(query+'4').expect(500)).body).toMatchObject({code:90008,data:null});
 }
 load.mockRejectedValue(Error('private'));
 expect((await get(query+'2').expect(500)).text).not.toContain('private');
});
it('accepts only fixed HTTPS origins and strict manifests',()=>{
 for(const url of ['http://test','https://x@host','https://host/path','https://host?q','https://host/#x'])
  expect(()=>releaseUrl(url,3)).toThrow();
 expect(()=>manifest.parse(release)).toThrow();
});
it('streams the exact release and rejects redirects, wrong sizes and wrong digests',async()=>{
 const url=origin+release.artifact_path;
 const fetcher=vi.fn(async()=>new Response(bytes));
 await verifyArtifact(url,release,fetcher);
 expect(fetcher).toHaveBeenCalledWith(url,expect.objectContaining({redirect:'error'}));
 for(const response of [new Response(null,{status:302}),new Response('short'),new Response('way too long'),new Response('bad data')]){
  await expect(verifyArtifact(url,release,async()=>response)).rejects.toThrow();
 }
});
