import {createHash} from 'node:crypto';
import type {Manifest} from './policy';

// Fetch the public artifact exactly as Android does, outside the database transaction.
export async function verifyArtifact(url:string, expected:Manifest, get:typeof fetch=fetch){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),120_000);
  try{
    const r=await get(url,{redirect:'error',signal:controller.signal,
      headers:{'Accept-Encoding':'identity','Cache-Control':'no-cache'}});
    if(r.status!==200 || !r.body) throw Error('下载失败');
    const length=r.headers.get('content-length');
    if(length!==null && Number(length)!==expected.size_bytes) throw Error('大小错误');
    const hash=createHash('sha256');
    let size=0;
    const reader=r.body.getReader();
    for(;;){
      const chunk=await reader.read();
      if(chunk.done) break;
      size+=chunk.value.byteLength;
      if(size>expected.size_bytes) throw Error('包过大');
      hash.update(chunk.value);
    }
    if(size!==expected.size_bytes || hash.digest('hex')!==expected.sha256) throw Error('校验失败');
  }catch{
    throw Error('APK 下载或校验失败，请检查 HTTPS、文件大小及 SHA-256');
  }finally{
    clearTimeout(timer);
    controller.abort();
  }
}
