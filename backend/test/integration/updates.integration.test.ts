import {afterAll,expect,it,vi} from 'vitest';
import {PrismaClient} from '@prisma/client';
import Redis from 'ioredis';
import {ReleaseManager} from '../../src/updates/manager';
import {UpdateService} from '../../src/updates/service';
import {scope} from '../../src/updates/policy';

const runId=process.env.ANBAN_ISOLATED_TEST;
if(!runId || new URL(process.env.DATABASE_URL!).pathname!=='/anban_test_'+runId)
  throw Error('Use isolated integration tests');
const db=new PrismaClient();
const redis=new Redis(process.env.REDIS_URL!);
const origin='https://api.example.org';
const service=UpdateService.connect(db,redis,origin);
const check=(version:number)=>service.check({...scope,version_code:String(version)});
const verify=vi.fn(async()=>{});
const manager=new ReleaseManager(db,origin,verify);
const author={actor:'integration',reason:'验证发布'};
const apk={version_code:3,version_name:'1.1.1',notes:['新版本'],size_bytes:12,
 sha256:'a'.repeat(64),signer_sha256:'b'.repeat(64)};
afterAll(async()=>{redis.disconnect();await db.$disconnect();});

it('starts disabled, stages idempotently and atomically changes the direct channel',async()=>{
 expect((await check(1)).status).toBe('disabled');
 expect((await manager.list()).policy.revision).toBe(0);
 await manager.stage(apk,author);
 await manager.stage(apk,author);
 await expect(manager.stage({...apk,sha256:'c'.repeat(64)},author)).rejects.toThrow();
 await expect(manager.stage({...apk,version_code:5},{...author,reason:' '})).rejects.toThrow();
 expect((await manager.list()).releases).toHaveLength(1);
 expect((await check(1)).status).toBe('disabled');
 const publish={action:'publish',code:3,min:2,revision:0} as const;
 await expect(manager.change({...publish,min:4},author)).rejects.toThrow();
 verify.mockRejectedValueOnce(Error('坏包'));
 await expect(manager.change(publish,author)).rejects.toThrow('坏包');
 expect((await manager.list()).policy.revision).toBe(0);
 await manager.change(publish,author);
 expect((await Promise.all([1,2,3,4].map(check))).map(p=>p.status)).toEqual(['required','optional','current','current']);
 expect((await check(2)).release?.download_url).toBe(origin+'/releases/android/3/anban-3.apk');
 await expect(manager.change(publish,author)).rejects.toThrow(/revision/);
 const results=await Promise.allSettled([3,1].map(min=>manager.change({action:'set-min',min,revision:1},author)));
 expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 await manager.change({action:'pause',revision:2},author);
 expect((await check(1)).status).toBe('disabled');
 verify.mockRejectedValueOnce(Error('已撤回'));
 await expect(manager.change({action:'resume',revision:3},author)).rejects.toThrow('已撤回');
 expect((await check(1)).status).toBe('disabled');
 await manager.change({action:'resume',revision:3},author);
 expect((await check(1)).status).not.toBe('disabled');
 await manager.stage({...apk,version_code:2},author);
 await expect(manager.change({...publish,code:2,revision:4},author)).rejects.toThrow();
 expect((await manager.list()).policy).toMatchObject({revision:4,active_code:3,enabled:true});
 const logs=await db.app_release_audit.findMany({where:scope,orderBy:{id:'asc'}});
 expect(logs.map(x=>x.action)).toEqual(['stage','publish','set-min','pause','resume','stage']);
 expect(logs.every(x=>x.actor===author.actor && x.reason===author.reason)).toBe(true);
});
it('enforces Redis limits by client',async()=>{
 for(let i=0;i<60;i++)expect(await service.retryAfter('test1')).toBe(0);
 expect(await service.retryAfter('test1')).toBeGreaterThan(0);
 expect(await service.retryAfter('test2')).toBe(0);
});
