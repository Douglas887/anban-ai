import {activity_templates} from '@prisma/client';
import {Filters} from './schemas';
export const categoryInterests:Record<string,string[]>={photography:['photography','摄影'],music:['music','音乐'],reading:['reading','阅读'],creative:['creative','writing','drawing','绘画','写作','创作']};
export const relatedCategories:Record<string,string[]>={photography:['creative'],creative:['photography','reading'],reading:['creative'],music:['creative']};
export function direction(category:string,interests:string[]){const matched=Object.keys(categoryInterests).filter(k=>categoryInterests[k].some(i=>interests.includes(i)));return matched.includes(category)?'familiar':matched.some(k=>relatedCategories[k]?.includes(category))?'related':'discovery';}
export function matches(t:activity_templates,f:Filters){const c=t.constraints as Record<string,unknown>;return (!f.available_minutes||t.duration_min<=f.available_minutes)&&(['location','intensity','social_mode','energy_level'] as const).every(k=>!f[k]||f[k]==='any'||c[k]===f[k]||c[k]==='any');}
export function templateView(t:activity_templates){return {id:t.id,category_id:t.category_id,title:t.title,duration_minutes:t.duration_min,instructions:t.instructions};}
