import type { ContentPresentation } from "./site.ts";
export interface UserColumn { id:string; name:string; platform:"douyin"|"xiaohongshu"|"wechat"; editVersion:number; accountCount:number }
export interface ColumnAccount { id:string; operationId:"QEQLCKD6"|"QSL2ZSXM"|"XN3ULENA"|"8IQD0BJC"; locatorKind:"accountId"|"authorUrl"|"secUserId"|"redId"|"userid"|"account"|"wxId"; locator:string; status:"waiting"|"updating"|"ready"|"unavailable"; lastSuccessAt:string|null }
export interface ColumnItem { content:ContentPresentation; id:string; accountId:string; accountLabel:string; title:string; excerpt:string|null; originalUrl:string; publishedAt:string|null }
export interface ColumnItems { items:ColumnItem[]; nextCursor:string|null }
export interface ColumnsPage { columns:UserColumn[]; enabled:boolean; configured:boolean }
