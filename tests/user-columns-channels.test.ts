import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {sql,closeDb} from '@aihot/backend/db';
import {config} from '@aihot/backend/config';
import {stopBoss} from '@aihot/backend/jobs/queue';
import {stub,assertConfiguredTestDatabase,gate} from './setup.ts';
import {createColumn,addAccount,listAccounts,listItems,removeAccount,normalizeLocator,ensureFeed} from '@aihot/backend/user-columns/store';
import {scheduleUserColumns} from '@aihot/backend/user-columns/collection';
import {createPlatformSubscription,startPlatformSubscription} from '@aihot/backend/sources/platform-subscriptions';
import {createNativeSubscription} from '@aihot/backend/sources/native-migration';
import {preflightMpReplacement,switchMpCollection} from '@aihot/backend/sources/mp-replacement';
import {createRedfoxMpCollection} from '@aihot/backend/sources/mp-commands';
import {executeOperationStep} from '@aihot/backend/providers/operations/execute';
import {resumeRun} from '@aihot/backend/providers/operations/store';
import {autoReleaseUnknownReceipts} from '@aihot/backend/admin/runs';
import {recoverOperations,releaseOperationReceipt} from '@aihot/backend/providers/operations/recovery';
import {costs} from '@aihot/backend/admin/costs';
type Op='XN3ULENA'|'8IQD0BJC';
const previousEnvironmentName=config.environmentName;
const limits={enabled:true,columnsPerUser:100,accountsPerColumn:10,accountsPerUser:200,newFeedsPerDay:10000,totalFeeds:100000,callsPerDay:100000,maxPriceCny:0.1,intervalMinutes:1440,retentionDays:30};
let settings:any[],budgets:any[],prices:any[],users:number[]=[],server:Awaited<ReturnType<typeof stub>>;
let response:any,details=0,hold:ReturnType<typeof gate>|null=null,arrived:ReturnType<typeof gate>|null=null;
const row=async(id:number)=>(await sql`SELECT * FROM operation_runs WHERE id=${id}`)[0]!;
async function step(id:number){const r=await row(id);await executeOperationStep(id,r.step_version,randomUUID());return row(id);}
async function resume(id:number){const r=await row(id);if(r.status==='waiting')await sql.begin(tx=>resumeRun(tx,{runId:id,stepVersion:r.step_version,generation:r.generation}));}
async function finish(id:number){for(let i=0;i<12;i++){const r=await row(id);if(r.status!=='active')return r;await step(id);}return row(id);}
before(async()=>{
 config.environmentName='test';
 const [d]=await sql`SELECT current_database() name,inet_server_port() port`;assertConfiguredTestDatabase(d!.name,d!.port);
 settings=await sql`SELECT * FROM settings WHERE key='user-columns'`;budgets=await sql`SELECT * FROM budgets WHERE service='redfox.collect'`;prices=await sql`SELECT * FROM service_prices WHERE service='redfox.collect' AND model IN ('XN3ULENA','8IQD0BJC','1LDQ7E1C')`;
 await sql`INSERT INTO settings(key,value) VALUES('user-columns',${sql.json(limits)}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
 await sql`INSERT INTO budgets(service,per_minute,per_hour,per_day) VALUES('redfox.collect',10000,10000,100000) ON CONFLICT(service) DO UPDATE SET per_minute=10000,per_hour=10000,per_day=100000`;
 for(const op of ['XN3ULENA','8IQD0BJC','1LDQ7E1C'])await sql`INSERT INTO service_prices(service,model,currency,per_request,source_url) VALUES('redfox.collect',${op},'CNY',${op==='1LDQ7E1C'?0.02:0.01},'https://example.invalid/channel-fixture') ON CONFLICT(service,model) DO UPDATE SET currency='CNY',per_request=EXCLUDED.per_request,source_url=EXCLUDED.source_url`;
 for(let i=0;i<2;i++){const [u]=await sql`INSERT INTO site_users(username,display_name,password_hash) VALUES(${'u'+randomUUID().replaceAll('-','').slice(0,28)},'合成渠道用户','unused') RETURNING id`;users.push(u!.id);await sql`INSERT INTO member_credit_accounts(user_id) VALUES(${u!.id})`;}
 server=await stub(async(_n,req)=>{if(req.url.endsWith('/workDetail')){details++;const workUuid=JSON.parse(req.body).workUuid;return {code:2000,data:{...response.data.list.find((r:any)=>r.workUuid===workUuid),content:'<p>公共详情正文</p>'}};}arrived?.open(undefined);if(hold)await hold.promise;return response;});
 process.env.REDFOX_TEST_BASE_URL=server.url;process.env.REDFOX_API_KEY='fake-columns';process.env.REDFOX_CALLS_ENABLED='true';process.env.COLLECT_ENABLED='true';config.allowPrivateNetworkFetch=true;
});
after(async()=>{
 config.environmentName=previousEnvironmentName;
 process.env.COLLECT_ENABLED='false';process.env.REDFOX_CALLS_ENABLED='false';
 const errors:unknown[]=[];
 try{
  await sql.begin(async tx=>{
   if(settings){await tx`DELETE FROM settings WHERE key='user-columns'`;if(settings.length)await tx`INSERT INTO settings ${tx(settings)}`;}
   if(budgets?.length){
    // Preserve the parent row: existing member/admin scopes reference this budget.
    await tx`INSERT INTO budgets ${tx(budgets)} ON CONFLICT(service) DO UPDATE SET per_minute=EXCLUDED.per_minute,per_hour=EXCLUDED.per_hour,per_day=EXCLUDED.per_day,note=EXCLUDED.note,updated_at=EXCLUDED.updated_at`;
   }else if(budgets){
    await tx`DELETE FROM budgets b WHERE b.service='redfox.collect' AND NOT EXISTS(SELECT 1 FROM budget_scopes s WHERE s.service=b.service)`;
    const remaining=await tx`SELECT service FROM budgets WHERE service='redfox.collect'`;
    assert.equal(remaining.length,0,'Cannot restore absent budget snapshot while unexpected scopes reference it');
   }
   if(prices){await tx`DELETE FROM service_prices WHERE service='redfox.collect' AND model IN ('XN3ULENA','8IQD0BJC','1LDQ7E1C')`;if(prices.length)await tx`INSERT INTO service_prices ${tx(prices)}`;}
  });
 }catch(error){errors.push(error);}
 // Attempt every release even if restoration or an earlier close fails; keep all failures visible.
 for(const close of [()=>server?.close(),stopBoss,closeDb]){
  try{await close();}catch(error){errors.push(error);}
 }
 if(errors.length)throw new AggregateError(errors,'Channel test cleanup failed');
});
async function pair(op:Op){
 const platform=op==='XN3ULENA'?'xiaohongshu':'wechat',token=randomUUID().replaceAll('-',''),locator=op==='XN3ULENA'?token:'gh_'+token,kind=op==='XN3ULENA'?'redId':'wxId';
 const a=await createColumn(users[0]!,{name:'甲渠道',platform,creationKey:randomUUID()}),b=await createColumn(users[1]!,{name:'乙渠道',platform,creationKey:randomUUID()});
 // Seed the pre-0105 Redfox relationship explicitly; new XHS accounts now use AgentKey.
 const addLegacy=async(userId:number,columnId:string)=>op!=='XN3ULENA'?addAccount(userId,columnId,{editVersion:1,operationId:op,locatorKind:kind,locator}):sql.begin(async tx=>{const n=normalizeLocator(kind,locator,op),f=await ensureFeed(tx,n.locatorKind,n.locator,n.parameters,op);await tx`INSERT INTO user_column_accounts(column_id,feed_id,platform) VALUES(${columnId},${f.id},'xiaohongshu')`;await tx`UPDATE user_columns SET edit_version=2 WHERE id=${columnId}`;return {feedId:f.id,editVersion:2};});
 const aa=await addLegacy(users[0]!,a.id),bb=await addLegacy(users[1]!,b.id);assert.equal(aa.feedId,bb.feedId);
 const source='channel-'+token;let pub:any,subId:number;
 if(op==='XN3ULENA'){
  await sql`INSERT INTO sources(id,name,kind,participation_mode,enabled) VALUES(${source},'合成小红书','external','editorial',true)`;
  const sub=await createPlatformSubscription({sourceId:source,name:'合成列表',operationId:op,parameters:normalizeLocator(kind,locator,op).parameters,enabled:true,limits:{pages:1,items:20,details:0}},'test',randomUUID());subId=sub.id;pub=await startPlatformSubscription(sub.id,'schedule',randomUUID());
  response={code:2000,data:{list:[{workId:token,workTitle:'笔记',workDesc:'<b>安全摘要</b>',workUrl:`https://www.xiaohongshu.com/explore/${token}`,accountUserid:token}]}};
 }else{
  subId=await sql.begin(async tx=>{await tx`INSERT INTO sources(id,name,kind,config,interval_minutes,participation_mode,enabled) VALUES(${source},'合成公众号','mp_account',${tx.json({ghid:locator})},1440,'editorial',true)`;return createNativeSubscription(tx,source);});
  const check=await preflightMpReplacement(source,'redfox','wide');assert.equal(check!.supported,true);
  await switchMpCollection(source,{target:'redfox',library:'wide',sourceVersion:check!.sourceVersion,subscriptionVersion:check!.subscriptionVersion,mappingVersion:check!.mappingVersion,reason:'local channel fixture'},'test');
  pub=await createRedfoxMpCollection(source,{actor:'schedule',reason:'schedule',key:randomUUID()});
  response={code:2000,data:{list:[{workUuid:token,title:'文章',summary:'<b>安全摘要</b>',workUrl:`https://mp.weixin.qq.com/s/${token}`,bizInfo:'biz'+token}]}};
 }
 await scheduleUserColumns();const [f]=await sql`SELECT active_run_id FROM account_feeds WHERE id=${aa.feedId}`;
 return {a,b,op,platform,locator,kind,feedId:aa.feedId,privateRun:f!.active_run_id,pub:pub.id,sub:subId,source};
}
for(const op of ['XN3ULENA','8IQD0BJC'] as const){
 test(`${op}: all initiator orders share one paid list; MP detail remains a separate authorized charge`,async()=>{
  for(const order of ['public','private','concurrent']){
   const p=await pair(op),start=new Date().toISOString(),hits=server.hits(),detailBefore=details;
   if(order==='concurrent')await Promise.all([step(p.pub),step(p.privateRun)]);else{await step(order==='public'?p.pub:p.privateRun);await step(order==='public'?p.privateRun:p.pub);}
   await resume(p.privateRun);if((await row(p.privateRun)).status==='active')await step(p.privateRun);await resume(p.pub);
   assert.equal(server.hits(),hits+1);assert.equal(details,detailBefore);assert.equal((await row(p.privateRun)).status,'completed');
   const pri=await row(p.privateRun),pub=await row(p.pub);assert.equal(pri.input.sharedHomepage.receiptId,pub.input.sharedHomepage.receiptId);
   for(const [u,c] of [[users[0]!,p.a.id],[users[1]!,p.b.id]] as const){const items=await listItems(u,c,{});assert.equal(items.items.length,1);assert.equal(items.items[0]!.excerpt,'安全摘要');}
   await assert.rejects(listItems(users[1]!,p.a.id,{}),{statusCode:404});
   const cost=await costs({start,end:new Date(Date.now()+1000).toISOString(),operation:op,environment:'test',owner:'system',view:'overview'});assert.equal(cost.view,'overview');if(cost.view==='overview'){assert.equal(cost.totals.attempts,1);assert.equal(cost.totals.logicalRequests,1);assert.equal(Number(cost.totals.amountBuckets.find(b=>b.currency==='CNY')!.amount),0.01);}
   assert.equal((await finish(p.pub)).status,'completed');assert.equal(server.hits(),hits+(op==='8IQD0BJC'?2:1));assert.equal(details,detailBefore+(op==='8IQD0BJC'?1:0));
   const [imported]=await sql`SELECT count(*)::int n FROM operation_results WHERE run_id=${p.pub} AND article_id IS NOT NULL`;assert.equal(imported!.n,1);
   if(op==='8IQD0BJC'){const [r]=await sql`SELECT p.model,a.price_snapshot FROM operation_results z JOIN receipts p ON p.id=z.receipt_id JOIN receipt_attempts a ON a.receipt_id=p.id WHERE z.run_id=${p.pub} AND z.kind='article'`;assert.equal(r!.model,'1LDQ7E1C');assert.equal(Number(r!.price_snapshot.perRequest),0.02);const [sub]=await sql`SELECT progress FROM collection_subscriptions WHERE id=${p.sub}`;assert.ok(sub!.progress.sharedLastSample);}
   const [wallet]=await sql`SELECT count(*)::int n FROM member_credit_entries WHERE user_id IN ${sql(users)}`;assert.equal(wallet!.n,0);assert.ok((await sql`SELECT available,reserved FROM member_credit_accounts WHERE user_id IN ${sql(users)}`).every(r=>r.available===0&&r.reserved===0));
   await removeAccount(users[0]!,p.a.id,p.feedId,{editVersion:2});assert.equal((await listItems(users[0]!,p.a.id,{})).items.length,0);assert.equal((await listItems(users[1]!,p.b.id,{})).items.length,1);
  }
 });
}
for(const op of ['XN3ULENA','8IQD0BJC'] as const){
 test(`${op}: cancelled public and one private owner do not block remaining authorized delivery`,async()=>{
  const p=await pair(op),before=server.hits();hold=gate();arrived=gate();const work=step(p.pub);
  await Promise.race([arrived.promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error('stub gate timeout')),3000))]);
  await step(p.privateRun);await removeAccount(users[0]!,p.a.id,p.feedId,{editVersion:2});
  await sql`UPDATE collection_subscriptions SET enabled=false,execution_version=execution_version+1 WHERE id=${p.sub}`;
  hold.open(undefined);hold=null;arrived=null;await work;await resume(p.privateRun);await step(p.privateRun);
  assert.equal(server.hits(),before+1);assert.equal((await listItems(users[0]!,p.a.id,{})).items.length,0);assert.equal((await listItems(users[1]!,p.b.id,{})).items.length,1);
  assert.equal((await sql`SELECT 1 FROM operation_results WHERE run_id=${p.pub} AND article_id IS NOT NULL`).length,0);
  const none=await pair(op),noCalls=server.hits();await removeAccount(users[0]!,none.a.id,none.feedId,{editVersion:2});await removeAccount(users[1]!,none.b.id,none.feedId,{editVersion:2});await step(none.privateRun);assert.equal(server.hits(),noCalls);
 });
 test(`${op}: missing price blocks private call, purchased list remains free with budget zero`,async()=>{
  const p=await pair(op),before=server.hits();
  try{
   await sql`DELETE FROM service_prices WHERE service='redfox.collect' AND model=${op}`;
   await step(p.privateRun);assert.equal(server.hits(),before);assert.equal((await row(p.privateRun)).status,'waiting');
   await step(p.pub);assert.equal(server.hits(),before+1);
   await sql`UPDATE budgets SET per_minute=0,per_hour=0,per_day=0 WHERE service='redfox.collect'`;process.env.REDFOX_CALLS_ENABLED='false';
   await resume(p.privateRun);await step(p.privateRun);assert.equal((await row(p.privateRun)).status,'completed');assert.equal(server.hits(),before+1);
  }finally{process.env.REDFOX_CALLS_ENABLED='true';await sql`UPDATE budgets SET per_minute=10000,per_hour=10000,per_day=100000 WHERE service='redfox.collect'`;await sql`INSERT INTO service_prices(service,model,currency,per_request,source_url) VALUES('redfox.collect',${op},'CNY',0.01,'https://example.invalid/channel-fixture') ON CONFLICT(service,model) DO UPDATE SET per_request=0.01`;}
 });
 test(`${op}: business rejection and unknown cannot be repurchased by another consumer`,async()=>{
  const bad=await pair(op),before=server.hits();response={code:4004,data:null};await step(bad.privateRun);await step(bad.pub);assert.equal(server.hits(),before+1);assert.equal((await row(bad.privateRun)).status,'needs_review');assert.equal((await row(bad.pub)).status,'needs_review');
  const p=await pair(op);await step(p.pub);const receiptId=(await row(p.pub)).input.sharedHomepage.receiptId,hits=server.hits();
  await sql`UPDATE receipts SET status='unknown',response=NULL,updated_at=now()-interval '2 hours' WHERE id=${receiptId}`;await sql`UPDATE receipt_attempts SET status='unknown',response=NULL WHERE receipt_id=${receiptId}`;await sql`UPDATE account_feeds SET shared_homepage=shared_homepage-'validated' WHERE id=${p.feedId}`;
  await step(p.privateRun);await autoReleaseUnknownReceipts();await recoverOperations();assert.deepEqual(await releaseOperationReceipt(receiptId),{released:false,requeued:0});
  assert.equal((await sql`SELECT status FROM receipts WHERE id=${receiptId}`)[0]!.status,'unknown');assert.equal(server.hits(),hits);
 });
 test(`${op}: missing originals skip safely, conflicting page authors reject all, public withdrawal filters private results`,async()=>{
  const p=await pair(op),valid=response.data.list[0];response.data.list.push({...valid,workId:randomUUID(),workUuid:randomUUID(),workUrl:null});
  await step(p.privateRun);assert.equal((await listItems(users[0]!,p.a.id,{})).items.length,1);
  const projection=await sql`SELECT material_identity_key,excerpt FROM account_feed_items WHERE feed_id=${p.feedId}`;assert.equal(projection[0]!.excerpt,'安全摘要');
  // Public valid list is a different fixture; its actual import supplies withdrawal identity evidence.
  const clean=await pair(op);await step(clean.privateRun);await finish(clean.pub);
  const [article]=await sql`SELECT article_id FROM operation_results WHERE run_id=${clean.pub} AND article_id IS NOT NULL LIMIT 1`;
  await sql`INSERT INTO editorial_overrides(article_id,visibility,reason,version,updated_by) VALUES(${article!.article_id},'withdrawn','synthetic withdrawal',1,'test')`;
  assert.equal((await listItems(users[0]!,clean.a.id,{})).items.length,0);assert.equal((await listItems(users[1]!,clean.b.id,{})).items.length,0);
  const conflict=await pair(op),one=response.data.list[0];response.data.list.push({...one,...(op==='XN3ULENA'?{accountUserid:'OtherAuthor'}:{bizInfo:'OtherBiz'})});
  await step(conflict.privateRun);assert.equal((await row(conflict.privateRun)).status,'needs_review');assert.equal((await listItems(users[0]!,conflict.a.id,{})).items.length,0);
  const receiptId=(await row(conflict.privateRun)).current_receipt_id,before=server.hits();await step(conflict.pub);assert.equal(server.hits(),before);assert.equal((await row(conflict.pub)).status,'needs_review');assert.equal((await sql`SELECT count(*)::int n FROM receipt_attempts WHERE receipt_id=${receiptId}`)[0]!.n,1);
 });
 test(`${op}: old in-flight list blocks new procurement; frozen old command remains on its own receipt`,async()=>{
  const p=await pair(op),before=server.hits();await sql`UPDATE operation_runs SET input=input-'sharedHomepageVersion'-'sharedIntervalMinutes'-'sharedLastSample' WHERE id=${p.pub}`;
  await step(p.privateRun);assert.equal(server.hits(),before);assert.equal((await row(p.privateRun)).status,'waiting');
  await step(p.pub);assert.equal(server.hits(),before+1);assert.equal((await row(p.pub)).input.sharedHomepage,undefined);
 });
}
test('channel fixed in columns, identifiers normalized locally without alias inference',async()=>{
 const x=await pair('XN3ULENA'),w=await pair('8IQD0BJC'),before=server.hits();assert.notEqual(x.feedId,w.feedId);
 const normalized=normalizeLocator('authorUrl','https://www.xiaohongshu.com/user/profile/abc123?source=web','XN3ULENA');assert.equal(normalized.locatorKind,'userid');assert.equal(normalized.parameters.userid,'abc123');
 await assert.rejects(addAccount(users[0]!,x.a.id,{editVersion:2,operationId:'8IQD0BJC',locatorKind:'account',locator:'ordinary'}),{statusCode:422});
 assert.throws(()=>normalizeLocator('account','公众号昵称','8IQD0BJC'));assert.throws(()=>normalizeLocator('account','https://mp.weixin.qq.com/s/test','8IQD0BJC'));
 const home=await addAccount(users[0]!,x.a.id,{editVersion:2,locatorKind:'authorUrl',locator:'https://www.xiaohongshu.com/user/profile/abc123?xsec_token=synthetic'});
 const direct=await addAccount(users[0]!,x.a.id,{editVersion:3,locatorKind:'userid',locator:'abc123'});const repeated=await addAccount(users[0]!,x.a.id,{editVersion:3,locatorKind:'userid',locator:'abc123'});assert.equal(repeated.feedId,direct.feedId);assert.equal(home.feedId,direct.feedId);
 const ordinary=await addAccount(users[0]!,w.a.id,{editVersion:2,locatorKind:'account',locator:'abc123'});assert.notEqual(ordinary.feedId,direct.feedId);
 assert.equal(server.hits(),before);assert.equal((await listAccounts(users[0]!,x.a.id)).length,2);
});

