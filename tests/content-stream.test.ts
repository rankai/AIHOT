import './setup.ts';
import assert from 'node:assert/strict';
import {test,before,after} from 'node:test';
import {createServer,get} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import Fastify from 'fastify';
import {getGlobalDispatcher} from 'undici';
import {guardedStream,guardedFetch,guardedDownload} from '@aihot/backend/lib/http-fetch';
import {config} from '@aihot/backend/config';
import {mediaRouteOptions,sendContentVideo} from '../apps/api/src/routes/content-media.ts';
import {accountProblem} from '../apps/api/src/user-handler.ts';
let hits=0,cancelled=0;const requests:Array<{method:string;range?:string;cookie?:string;authorization?:string}>=[];
const bytes=Buffer.from('0123456789abcdef');
const server=createServer((req,res)=>{
 hits++;requests.push({method:req.method!,range:req.headers.range,cookie:req.headers.cookie,authorization:req.headers.authorization});
 if(req.url?.startsWith('/redirect')){res.writeHead(302,{location:'/video'});res.end();return;}
 if(req.url==='/blocked-redirect'){config.allowPrivateNetworkFetch=false;res.writeHead(302,{location:'http://127.0.0.2:12345/secret'});res.end();return;}
 if(req.url==='/credential'){res.writeHead(302,{location:'http://user:pass@127.0.0.1:'+address().port+'/video'});res.end();return;}
 if(req.url?.startsWith('/loop/')){setTimeout(()=>{res.writeHead(302,{location:'/loop/'+(Number(req.url!.split('/').at(-1))+1)});res.end();},30);return;}
 if(req.url==='/bad'){res.writeHead(200,{'content-type':'text/html'});res.end('<p>not video</p>');return;}
 if(req.url==='/hls'){res.writeHead(200,{'content-type':'application/vnd.apple.mpegurl'});res.end('#EXTM3U');return;}
 if(req.url==='/large'){res.writeHead(200,{'content-type':'video/mp4','content-length':129*1024*1024});res.end();return;}
 if(req.url==='/endless'){res.writeHead(200,{'content-type':'video/mp4'});const timer=setInterval(()=>res.write(Buffer.alloc(1024)),10);res.on('close',()=>{clearInterval(timer);cancelled++;});return;}
 const range=req.headers.range;if(range){const match=/^bytes=(\d*)-(\d*)$/.exec(range);const start=match?.[1]?Number(match[1]):Math.max(0,16-Number(match?.[2]??16)),end=match?.[1]?Math.min(Number(match?.[2]||15),15):15;if(start>=16){res.writeHead(416,{'content-range':'bytes */16'});res.end();return;}res.writeHead(206,{'content-type':'video/mp4','content-range':`bytes ${start}-${end}/16`,'content-length':end-start+1,'accept-ranges':'bytes'});res.end(req.method==='HEAD'?undefined:bytes.subarray(start,end+1));return;}
 res.writeHead(200,{'content-type':'video/mp4','content-length':bytes.length,'accept-ranges':'bytes'});res.end(req.method==='HEAD'?undefined:bytes);
});
function address(){return server.address() as {port:number};}
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=`http://127.0.0.1:${address().port}`;
const app=Fastify();
app.get('/video/:variant',mediaRouteOptions,async(req,reply)=>{try{return await sendContentVideo(req,reply,{content_kind:'video',media:[{kind:'video',confirmed:true,url:base+'/'+(req.params as {variant:string}).variant}]});}catch(error){return accountProblem(error,req,reply);}});
const previousAllowPrivateNetworkFetch=config.allowPrivateNetworkFetch;
before(()=>{config.allowPrivateNetworkFetch=true;});
after(async()=>{
 config.allowPrivateNetworkFetch=previousAllowPrivateNetworkFetch;
 await app.close();await getGlobalDispatcher().close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));const {closeDb}=await import('@aihot/backend/db');await closeDb();});
const consume=async(stream:Awaited<ReturnType<typeof guardedStream>>)=>{const chunks:Buffer[]=[];if(stream.body)for await(const b of stream.body)chunks.push(b);return Buffer.concat(chunks);};

