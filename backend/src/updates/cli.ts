import 'dotenv/config';
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {PrismaClient,Prisma} from '@prisma/client';
import {z} from 'zod';
import {ReleaseManager} from './manager';
import {decimal,revision,readOrigin} from './policy';

const help=`npm run release:android -- <操作>
  list
  stage --manifest <JSON文件> --reason <原因>
  publish --code <版本号> --min <最低版本> --revision <当前修订号> --reason <原因>
  set-min --min <最低版本> --revision <当前修订号> --reason <原因>
  pause | resume --revision <当前修订号> --reason <原因>
写操作要求受控环境注入 ANDROID_RELEASE_OPERATOR，发布前请先 list。`;
const reason=z.string().trim().min(1).max(512);
const args=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('list')}),
  z.strictObject({action:z.literal('stage'),manifest:z.string().min(1),reason}),
  z.strictObject({action:z.literal('publish'),code:decimal,min:decimal,revision,reason}),
  z.strictObject({action:z.literal('set-min'),min:decimal,revision,reason}),
  z.strictObject({action:z.literal('pause'),revision,reason}),
  z.strictObject({action:z.literal('resume'),revision,reason}),
]);

async function main(){
  const [action,...rest]=process.argv.slice(2);
  if(action==='--help'||action==='help'){console.log(help);return;}
  const str={type:'string',multiple:true} as const;
  const {values}=parseArgs({args:rest,options:{code:str,min:str,reason:str,revision:str,manifest:str}});
  const options:Record<string,string>={};
  for(const [name,entries] of Object.entries(values)){
    if(entries?.length!==1) throw Error('请勿重复传入参数');
    options[name]=entries[0];
  }
  const op=args.parse({action,...options});
  const db=new PrismaClient();
  try{
    const manager=new ReleaseManager(db,readOrigin(process.env));
    if(op.action==='list') return await manager.list();
    const actor=process.env.ANDROID_RELEASE_OPERATOR?.trim();
    if(!actor) throw Error('缺少可信发布身份 ANDROID_RELEASE_OPERATOR');
    const {reason,...command}=op;
    if(command.action==='stage'){
      const file=await readFile(command.manifest,'utf8');
      return await manager.stage(JSON.parse(file.replace(/^\uFEFF/,'')),{actor,reason});
    }
    return await manager.change(command,{actor,reason});
  }finally{await db.$disconnect();}
}
main().then(result=>{
  if(result) console.log(JSON.stringify(result,null,2));
}).catch(error=>{
  process.exitCode=1;
  if(error instanceof z.ZodError || error instanceof SyntaxError || error.code?.startsWith('ERR_PARSE_ARGS'))
    console.error('参数或清单无效。请检查字段、版本号和变更原因。\n'+help);
  else if(error instanceof Prisma.PrismaClientKnownRequestError || error.name?.startsWith('Prisma'))
    console.error('数据库操作失败，请检查数据库连接、迁移和版本状态。');
  else if(error.code) console.error('操作失败，请检查清单文件及权限。');
  else console.error(error.message);
});
