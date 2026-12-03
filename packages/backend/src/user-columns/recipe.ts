import {z} from 'zod';
/** Explicit list recipes only: no provider fallback or inferred account aliases. */
export const ColumnOperationId=z.enum(['QEQLCKD6','QSL2ZSXM','XN3ULENA','8IQD0BJC']);
export type ColumnOperationId=z.infer<typeof ColumnOperationId>;
export function columnOperationId(value:unknown):ColumnOperationId{return ColumnOperationId.parse(value===undefined?'QEQLCKD6':value);}
export function recipePlatform(op:ColumnOperationId){return op==='XN3ULENA'?'xiaohongshu':op==='8IQD0BJC'?'wechat':'douyin';}
export function defaultRecipe(platform:string):ColumnOperationId{return platform==='xiaohongshu'?'XN3ULENA':platform==='wechat'?'8IQD0BJC':'QEQLCKD6';}
