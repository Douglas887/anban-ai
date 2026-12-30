import {z} from 'zod';
import type {Prisma} from '@prisma/client';

export const scope = {platform:'android', channel:'direct'} as const;
export const key = {platform_channel:scope};
export const code = z.number().int().positive().max(2147483647);
export const decimal = z.string().regex(/^[0-9]+$/).transform(Number).pipe(code);
export const revision = z.string().regex(/^[0-9]+$/).transform(Number).pipe(code.or(z.literal(0)));
export const query = z.strictObject({
  platform:z.literal(scope.platform), channel:z.literal(scope.channel), version_code:decimal,
});
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const manifest = z.strictObject({
  version_code:code, version_name:z.string().trim().min(1).max(128),
  notes:z.array(z.string().trim().min(1).max(512)).min(1).max(60),
  size_bytes:z.number().int().positive(), sha256:digest, signer_sha256:digest,
});
export type Manifest = z.infer<typeof manifest>;
export type Policy = Prisma.app_update_policyGetPayload<{include:{active:true}}>;
export const artifactPath = (n:number)=>'/releases/android/'+n+'/anban-'+n+'.apk';

export function releaseUrl(origin:string,n:number){
  if (!/^https:\/\/[^/?#@\\\s]+\/?$/.test(origin)) throw Error('需要配置 HTTPS 更新源站');
  return new URL(origin).origin + artifactPath(n);
}
export function readOrigin(env:NodeJS.ProcessEnv){
  const origin=env.ANDROID_UPDATE_ORIGIN || env.PUBLIC_API_URL?.replace(/\/api\/v1\/?$/, '');
  return origin ?? '';
}
export function readManifest(row:NonNullable<Policy['active']>):Manifest{
  const {version_code,version_name,notes,size_bytes,sha256,signer_sha256}=row;
  if(row.platform!==scope.platform || row.channel!==scope.channel || row.artifact_path!==artifactPath(version_code))
    throw Error('版本记录与渠道或下载路径不一致');
  return manifest.parse({version_code,version_name,notes,size_bytes:Number(size_bytes),sha256,signer_sha256});
}
export function target(policy:Policy){
  const row=policy.active, min=policy.min_supported_code;
  if(!row || row.version_code!==policy.active_code || !row.published_at || !min || min<1 || min>row.version_code)
    throw Error('更新策略损坏');
  return {release:readManifest(row),minimum:min,published:row.published_at.toISOString()};
}
export function response(policy:Policy,installed:number,origin:string){
  if(!policy.enabled) return {status:'disabled',min_supported_code:null,release:null};
  const {release,minimum,published}=target(policy);
  const {version_code,version_name,notes,size_bytes,sha256}=release;
  const download_url=releaseUrl(origin,version_code);
  if(installed>=version_code) return {status:'current',min_supported_code:minimum,release:null};
  return {
    status:installed<minimum?'required':'optional',min_supported_code:minimum,
    release:{version_code,version_name,notes,size_bytes,sha256,download_url,published_at:published},
  };
}
