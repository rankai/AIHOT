import {Readable} from 'node:stream';
import {z} from 'zod';
import type {FastifyReply,FastifyRequest} from 'fastify';
import {imageResource,videoResource} from '@aihot/backend/content/presentation';
import {produceImage} from '@aihot/backend/media/images';
import {guardedStream} from '@aihot/backend/lib/http-fetch';
import {AccountError} from '@aihot/backend/users/accounts';

export const mediaRouteOptions={
 onRequest:async(_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},
 onSend:async(_req:FastifyRequest,reply:FastifyReply,payload:unknown)=>{reply.header('Cache-Control','private, no-store');return payload;},
};
type MediaRow={content_kind:unknown;media:unknown};
function missing():never{throw new AccountError(404,'not_found','媒体不存在');}
export async function sendContentImage(req:FastifyRequest,reply:FastifyReply,row:MediaRow){
 const index=z.coerce.number().int().min(0).max(1000).parse((req.params as {index:string}).index);
 const q=z.object({mode:z.enum(['thumb','full']).default('thumb'),part:z.enum(['image','poster']).default('image')}).strict().parse(req.query);
 const url=imageResource(row.content_kind,row.media,index,q.part);if(!url)missing();
 const image=await produceImage(url,q.mode);
 return reply.header('X-Content-Type-Options','nosniff').header('Content-Security-Policy',"default-src 'none'; sandbox").type(image.type).send(image.body);
}
function rangeValue(raw:unknown):string|undefined {
 if(raw===undefined)return undefined;
 if(typeof raw!=='string')throw new AccountError(416,'invalid_range','不支持该播放范围');
 const match=/^bytes=(\d*)-(\d*)$/.exec(raw);
 if(!match||(!match[1]&&!match[2])||[match[1],match[2]].some(v=>v&&!Number.isSafeInteger(Number(v)))||(match[1]&&match[2]&&Number(match[1])>Number(match[2]))||(!match[1]&&Number(match[2])===0))throw new AccountError(416,'invalid_range','不支持该播放范围');
 return raw;
}
/** Authorization is completed by the owning read model before opening this stream. */
export async function sendContentVideo(req:FastifyRequest,reply:FastifyReply,row:MediaRow){
 z.object({}).strict().parse(req.query);
 const url=videoResource(row.content_kind,row.media);if(!url)missing();
 const range=rangeValue(req.headers.range),headers:Record<string,string>={accept:'video/mp4,video/webm,video/ogg','accept-encoding':'identity'};
 if(range)headers.range=range;
 const ifRange=req.headers['if-range'];
 if(ifRange!==undefined){
  if(typeof ifRange!=='string'||ifRange.length>200||(!/^"[\x21\x23-\x7e]*"$/.test(ifRange)&&!/^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(ifRange)))throw new AccountError(400,'invalid_request','无效播放条件');
  if(range)headers['if-range']=ifRange;
 }
 const controller=new AbortController(),abort=()=>controller.abort();
 req.raw.once('aborted',abort);reply.raw.once('close',abort);
 const cleanup=()=>{req.raw.removeListener('aborted',abort);reply.raw.removeListener('close',abort);};
 try{
  const upstream=await guardedStream(url,{method:req.method==='HEAD'?'HEAD':'GET',headers,signal:controller.signal});
  const reject=():never=>{upstream.cancel();upstream.body?.destroy();throw new AccountError(502,'media_unavailable','视频暂时不可播放，请查看原文');};
  const type=(upstream.headers.get('content-type')??'').split(';')[0]!.trim().toLowerCase();
  const contentRange=upstream.headers.get('content-range');
  if(upstream.status===416){
   if(!contentRange||!/^bytes \*\/\d+$/.test(contentRange))reject();
   upstream.cancel();upstream.body?.destroy();cleanup();
   return reply.code(416).header('Content-Range',contentRange).send();
  }
  if(![200,206].includes(upstream.status)||!['video/mp4','video/webm','video/ogg'].includes(type)||!['identity',null].includes(upstream.headers.get('content-encoding')))reject();
  if(upstream.status===206){
   const m=contentRange&&/^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
   if(!range||!m||!m.slice(1).every(v=>Number.isSafeInteger(Number(v)))||Number(m[1])>Number(m[2])||Number(m[2])>=Number(m[3])||Number(m[3])>128*1024*1024)reject();
   const length=upstream.headers.get('content-length');if(length&&Number(length)!==Number(m![2])-Number(m![1])+1)reject();
   reply.header('Content-Range',contentRange!);
  }
  for(const key of ['content-length','etag','last-modified']){const value=upstream.headers.get(key);if(value)reply.header(key,value);}
  if(upstream.headers.get('accept-ranges')==='bytes')reply.header('Accept-Ranges','bytes');
  reply.code(upstream.status).header('X-Content-Type-Options','nosniff').type(type);
  if(!upstream.body){upstream.cancel();cleanup();return reply.send(Readable.from([]));}
  upstream.body.once('close',cleanup);
  return reply.send(upstream.body);
 }catch(error){abort();cleanup();throw error;}
}
