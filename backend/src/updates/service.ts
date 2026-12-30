import {Controller,Get,Inject,Query,Req,Res} from '@nestjs/common';
import type {Request,Response} from 'express';
import type {PrismaClient} from '@prisma/client';
import type Redis from 'ioredis';
import {isIP} from 'node:net';
import {ApiError} from '../auth/store';
import {Policy,key,query,response} from './policy';

export function clientAddress(remote:string,forwarded:string|undefined,trusted:string|undefined){
  const peer=remote.replace(/^::ffff:(?=\d+\.)/i,'');
  return trusted && trusted===peer && forwarded && isIP(forwarded) ? forwarded : peer;
}

export function loadPolicy(db:PrismaClient){
  // Prisma can issue multiple SELECTs for include. Pin them to one consistent snapshot.
  return db.$transaction(tx=>tx.app_update_policy.findUniqueOrThrow({
    where:key,include:{active:true},
  }),{isolationLevel:'RepeatableRead'});
}

export class UpdateService {
  constructor(
    private readonly load:()=>Promise<Policy>,
    readonly retryAfter:(ip:string)=>Promise<number>,
    private readonly origin:string,
  ){}
  static connect(db:PrismaClient,redis:Redis,origin:string){
    return new UpdateService(()=>loadPolicy(db),async ip=>{
      const ttl=await redis.eval(`
        local n=redis.call('INCR',KEYS[1])
        if n==1 then redis.call('EXPIRE',KEYS[1],60) end
        if n>60 then return math.max(1,redis.call('TTL',KEYS[1])) end
        return 0`,1,'anban:version-rate:'+ip);
      return Number(ttl);
    },origin);
  }
  async check(input:unknown){
    const {version_code}=query.parse(input);
    // A malformed persisted manifest is a server fault, not a client validation error.
    try{return response(await this.load(),version_code,this.origin);}
    catch{throw new ApiError(500,90008,'版本服务暂不可用');}
  }
}

@Controller('app')
export class UpdateController {
  constructor(@Inject(UpdateService) private readonly updates:UpdateService){}
  @Get('version')
  async version(@Query() input:unknown,@Req() req:Request,@Res({passthrough:true}) res:Response){
    const ip=clientAddress(req.socket.remoteAddress ?? 'unknown',req.get('X-Forwarded-For'),
      process.env.ANDROID_UPDATE_PROXY_IP);
    const retry=await this.updates.retryAfter(ip);
    if(retry>0){
      res.setHeader('Retry-After',String(retry));
      throw new ApiError(429,90007,'请求过于频繁');
    }
    return this.updates.check(input);
  }
}
