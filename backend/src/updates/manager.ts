import type {PrismaClient,app_update_policy} from '@prisma/client';
import {z} from 'zod';
import {artifactPath,code,key,manifest,readManifest,releaseUrl,scope,target} from './policy';
import {verifyArtifact} from './artifact';
import {loadPolicy} from './service';

const operator=z.strictObject({
  actor:z.string().trim().min(1).max(128),
  reason:z.string().trim().min(1).max(512),
});
type Operator=z.infer<typeof operator>;
const revision=z.number().int().nonnegative().max(2147483646);
const change=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('publish'),code,min:code,revision}),
  z.strictObject({action:z.literal('set-min'),min:code,revision}),
  z.strictObject({action:z.literal('pause'),revision}),
  z.strictObject({action:z.literal('resume'),revision}),
]);
const state=({active_code,min_supported_code,revision,enabled}:app_update_policy)=>
  ({active_code,min_supported_code,revision,enabled});
const conflict=()=>Error('revision 已变化，请重新执行 list');
const byCode=(version_code:number)=>({platform_channel_version_code:{...scope,version_code}});

export class ReleaseManager {
  constructor(private db:PrismaClient,private origin:string,private verify=verifyArtifact){}

  async list(){
    return this.db.$transaction(async tx=>{
      const policy=await tx.app_update_policy.findUniqueOrThrow({where:key});
      const rows=await tx.app_release.findMany({where:scope,orderBy:{version_code:'desc'}});
      return {policy:state(policy),releases:rows.map(row=>({
        ...readManifest(row),created_at:row.created_at,published_at:row.published_at,artifact_path:row.artifact_path,
      }))};
    },{isolationLevel:'RepeatableRead'});
  }

  async stage(input:unknown,identity:Operator){
    const data=manifest.parse(input),who=operator.parse(identity);
    return this.db.$transaction(async tx=>{
      // Serialize registrations for this channel; identical retries produce no extra audit row.
      await tx.$queryRaw`SELECT revision FROM app_update_policy WHERE platform=${scope.platform} AND channel=${scope.channel} FOR UPDATE`;
      const policy=await tx.app_update_policy.findUniqueOrThrow({where:key});
      const old=await tx.app_release.findUnique({where:byCode(data.version_code)});
      if(old){
        if(JSON.stringify(readManifest(old))!==JSON.stringify(data)) throw Error('该版本号已登记不同内容');
        return {created:false,version_code:data.version_code};
      }
      const artifact_path=artifactPath(data.version_code);
      await tx.app_release.create({data:{...scope,...data,artifact_path}});
      await tx.app_release_audit.create({data:{...scope,...who,action:'stage',revision:policy.revision,
        before_state:{},after_state:{...data,artifact_path}}});
      return {created:true,version_code:data.version_code};
    });
  }

  async change(input:z.infer<typeof change>,identity:Operator){
    const op=change.parse(input),who=operator.parse(identity);
    const policy=await loadPolicy(this.db);
    if(policy.revision!==op.revision) throw conflict();
    const before=state(policy),after={...before,revision:before.revision+1};
    if(op.action==='publish'){
      if(op.min>op.code) throw Error('最低版本不能高于目标版本');
      const row=await this.db.app_release.findUnique({where:byCode(op.code)});
      if(!row) throw Error('请先登记目标版本');
      const highest=await this.db.app_release.findFirst({
        where:{...scope,published_at:{not:null}},orderBy:{version_code:'desc'},
      });
      if(highest && op.code<=highest.version_code) throw Error('版本号必须高于历史已发布版本');
      if(highest && highest.signer_sha256!==row.signer_sha256) throw Error('签名证书与已发布版本不一致');
      await this.verify(releaseUrl(this.origin,op.code),readManifest(row));
      after.active_code=op.code;
      after.min_supported_code=op.min;
      after.enabled=true;
    }else if(op.action==='pause'){
      if(!policy.enabled) throw Error('当前未启用更新');
      after.enabled=false;
    }else{
      const {release,minimum}=target(policy);
      if(op.action==='resume'){
        if(policy.enabled) throw Error('更新已经启用');
        after.enabled=true;
      }else{
        if(op.min>release.version_code) throw Error('最低版本不能高于目标版本');
        after.min_supported_code=op.min;
      }
      if(op.action==='resume'||op.min>minimum)
        await this.verify(releaseUrl(this.origin,release.version_code),release);
    }

    // No network I/O under lock. Every writer must win this revision before changing history.
    return this.db.$transaction(async tx=>{
      const updated=await tx.app_update_policy.updateMany({where:{...scope,revision:before.revision},data:after});
      if(updated.count!==1) throw conflict();
      if(op.action==='publish'){
        const published=await tx.app_release.updateMany({
          where:{...scope,version_code:op.code,published_at:null},data:{published_at:new Date()},
        });
        if(published.count!==1) throw conflict();
      }
      await tx.app_release_audit.create({data:{...scope,...who,action:op.action,revision:after.revision,
        before_state:before,after_state:after}});
      return after;
    });
  }
}
