import {describe,it,expect} from 'vitest';
import {entrySchema,resolutionSchema,pageSchema} from '../src/memory/schemas';
describe('API07 input boundaries',()=>{
 it('trims text and rejects empty or overlong content',()=>{expect(entrySchema.parse({category:' 偏好 ',content:' 茶 '})).toEqual({category:'偏好',content:'茶'});for(const entry of [{category:' ',content:'x'},{category:'x',content:' '},{category:'x'.repeat(41),content:'x'},{category:'x',content:'x'.repeat(2001)}])expect(entrySchema.safeParse(entry).success).toBe(false);});
 it('rejects malformed timestamps and incomplete merges',()=>{expect(entrySchema.safeParse({category:'x',content:'x',valid_until:'tomorrow'}).success).toBe(false);expect(resolutionSchema.safeParse({choice:'merge',version:1}).success).toBe(false);expect(resolutionSchema.safeParse({choice:'merge',version:1,merged_content:' '}).success).toBe(false);});
 it('bounds pagination',()=>{expect(pageSchema.parse({})).toEqual({page:1,page_size:20});expect(pageSchema.safeParse({page_size:'101'}).success).toBe(false);expect(pageSchema.parse({page:'2',page_size:'100'})).toEqual({page:2,page_size:100});});
});