test('video route streams GET/HEAD/Range/416 and never forwards reader credentials',async()=>{
 const all=await app.inject({url:'/video/video',headers:{cookie:'never-forward',authorization:'never-forward'}});assert.equal(all.statusCode,200);assert.deepEqual(all.rawPayload,bytes);assert.equal(all.headers['cache-control'],'private, no-store');
 const part=await app.inject({url:'/video/video',headers:{range:'bytes=3-6'}});assert.equal(part.statusCode,206);assert.equal(part.body,'3456');assert.equal(part.headers['content-range'],'bytes 3-6/16');
 const suffix=await app.inject({url:'/video/video',headers:{range:'bytes=-3'}});assert.equal(suffix.statusCode,206);assert.equal(suffix.body,'def');
 const open=await app.inject({url:'/video/video',headers:{range:'bytes=13-'}});assert.equal(open.statusCode,206);assert.equal(open.body,'def');
 const head=await app.inject({method:'HEAD',url:'/video/video'});assert.equal(head.statusCode,200);assert.equal(head.body,'');assert.equal(head.headers['content-length'],'16');
 const no=await app.inject({url:'/video/video',headers:{range:'bytes=99-'}});assert.equal(no.statusCode,416);assert.equal(no.headers['content-range'],'bytes */16');
 const count=hits;const multi=await app.inject({url:'/video/video',headers:{range:'bytes=0-1,3-4'}});assert.equal(multi.statusCode,416);assert.equal(hits,count);
 assert.ok(requests.every(r=>r.cookie===undefined&&r.authorization===undefined));
 for(const variant of ['bad','hls','large','credential']){const r=await app.inject('/video/'+variant);assert.ok(r.statusCode>=400,variant);assert.equal(r.headers['cache-control'],'private, no-store');assert.ok(!r.body.includes(base));}
});

test('streaming byte cap and consumer abort stop upstream, including headerless bodies',async()=>{
 const start=cancelled;
 const capped=await guardedStream(base+'/endless',{method:'GET',maxBytes:2048});await assert.rejects(consume(capped),{reason:'too_large'});
 const controller=new AbortController(),stream=await guardedStream(base+'/endless',{method:'GET',signal:controller.signal});
 const reading=(async()=>{for await(const chunk of stream.body!){assert.ok(chunk.length);controller.abort();}})();await assert.rejects(reading);
 for(let i=0;i<50&&cancelled<start+2;i++)await new Promise(r=>setTimeout(r,10));assert.equal(cancelled,start+2);
});

test('buffer, download and stream retain guarded redirects and one deadline',async()=>{
 assert.deepEqual((await guardedFetch(base+'/redirect')).body,bytes);
 assert.deepEqual(await consume(await guardedStream(base+'/redirect',{method:'GET'})),bytes);
 const dir=await mkdtemp(path.join(tmpdir(),'media-download-'));
 try{const file=path.join(dir,'sample');const result=await guardedDownload(base+'/redirect',file,{maxBytes:100});assert.equal(result.transferredBytes,16);assert.deepEqual(await readFile(file),bytes);await assert.rejects(guardedDownload(base+'/video',path.join(dir,'too-large'),{maxBytes:4}),{reason:'too_large'});}finally{await rm(dir,{recursive:true,force:true});}
 for(const execute of [()=>guardedFetch(base+'/loop/0',{timeoutMs:70}),()=>guardedStream(base+'/loop/0',{method:'GET',timeoutMs:70})])await assert.rejects(execute(),{name:'TimeoutError'});
 try{await assert.rejects(guardedStream(base+'/blocked-redirect',{method:'GET'}),/Blocked/);}finally{config.allowPrivateNetworkFetch=true;}
 const before=hits;config.allowPrivateNetworkFetch=false;
 try{await assert.rejects(guardedFetch(base+'/video'),/Blocked/);await assert.rejects(guardedStream(base+'/video',{method:'GET'}),/Blocked/);assert.equal(hits,before);}finally{config.allowPrivateNetworkFetch=true;}
});


test('actual reader socket disconnect aborts API-to-upstream video transfer',async()=>{
 await app.listen({port:0,host:'127.0.0.1'});
 const local=app.server.address() as {port:number},before=cancelled;
 await new Promise<void>((resolve,reject)=>{
  const request=get(`http://127.0.0.1:${local.port}/video/endless`,res=>{
   res.once('data',()=>{res.destroy();request.destroy();resolve();});res.once('error',reject);
  });request.once('error',reject);
 });
 for(let i=0;i<100&&cancelled===before;i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(cancelled,before+1);
});
