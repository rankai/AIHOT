import './setup.ts';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import sharp from 'sharp';
import {sql,closeDb} from '@aihot/backend/db';
import {config} from '@aihot/backend/config';
import {sha256} from '@aihot/backend/lib/ids';
import {listItems} from '@aihot/backend/user-columns/store';
import {mergeMedia} from '@aihot/backend/content/media';
import {contentPresentation,videoResource} from '@aihot/backend/content/presentation';
import {assertConfiguredTestDatabase} from './setup.ts';
import {upsertMaterial} from '@aihot/backend/content/materials';
import {publishArticle} from '@aihot/backend/publication/publish';
import {loadPool} from '@aihot/backend/publication/pool';
import {buildApp} from '../apps/api/src/app.ts';
let hits=0;
const png=await sharp({create:{width:800,height:400,channels:3,background:'#176b75'}}).png().toBuffer();
const server=createServer((req,res)=>{hits++;if(req.url?.endsWith('/video')){res.writeHead(200,{'content-type':'video/mp4','content-length':4});res.end(req.method==='HEAD'?undefined:'test');return;}res.writeHead(200,{'content-type':'image/png'});res.end(png);});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const upstream=`http://127.0.0.1:${(server.address() as {port:number}).port}/image`;
const app=await buildApp();
const previousAllowPrivateNetworkFetch=config.allowPrivateNetworkFetch;
before(()=>{config.allowPrivateNetworkFetch=true;});
after(async()=>{
 config.allowPrivateNetworkFetch=previousAllowPrivateNetworkFetch;
 await app.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await closeDb();});