for(const op of ['XN3ULENA','8IQD0BJC'] as const)test(`${op}: standard facts persist in both stores and a purchased page reprojects locally`,async()=>{
 const {collectedXiaohongshu,collectedWechat}=await import('@aihot/backend/content/collected-work');
 const {savePrivateWork}=await import('@aihot/backend/user-columns/delivery');
 const {validateSharedProof}=await import('@aihot/backend/user-columns/shared-page');
 const {parseRedfoxJson}=await import('@aihot/backend/providers/redfox/client');
 const {parseXiaohongshu}=await import('@aihot/backend/providers/redfox/xiaohongshu-parser');
 const {parseWechat}=await import('@aihot/backend/providers/redfox/wechat');
 const p=await pair(op),original=response.data.list[0];
 Object.assign(original,{coverUrl:'https://img.example/source-cover',publishTime:'2026-12-01T04:00:00Z',workPublishTime:'2026-12-01T04:00:00Z',...(op==='XN3ULENA'?{workType:'video'}:{imageUrls:['https://img.example/body']})});
 const [beforePublic]=await sql`SELECT count(*)::int n FROM articles`;
 await step(p.privateRun);assert.equal((await row(p.privateRun)).status,'completed');
 assert.equal((await sql`SELECT count(*)::int n FROM articles`)[0]!.n,beforePublic!.n,'private delivery never writes public articles');
 await finish(p.pub);
 const [priv]=await sql`SELECT * FROM account_feed_items WHERE feed_id=${p.feedId}`;
 const [pub]=await sql`SELECT a.* FROM operation_results z JOIN articles a ON a.id=z.article_id WHERE z.run_id=${p.pub} LIMIT 1`;
 assert.deepEqual(priv!.media,pub!.media);assert.equal(priv!.title,pub!.title);assert.equal(priv!.original_url,pub!.url);assert.equal(priv!.material_identity_key,pub!.identity_key);assert.equal(priv!.published_at.toISOString(),pub!.published_at_claim.toISOString());
 assert.ok(priv!.media.some((m:any)=>m.role==='cover'));
 if(op==='XN3ULENA'){assert.equal(priv!.content_kind,'video');assert.equal(priv!.excerpt,pub!.body_text);assert.deepEqual(priv!.media.at(-1),{kind:'video',confirmed:true});}
 else {assert.equal(priv!.excerpt,pub!.excerpt);assert.equal(priv!.content_kind,'unknown');assert.ok(pub!.body_text.includes('公共详情正文'));}
 const dto=await listItems(users[0]!,p.a.id,{});assert.equal('media' in dto.items[0]!,false);assert.equal('contentKind' in dto.items[0]!,false);
 const run=await row(p.privateRun),receiptId=run.input.sharedHomepage.receiptId;
 await validateSharedProof(sql,run.input,receiptId);
 const [receipt]=await sql`SELECT response FROM receipts WHERE id=${receiptId}`;
 const payload=(parseRedfoxJson(receipt!.response.body) as {data:unknown}).data;
 const item=(op==='XN3ULENA'?parseXiaohongshu(op,payload,run.input.parameters):parseWechat(op,payload,run.input.parameters))[0]!;
 const input={provider:'redfox',operationId:op,url:String(item.data.url),title:String(item.data.title),record:item.data.record as Record<string,unknown>};
 const work=op==='XN3ULENA'?collectedXiaohongshu(input):collectedWechat(input);
 const delivery={feedId:p.feedId,sampledAt:run.input.sharedHomepage.sampledAt,retentionDays:30,runId:run.id,receiptId,resultId:priv!.result_id};
 const hits=server.hits(),[attempts]=await sql`SELECT count(*)::int n FROM receipt_attempts`;
 await sql`UPDATE account_feed_items SET media='[]',content_kind='unknown',content_hash='legacy-local-projection' WHERE id=${priv!.id}`;
 await sql.begin(tx=>savePrivateWork(tx,work,delivery));
 const [repaired]=await sql`SELECT * FROM account_feed_items WHERE id=${priv!.id}`;assert.deepEqual(repaired!.media,pub!.media);assert.equal(repaired!.revision,priv!.revision+1);
 await sql.begin(tx=>savePrivateWork(tx,work,delivery));
 assert.equal((await sql`SELECT revision FROM account_feed_items WHERE id=${priv!.id}`)[0]!.revision,repaired!.revision);
 await sql.begin(tx=>savePrivateWork(tx,{...work,title:'old sample',media:[]},{...delivery,sampledAt:new Date(Date.parse(delivery.sampledAt)-1000).toISOString()}));
 const [current]=await sql`SELECT title,revision,media FROM account_feed_items WHERE id=${priv!.id}`;assert.equal(current!.title,repaired!.title);assert.equal(current!.revision,repaired!.revision);assert.deepEqual(current!.media,repaired!.media);
 assert.equal(server.hits(),hits);assert.equal((await sql`SELECT count(*)::int n FROM receipt_attempts`)[0]!.n,attempts!.n);
});
