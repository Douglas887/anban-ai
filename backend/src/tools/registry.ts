import {z} from 'zod';
import {definitions} from './definitions';
// Zod explicitly does not support dependentRequired. Enforce the only such
// contract condition (paired quiet times) without discarding it at runtime.
export const registry=new Map(definitions.map(d=>{
 const schema=JSON.parse(JSON.stringify(d.input_schema));delete schema.dependentRequired;
 let input:z.ZodType=z.fromJSONSchema(schema);
 if(d.name==='preview_care_settings')input=input.refine((v:any)=>(v.quiet_start===undefined)===(v.quiet_end===undefined));
 return [d.name,{...d,input,output:z.fromJSONSchema(d.output_schema as any),implemented:true}];
}));
export const availableTools=[...registry.values()].filter(t=>t.implemented);
export function info(t:(typeof availableTools)[number]){return {name:t.name,description:t.description,input_schema:t.input_schema,output_schema:t.output_schema};}