test('private image DTO and GET/HEAD check current owner and relationship before cache or upstream',async()=>{
 const [db]=await sql`SELECT current_database() AS name,inet_server_port() AS port`;assertConfiguredTestDatabase(db!.name,db!.port);
 const users:number[]=[],tokens:string[]=[],columns:string[]=[];
 for(let i=0;i<2;i++){
  const [u]=await sql`INSERT INTO site_users(username,display_name,password_hash) VALUES(${randomUUID().replaceAll('-','').slice(0,30)},'图片测试','unused') RETURNING id`;users.push(u!.id);
  const token=randomBytes(32).toString('base64url');tokens.push(token);
  await sql`INSERT INTO site_sessions(id_hash,user_id,csrf_token,expires_at) VALUES(${sha256(token)},${u!.id},'synthetic',now()+interval '1 hour')`;
  const [c]=await sql`INSERT INTO user_columns(owner_user_id,platform,name,creation_key,input_hash) VALUES(${u!.id},'xiaohongshu','图片栏目',${randomUUID()},'synthetic') RETURNING id`;columns.push(c!.id);
 }
 const [f]=await sql`INSERT INTO account_feeds(provider,platform,operation_id,locator_kind,normalized_locator,validated_config) VALUES('agentkey','xiaohongshu','XN3ULENA','userid',${randomUUID()},'{}') RETURNING id`;
 for(const c of columns)await sql`INSERT INTO user_column_accounts(column_id,feed_id,platform) VALUES(${c},${f!.id},'xiaohongshu')`;
 const [run]=await sql`INSERT INTO operation_runs(actor,command_key,provider,operation_key,contract_version,input,input_hash,status,step_key) VALUES('test',${randomUUID()},'local','test',1,'{}','synthetic','completed','done') RETURNING id`;
 const [receipt]=await sql`INSERT INTO receipts(logical_key,service,purpose,status) VALUES(${randomUUID()},'synthetic','fixture','completed') RETURNING id`;
 const [result]=await sql`INSERT INTO operation_results(run_id,step_version,item_key,kind,receipt_id) VALUES(${run!.id},1,'fixture','private_feed_page',${receipt!.id}) RETURNING id`;
 const key='xiaohongshu:note_id:'+randomUUID();
 const [item]=await sql`INSERT INTO account_feed_items(feed_id,material_identity_key,title,original_url,expires_at,content_hash,sampled_at,last_run_id,receipt_id,result_id,content_kind,media) VALUES(${f!.id},${key},'图片作品','https://example.invalid/item',now()+interval '1 day','synthetic',now(),${run!.id},${receipt!.id},${result!.id},'image',${sql.json([{kind:'image',url:upstream,width:800,height:400}])}) RETURNING id`;
 const page=await listItems(users[0]!,columns[0]!,{}),content=page.items[0]!.content;
 assert.equal(content.kind,'image');assert.equal(content.images.length,1);assert.ok(!JSON.stringify(page).includes(upstream));
 const path=content.images[0]!.url;
 const get=async(url:string,cookie:string,method:'GET'|'HEAD'='GET')=>app.inject({url,method,headers:{cookie}});
 for(const [cookie,status] of [['',401],[`aihot_user=${tokens[1]}`,404]] as const){const r=await get(path,cookie);assert.equal(r.statusCode,status,r.body);assert.equal(r.headers['cache-control'],'private, no-store');}
 assert.equal(hits,0);
 const own=await get(path,`aihot_user=${tokens[0]}`);assert.equal(own.statusCode,200,own.body);assert.match(own.headers['content-type'] as string,/image/);assert.equal(hits,1);
 const head=await get(path,`aihot_user=${tokens[0]}`,'HEAD');assert.equal(head.statusCode,200);assert.equal(head.body,'');assert.equal(hits,1);
 const large=await get(content.images[0]!.fullUrl!,`aihot_user=${tokens[0]}`);assert.equal(large.statusCode,200);assert.equal(hits,1);
 const bad=await get(path.replace(/\/0$/,'/9'),`aihot_user=${tokens[0]}`);assert.equal(bad.statusCode,404);
 await sql`DELETE FROM user_column_accounts WHERE column_id=${columns[0]!}`;
 assert.equal((await get(path,`aihot_user=${tokens[0]}`)).statusCode,404);assert.equal((await listItems(users[0]!,columns[0]!,{})).items.length,0);
 const source='media-link-'+randomUUID();
 await sql`INSERT INTO sources(id,name,kind,enabled) VALUES(${source},'联动撤回','rss',false)`;
 const publicItem=await upsertMaterial({sourceId:source,url:'https://example.invalid/item',identityKey:key,title:'公开副本',via:'fetch'});
 await sql`INSERT INTO editorial_overrides(article_id,visibility) VALUES(${publicItem.articleId},'withdrawn')`;
 const linkedPath=`/api/account/columns/${columns[1]}/items/${item!.id}/media/0`;
 assert.equal((await get(linkedPath,`aihot_user=${tokens[1]}`)).statusCode,404);assert.equal((await listItems(users[1]!,columns[1]!,{})).items.length,0);assert.equal(hits,1);
 await sql`DELETE FROM editorial_overrides WHERE article_id=${publicItem.articleId}`;
 const second=(await listItems(users[1]!,columns[1]!,{})).items[0]!.content.images[0]!.url;
 assert.equal((await get(second,`aihot_user=${tokens[1]}`)).statusCode,200);assert.equal(hits,1);
 for(const state of ['expired','withdrawn','deleted']){
  await sql`UPDATE account_feed_items SET expires_at=now()+interval '1 day',withdrawn_at=NULL WHERE id=${item!.id}`;
  if(state==='expired')await sql`UPDATE account_feed_items SET expires_at=now()-interval '1 second' WHERE id=${item!.id}`;
  if(state==='withdrawn')await sql`UPDATE account_feed_items SET withdrawn_at=now() WHERE id=${item!.id}`;
  if(state==='deleted')await sql`UPDATE user_columns SET deleted_at=now() WHERE id=${columns[1]!}`;
  assert.equal((await get(second,`aihot_user=${tokens[1]}`)).statusCode,404,state);assert.equal((await listItems(users[1]!,columns[1]!,{}).catch(()=>({items:[]}))).items.length,0);
 }
 assert.equal(hits,1);
 await sql`UPDATE user_columns SET deleted_at=NULL WHERE id=${columns[1]!}`;
 await sql`UPDATE account_feed_items SET expires_at=now()+interval '1 day',withdrawn_at=NULL,content_kind='video',media=${sql.json(mergeMedia([{kind:'video',confirmed:true}],[{kind:'video',confirmed:true,url:upstream+'/video',poster:upstream},{kind:'image',role:'cover',url:upstream}]) as never)} WHERE id=${item!.id}`;
 const video=(await listItems(users[1]!,columns[1]!,{})).items[0]!.content.video!;assert.ok(video.poster);assert.ok(video.playbackUrl);
 for(const [cookie,status] of [['',401],[`aihot_user=${tokens[0]}`,404]] as const)for(const method of ['GET','HEAD'] as const){const r=await get(video.playbackUrl!,cookie,method);assert.equal(r.statusCode,status);assert.equal(r.headers['cache-control'],'private, no-store');}
 assert.equal(hits,1);assert.equal((await get(video.poster!,`aihot_user=${tokens[1]}`)).statusCode,200);assert.equal(hits,1);
 assert.equal((await get(video.playbackUrl!,`aihot_user=${tokens[1]}`)).body,'test');assert.equal((await get(video.playbackUrl!,`aihot_user=${tokens[1]}`,'HEAD')).headers['content-length'],'4');assert.equal(hits,3);
 await sql`DELETE FROM user_column_accounts WHERE column_id=${columns[1]!}`;
 for(const method of ['GET','HEAD'] as const)assert.equal((await get(video.playbackUrl!,`aihot_user=${tokens[1]}`,method)).statusCode,404);
 assert.equal(hits,3);
});

