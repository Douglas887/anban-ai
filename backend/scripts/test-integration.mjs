import { execFileSync, spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
const runId=randomUUID().replaceAll('-','');
const database='anban_test_'+runId;
const mysqlName='anban-test-mysql-'+runId, redisName='anban-test-redis-'+runId;
const mysqlPassword=randomBytes(24).toString('hex'), redisPassword=randomBytes(24).toString('hex');
const created=[];
const docker=(...args)=>{
 try{return execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:300000}).trim();}
 catch{throw Error('Docker '+args[0]+' failed; check the engine or official image availability');}
};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const cli=(path,args,env)=>new Promise((resolve,reject)=>{
 const child=spawn(process.execPath,[path,...args],{env,stdio:'inherit'});
 child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error('Child verification failed')));
});
try{
 for(const image of ['mysql:8.0','redis:7-alpine']){console.log('Preparing isolated service image:',image);docker('pull',image);}
 docker('run','--rm','-d','--name',mysqlName,'-e','MYSQL_ROOT_PASSWORD='+mysqlPassword,'-e','MYSQL_DATABASE='+database,'-p','127.0.0.1::3306','mysql:8.0');created.push(mysqlName);
 docker('run','--rm','-d','--name',redisName,'-p','127.0.0.1::6379','redis:7-alpine','redis-server','--save','','--appendonly','no','--requirepass',redisPassword);created.push(redisName);
 const port=(name,containerPort)=>JSON.parse(docker('inspect','--format','{{json .NetworkSettings.Ports}}',name))[containerPort+'/tcp'][0].HostPort;
 const databaseUrl='mysql://root:'+mysqlPassword+'@127.0.0.1:'+port(mysqlName,3306)+'/'+database;
 const redisUrl='redis://:'+redisPassword+'@127.0.0.1:'+port(redisName,6379)+'/0';
 const env={...process.env,DATABASE_URL:databaseUrl,REDIS_URL:redisUrl,JWT_SECRET:randomBytes(48).toString('hex'),ANBAN_ISOLATED_TEST:runId,ANBAN_TEST_REDIS_CONTAINER:redisName,ANBAN_TEST_MYSQL_CONTAINER:mysqlName};
 const db=new PrismaClient({datasources:{db:{url:databaseUrl}}});
 const redis=new Redis(redisUrl,{lazyConnect:true,maxRetriesPerRequest:1,retryStrategy:()=>null});redis.on('error',()=>{});
 try{
  let ready=false;
  for(let i=0;i<60;i++){try{await db.$queryRaw`SELECT 1`;ready=true;break;}catch{await sleep(1000);}}
  if(!ready)throw new Error('Isolated MySQL did not become ready');
  await redis.connect();await redis.ping();
 }finally{await db.$disconnect();redis.disconnect();}
 console.log('Isolated MySQL and Redis ready; applying migration twice to verify repeatability');
 for(let i=0;i<2;i++)await cli('node_modules/prisma/build/index.js',['migrate','deploy'],env);
 await cli('node_modules/prisma/build/index.js',['migrate','diff','--from-schema-datasource','prisma/schema.prisma','--to-schema-datamodel','prisma/schema.prisma','--exit-code'],env);
 await cli('node_modules/vitest/vitest.mjs',['run','--config','vitest.integration.config.mts'],env);
}catch(error){console.error('Isolated integration verification failed:',error instanceof Error?error.message:'unknown error');process.exitCode=1;}
finally{
 for(const name of created.reverse()){
  if(!name.endsWith(runId)||!name.startsWith('anban-test-'))throw new Error('Refusing unsafe container cleanup');
  try{docker('rm','-f','-v',name);console.log('Removed isolated service:',name.split('-').slice(0,3).join('-'));}
  catch{console.error('Could not remove isolated service:',name);process.exitCode=1;}
 }
}