test('presentation preserves authoritative kinds and never infers video playback from images',()=>{
 const media=[{kind:'image',url:upstream},{kind:'video',confirmed:true,url:'https://example.invalid/video.mp4',poster:upstream}];
 assert.deepEqual(contentPresentation('unknown',media,'/item'),{kind:'unknown',images:[],video:null});
 assert.equal(contentPresentation('text',media,'/item').video,null);
 assert.deepEqual(contentPresentation('video',media,'/item',false),{kind:'video',images:[],video:{poster:null,playbackUrl:null}});
 assert.equal(contentPresentation('video',[{kind:'video',confirmed:true}],'/item').video!.playbackUrl,null);
});


test('public media projection and endpoint share live release, source and licence checks',async()=>{
 const source='public-media-'+randomUUID(),tag='media-'+randomUUID();
 await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext,enabled) VALUES(${source},'public image fixture','rss','editorial',true,false)`;
 const result=await upsertMaterial({sourceId:source,url:'https://example.invalid/'+randomUUID(),title:'公开图片',bodyText:'已获授权正文',bodyStatus:'ok',contentKind:'image',media:[{kind:'image',url:upstream}],via:'fetch'});
 const id=result.articleId;
 await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title_zh,summary_zh,tags,score,selected) VALUES(${id},1,'rule','pass','ai-models','公开图片','摘要',${[tag]},80,false)`;
 await publishArticle(id);
 const pool=await loadPool({channel:'all',category:null,tag});
 assert.equal(pool.items[0]!.content.kind,'image');assert.equal(pool.items[0]!.content.images.length,1);assert.match(pool.items[0]!.originalUrl,/^https:\/\/example\.invalid\//);
 const path=pool.items[0]!.content.images[0]!.url;assert.ok(!JSON.stringify(pool).includes(upstream));
 assert.equal((await app.inject(path)).statusCode,200);
 const before=hits;
 for(const state of ['license','isolated','withdrawn','release']){
  await sql`UPDATE sources SET site_fulltext=true,participation_mode='editorial' WHERE id=${source}`;
  await sql`UPDATE publications SET selected=false,visibility='public' WHERE article_id=${id}`;
  await sql`DELETE FROM editorial_overrides WHERE article_id=${id}`;
  if(state==='license')await sql`UPDATE sources SET site_fulltext=false WHERE id=${source}`;
  if(state==='isolated')await sql`UPDATE sources SET participation_mode='isolated' WHERE id=${source}`;
  if(state==='withdrawn')await sql`INSERT INTO editorial_overrides(article_id,visibility) VALUES(${id},'withdrawn')`;
  if(state==='release')await sql`UPDATE publications SET selected=true,visible_after=now()+interval '1 hour' WHERE article_id=${id}`;
  const r=await app.inject(path);assert.equal(r.statusCode,404,state);assert.equal(r.headers['cache-control'],'private, no-store');
  const {fetchItemsByIds,toFeedItemSummary}=await import('@aihot/backend/publication/items');const row=(await fetchItemsByIds([id])).get(id)!;assert.equal(toFeedItemSummary(row).content.images.length,0,state);
 }
 assert.equal(hits,before);
 await sql`UPDATE sources SET site_fulltext=true WHERE id=${source}`;await sql`UPDATE publications SET selected=false WHERE article_id=${id}`;
 await sql`UPDATE articles SET content_kind='video',media=${sql.json([{kind:'video',confirmed:true,url:upstream+'/video'}])} WHERE id=${id}`;
 const videoPath=`/api/site/items/${id}/video`;assert.equal((await app.inject(videoPath)).statusCode,200);
 await sql`UPDATE sources SET site_fulltext=false WHERE id=${source}`;
 assert.equal((await app.inject(videoPath)).statusCode,404);assert.equal(hits,before+1);
});


test('real media merge prefers later playable confirmation over earlier URL-less video fact',()=>{
 const merged=mergeMedia([{kind:'video',confirmed:true}],[{kind:'video',confirmed:true,url:upstream+'/video',poster:upstream}]);
 assert.equal(merged.length,2);
 assert.equal(videoResource('video',merged),upstream+'/video');
 assert.deepEqual(contentPresentation('video',merged,'/item').video,{poster:'/item/media/1?part=poster',playbackUrl:'/item/video'});
 const unknown=mergeMedia([{kind:'video',confirmed:true}],[{kind:'video',confirmed:true,url:'javascript:bad'}]);
 assert.equal(videoResource('video',unknown),null);
 assert.equal(contentPresentation('video',unknown,'/item').video!.playbackUrl,null);
 assert.equal(videoResource('text',merged),null);
});
