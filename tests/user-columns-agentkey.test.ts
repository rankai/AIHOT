import {importXiaohongshuResult} from '@aihot/backend/providers/redfox/import-xiaohongshu';
import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {sql,closeDb} from '@aihot/backend/db';
import {stopBoss} from '@aihot/backend/jobs/queue';
import {stub,Reply,gate,assertConfiguredTestDatabase} from './setup.ts';
import {createColumn,addAccount,listItems,removeAccount,ensureFeed,normalizeLocator,normalizeAgentKeyLocator} from '@aihot/backend/user-columns/store';
import {scheduleUserColumns} from '@aihot/backend/user-columns/collection';
import {createPlatformSubscription,startPlatformSubscription} from '@aihot/backend/sources/platform-subscriptions';
import {executeOperationStep} from '@aihot/backend/providers/operations/execute';
import {resumeRun,claimRun} from '@aihot/backend/providers/operations/store';
import {querySharedAgentKey,AGENTKEY_SHARED_VERSION} from '@aihot/backend/user-columns/agentkey-page';
import {xiaohongshuPostsRoute,xiaohongshuDetailRoute} from '@aihot/backend/providers/agentkey/xiaohongshu-contract';
import {releaseOperationReceipt} from '@aihot/backend/providers/operations/recovery';
import {agentKeyXiaohongshuEvidence,xiaohongshuResultSnapshot} from '@aihot/backend/providers/agentkey/xiaohongshu-evidence';
const limits={enabled:true,columnsPerUser:100,accountsPerColumn:10,accountsPerUser:200,newFeedsPerDay:10000,totalFeeds:100000,callsPerDay:100000,maxPriceCny:0.1,maxAgentKeyPriceUsd:0.06,maxAgentKeyCredits:2,intervalMinutes:1440,retentionDays:30};
let server:Awaited<ReturnType<typeof stub>>,users:number[]=[],settings:any[],prices:any[],budget:any[],calls:{tool:string;params:any}[]=[],mode='',credits:number|undefined=2,hold:ReturnType<typeof gate>|null=null,arrived:ReturnType<typeof gate>|null=null;
const row=async(id:number)=>(await sql`SELECT * FROM operation_runs WHERE id=${id}`)[0]!;
async function step(id:number){const r=await row(id);await executeOperationStep(id,r.step_version,randomUUID());return row(id);}
async function resume(id:number){const r=await row(id);if(['waiting','needs_review'].includes(r.status))await sql.begin(tx=>resumeRun(tx,{runId:id,stepVersion:r.step_version,generation:r.generation}));}
async function finish(id:number){for(let i=0;i<5;i++){const r=await row(id);if(r.status==='completed'||r.status==='stopped')return r;await resume(id);await step(id);}return row(id);}
before(async()=>{
 const [db]=await sql`SELECT current_database() name,inet_server_port() port`;assertConfiguredTestDatabase(db!.name,db!.port);
 settings=await sql`SELECT * FROM settings WHERE key='user-columns'`;prices=await sql`SELECT * FROM service_prices WHERE service='agentkey.collect' AND model IN (${xiaohongshuPostsRoute.tool},${xiaohongshuDetailRoute.tool})`;budget=await sql`SELECT * FROM budgets WHERE service='agentkey.collect'`;
 await sql`INSERT INTO settings(key,value) VALUES('user-columns',${sql.json(limits)}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
 await sql`UPDATE budgets SET per_minute=10000,per_hour=10000,per_day=100000 WHERE service='agentkey.collect'`;
 for(const tool of [xiaohongshuPostsRoute.tool,xiaohongshuDetailRoute.tool])await sql`INSERT INTO service_prices(service,model,currency,per_request,source_url,verified_on) VALUES('agentkey.collect',${tool},'USD',0.0516,'https://example.invalid/approved-fixture','2026-11-30') ON CONFLICT(service,model) DO UPDATE SET currency='USD',per_request=0.0516,source_url=EXCLUDED.source_url,verified_on=EXCLUDED.verified_on`;
 for(let i=0;i<2;i++){const [u]=await sql`INSERT INTO site_users(username,display_name,password_hash) VALUES(${'ak'+randomUUID().replaceAll('-','').slice(0,28)},'合成用户','unused') RETURNING id`;users.push(u!.id);await sql`INSERT INTO member_credit_accounts(user_id) VALUES(${u!.id})`;}
 server=await stub(async(_n,req)=>{const q=JSON.parse(req.body);if(q.method?.startsWith('notifications/'))return {};if(q.method==='initialize')return {jsonrpc:'2.0',id:q.id,result:{protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fake',version:'1'}}};const a=q.params.arguments;calls.push({tool:a.name,params:a.params});arrived?.open(undefined);if(hold)await hold.promise;
  if(mode==='429')return new Reply(429,{error:'rate_limit'});if(mode==='business')return {jsonrpc:'2.0',id:q.id,result:{isError:true,structuredContent:{provider:'TikHub',credits_charged:credits,error:'synthetic'}}};
  const detail=a.name===xiaohongshuDetailRoute.tool,uid=detail?a.params.note_id.replace(/^note-/,''):a.params.user_id,note={id:mode==='wrong-note'&&detail?'wrong':`note-${uid}`,type:'normal',title:'笔记',desc:'<b>安全摘要</b>',user:{userid:mode==='wrong-author'&&detail?'other':uid},share_info:{link:`https://www.xiaohongshu.com/explore/${mode==='wrong-url'&&detail?'other':`note-${uid}`}?xsec_token=synthetic&xsec_source=test`},create_time:1700000000};
  const body={code:0,success:true,data:detail?[{model_type:'note',note_list:[{...note,...(mode==='missing-url'?{share_info:undefined}:{})}]}]:{notes:[note,{...note,id:`second-${uid}`}],has_more:true}};
  return {jsonrpc:'2.0',id:q.id,result:{content:[],structuredContent:{provider:'TikHub',...(credits===undefined?{}:{credits_charged:credits}),data:{code:200,data:body}}}};
 });
 Object.assign(process.env,{AGENTKEY_API_KEY:'fake-columns-agentkey',AGENTKEY_MCP_URL:server.url,AGENTKEY_CALLS_ENABLED:'true',COLLECT_ENABLED:'true'});
});
after(async()=>{hold?.open(undefined);process.env.COLLECT_ENABLED='false';process.env.AGENTKEY_CALLS_ENABLED='false';try{await sql`DELETE FROM settings WHERE key='user-columns'`;if(settings.length)await sql`INSERT INTO settings ${sql(settings)}`;await sql`DELETE FROM service_prices WHERE service='agentkey.collect' AND model IN (${xiaohongshuPostsRoute.tool},${xiaohongshuDetailRoute.tool})`;if(prices.length)await sql`INSERT INTO service_prices ${sql(prices)}`;for(const b of budget)await sql`UPDATE budgets SET per_minute=${b.per_minute},per_hour=${b.per_hour},per_day=${b.per_day} WHERE service='agentkey.collect'`;}finally{await server.close();await stopBoss();await closeDb();}});
async function pair(){mode='';credits=2;const uid=randomUUID().replaceAll('-',''),a=await createColumn(users[0]!,{name:'甲',platform:'xiaohongshu',creationKey:randomUUID()}),b=await createColumn(users[1]!,{name:'乙',platform:'xiaohongshu',creationKey:randomUUID()});
 const aa=await addAccount(users[0]!,a.id,{editVersion:1,locatorKind:'userid',locator:uid}),bb=await addAccount(users[1]!,b.id,{editVersion:1,locatorKind:'userid',locator:uid});assert.equal(aa.feedId,bb.feedId);
 const source='ak-'+uid;await sql`INSERT INTO sources(id,name,kind,participation_mode,enabled) VALUES(${source},'合成小红书','external','editorial',true)`;
 const sub=await createPlatformSubscription({sourceId:source,provider:'agentkey',name:'账号笔记',operationId:'XN3ULENA',parameters:{user_id:uid,cursor:''},enrichDetails:true,detailOperationId:'KR1LPTBF',enabled:true,intervalMinutes:1440,limits:{pages:1,items:20,details:1}},'test',randomUUID());
 const pub=await startPlatformSubscription(sub.id,'schedule',randomUUID());await scheduleUserColumns();const [feed]=await sql`SELECT * FROM account_feeds WHERE id=${aa.feedId}`;assert.equal(feed!.provider,'agentkey');assert.equal(pub.input.sharedHomepageVersion,AGENTKEY_SHARED_VERSION);
 return {uid,a,b,feedId:aa.feedId,privateRun:feed!.active_run_id as number,pub:pub.id,sub:sub.id};
}
for(const order of ['public','private','concurrent','late-list'])test(`${order}: shared list/detail, frozen first candidate, own evidence and isolated delivery`,async()=>{
 const p=await pair(),before=calls.length;
 if(order==='concurrent')await Promise.all([step(p.pub),step(p.privateRun)]);else {const first=order==='private'?p.privateRun:p.pub,second=first===p.pub?p.privateRun:p.pub;await step(first);if(order==='late-list')assert.equal((await finish(first)).status,'completed');await step(second);}
 assert.equal((await finish(p.pub)).status,'completed');assert.equal((await finish(p.privateRun)).status,'completed');assert.equal(calls.length-before,2);assert.deepEqual(calls.slice(before).map(c=>c.params),[{user_id:p.uid,cursor:''},{note_id:`note-${p.uid}`}]);
 const [feed]=await sql`SELECT shared_homepage FROM account_feeds WHERE id=${p.feedId}`;assert.equal(feed!.shared_homepage.detail.validated,true);
 for(const id of [p.pub,p.privateRun]){const results=await sql`SELECT id FROM operation_results WHERE run_id=${id} AND kind='xiaohongshu_work'`;for(const r of results){await agentKeyXiaohongshuEvidence(sql,await xiaohongshuResultSnapshot(sql,r.id));if(id===p.privateRun)await assert.rejects(importXiaohongshuResult(r.id,{sourceId:'arbitrary-public-source',reason:'must refuse'},'admin',randomUUID()),/Private column/);}}
 for(const [u,c] of [[users[0]!,p.a.id],[users[1]!,p.b.id]] as const){const items=await listItems(u,c,{});assert.equal(items.items.length,1);assert.equal(items.items[0]!.excerpt,'安全摘要');assert.equal(items.items[0]!.publishedAt,null);}
 const [stored]=await sql`SELECT * FROM account_feed_items WHERE feed_id=${p.feedId}`;
 const [article]=await sql`SELECT a.* FROM operation_results z JOIN articles a ON a.id=z.article_id WHERE z.run_id=${p.pub} LIMIT 1`;
 assert.deepEqual(stored!.media,article!.media);assert.equal(stored!.content_kind,'image');assert.equal(stored!.title,article!.title);assert.equal(stored!.excerpt,article!.body_text);assert.equal(stored!.original_url,article!.url);assert.ok(stored!.original_url.endsWith('?xsec_token=synthetic&xsec_source=test'));assert.equal(stored!.material_identity_key,article!.identity_key);assert.deepEqual(stored!.media,[]);
 await assert.rejects(listItems(users[1]!,p.a.id,{}));
 const [priv]=await sql`SELECT count(*)::int n FROM operation_results WHERE run_id=${p.privateRun} AND article_id IS NOT NULL`;assert.equal(priv!.n,0);
 const ids=[feed!.shared_homepage.receiptId,feed!.shared_homepage.detail.receiptId];const attempts=await sql`SELECT * FROM receipt_attempts WHERE receipt_id IN ${sql(ids)}`;assert.equal(attempts.length,2);assert.ok(attempts.every(a=>a.owner_kind==='system'&&Number(a.cost)===0.0516&&a.cost_basis==='estimated'&&a.usage.chargedCredits===2));
 await removeAccount(users[0]!,p.a.id,p.feedId,{editVersion:2});assert.equal((await listItems(users[0]!,p.a.id,{})).items.length,0);assert.equal((await listItems(users[1]!,p.b.id,{})).items.length,1);
 const [wallet]=await sql`SELECT count(*)::int n FROM member_credit_entries WHERE user_id IN ${sql(users)}`;assert.equal(wallet!.n,0);
});
test('persisted list response resumes with valves closed; later detail uses same retained parent',async()=>{const p=await pair(),r=await row(p.privateRun),e=await sql.begin(tx=>claimRun(tx,{runId:r.id,stepVersion:r.step_version,generation:r.generation},randomUUID()));const before=calls.length;await querySharedAgentKey(e,xiaohongshuPostsRoute,{user_id:p.uid,cursor:''});process.env.AGENTKEY_CALLS_ENABLED='false';assert.equal((await step(p.privateRun)).step_version,2);assert.equal(calls.length,before+1);process.env.AGENTKEY_CALLS_ENABLED='true';assert.equal((await finish(p.privateRun)).status,'completed');assert.equal((await finish(p.pub)).status,'completed');assert.equal(calls.length,before+2);});
test('winner cancellation preserves physical success for eligible public consumer',async()=>{const p=await pair(),before=calls.length;hold=gate();arrived=gate();const flight=step(p.privateRun);await arrived.promise;await removeAccount(users[0]!,p.a.id,p.feedId,{editVersion:2});await removeAccount(users[1]!,p.b.id,p.feedId,{editVersion:2});hold.open(undefined);await flight;hold=null;arrived=null;assert.equal((await finish(p.pub)).status,'completed');assert.equal(calls.length,before+2);const [f]=await sql`SELECT shared_homepage FROM account_feeds WHERE id=${p.feedId}`;assert.equal(f!.shared_homepage.validated,true);assert.equal((await listItems(users[0]!,p.a.id,{})).items.length,0);});
for(const failure of ['429','business'])test(`${failure}: another consumer and manual resume cannot repurchase`,async()=>{const p=await pair(),before=calls.length;mode=failure;await step(p.privateRun);await step(p.pub);await resume(p.privateRun);await step(p.privateRun);assert.equal(calls.length,before+1);const r=await row(p.privateRun);assert.equal(r.status,'needs_review');const [receipt]=await sql`SELECT attempts FROM receipts WHERE id=${r.current_receipt_id}`;assert.equal(receipt!.attempts,1);assert.equal((await releaseOperationReceipt(r.current_receipt_id)).released,false);mode='';});
for(const failure of ['wrong-author','wrong-note','wrong-url'])test(`${failure}: detail rejected and not repurchased by second consumer`,async()=>{const p=await pair(),before=calls.length;await step(p.pub);await step(p.privateRun);mode=failure;await step(p.privateRun);await step(p.pub);assert.equal(calls.length,before+2);assert.equal((await row(p.privateRun)).status,'needs_review');assert.equal((await listItems(users[0]!,p.a.id,{})).items.length,0);mode='';});
test('price missing/over cap and absent credit limit block public-first dispatch',async()=>{for(const variant of ['missing','cap','credits']){const p=await pair(),before=calls.length;if(variant==='missing')await sql`UPDATE service_prices SET source_url=NULL WHERE service='agentkey.collect' AND model=${xiaohongshuPostsRoute.tool}`;else await sql`UPDATE settings SET value=${sql.json({...limits,...(variant==='cap'?{maxAgentKeyPriceUsd:0.01}:{maxAgentKeyCredits:1})})} WHERE key='user-columns'`;await step(p.pub);assert.equal(calls.length,before);await sql`UPDATE service_prices SET source_url='https://example.invalid/approved-fixture' WHERE service='agentkey.collect' AND model=${xiaohongshuPostsRoute.tool}`;await sql`UPDATE settings SET value=${sql.json(limits)} WHERE key='user-columns'`;}});
test('zero and unknown charged credits retain distinct monetary evidence; unexpected debit stops',async()=>{for(const charge of [0,undefined,3]){const p=await pair();credits=charge;await step(p.privateRun);const r=await row(p.privateRun),[receipt]=await sql`SELECT * FROM receipts WHERE id=${r.current_receipt_id??r.input.sharedHomepage.receiptId}`;if(charge===0)assert.equal(Number(receipt!.cost),0);else assert.equal(receipt!.cost,null);assert.equal(receipt!.usage.chargedCredits,charge);if(charge===3)assert.equal(r.status,'needs_review');}credits=2;});
test('new account cannot select provider/redId; legacy Redfox feed remains separate',async()=>{const p=await pair();await assert.rejects(addAccount(users[0]!,p.a.id,{editVersion:2,locatorKind:'redId',locator:'display'}));await assert.rejects(addAccount(users[0]!,p.a.id,{editVersion:2,locatorKind:'userid',locator:p.uid,provider:'redfox'}));const n=normalizeLocator('userid',p.uid,'XN3ULENA');const legacy=await sql.begin(tx=>ensureFeed(tx,n.locatorKind,n.locator,n.parameters,n.operationId));assert.notEqual(legacy.id,p.feedId);assert.equal(legacy.provider,'redfox');});

for(const detail of [false,true])test(`${detail?'detail':'list'} unknown stays governed, blocks new window and preserves its parent`,async()=>{
 const p=await pair();if(detail)await step(p.privateRun);
 const r=await row(p.privateRun),e=await sql.begin(tx=>claimRun(tx,{runId:r.id,stepVersion:r.step_version,generation:r.generation},randomUUID())),before=calls.length;
 await assert.rejects(querySharedAgentKey(e,detail?xiaohongshuDetailRoute:xiaohongshuPostsRoute,detail?{note_id:`note-${p.uid}`}:{user_id:p.uid,cursor:''},{fetch:async(input,init)=>{const response=await fetch(input,init);if(typeof init?.body==='string'&&JSON.parse(init.body).method==='tools/call')throw new Error('synthetic lost response after send');return response;}}));
 const current=await row(p.privateRun);const [receipt]=await sql`SELECT status FROM receipts WHERE id=${current.current_receipt_id}`;assert.equal(receipt!.status,'unknown');
 await sql`UPDATE receipts SET updated_at=now()-interval '2 days' WHERE id=${current.current_receipt_id}`;
 assert.equal((await releaseOperationReceipt(current.current_receipt_id)).released,false);
 const snapshot=async()=>({receipt:await sql`SELECT status,attempts,error FROM receipts WHERE id=${current.current_receipt_id}`,attempts:await sql`SELECT attempt,status,error FROM receipt_attempts WHERE receipt_id=${current.current_receipt_id} ORDER BY attempt`,run:await sql`SELECT status,generation,step_version,job_id,next_attempt_at FROM operation_runs WHERE id=${p.privateRun}`});
 const beforeRelease=await snapshot();
 assert.deepEqual(await releaseOperationReceipt(current.current_receipt_id,true),{released:false,requeued:0});assert.deepEqual(await snapshot(),beforeRelease);
 const [round]=await sql`SELECT shared_homepage FROM account_feeds WHERE id=${p.feedId}`;
 await sql`UPDATE account_feeds SET shared_homepage='{}'::jsonb WHERE id=${p.feedId}`;
 try{assert.deepEqual(await releaseOperationReceipt(current.current_receipt_id,true),{released:false,requeued:0});assert.deepEqual(await snapshot(),beforeRelease);}finally{await sql`UPDATE account_feeds SET shared_homepage=${sql.json(round!.shared_homepage)} WHERE id=${p.feedId}`;}
 if(detail)await sql`UPDATE account_feeds SET shared_homepage=jsonb_set(shared_homepage,'{sampledAt}',to_jsonb((now()-interval '2 days')::text)) WHERE id=${p.feedId}`;
 await step(p.pub);if(detail)await step(p.pub);assert.equal(calls.length,before+1);
 const [feed]=await sql`SELECT shared_homepage FROM account_feeds WHERE id=${p.feedId}`;assert.equal(feed!.shared_homepage.window,current.input.sharedHomepage.window);
 if(detail){assert.ok(current.progress.retainedReceiptIds.includes(current.input.sharedHomepage.receiptId));assert.equal(feed!.shared_homepage.detail.receiptId,current.current_receipt_id);}
});
test('missing detail original link is skipped without a synthetic URL',async()=>{const p=await pair();await step(p.privateRun);mode='missing-url';assert.equal((await step(p.privateRun)).status,'completed');assert.equal((await listItems(users[0]!,p.a.id,{})).items.length,0);mode='';});

test('detail winner cancellation retains success and public delivery uses its own list parent',async()=>{
 const p=await pair(),before=calls.length;await step(p.privateRun);await step(p.pub);hold=gate();arrived=gate();const flight=step(p.privateRun);await arrived.promise;
 await removeAccount(users[0]!,p.a.id,p.feedId,{editVersion:2});await removeAccount(users[1]!,p.b.id,p.feedId,{editVersion:2});hold.open(undefined);await flight;hold=null;arrived=null;
 assert.equal((await finish(p.pub)).status,'completed');assert.equal(calls.length,before+2);
 const [f]=await sql`SELECT shared_homepage FROM account_feeds WHERE id=${p.feedId}`;assert.equal(f!.shared_homepage.detail.validated,true);
});
test('public subscriber stopped after list cannot import; private consumer remains eligible',async()=>{
 const p=await pair(),before=calls.length;await step(p.pub);await sql`UPDATE collection_subscriptions SET enabled=false,execution_version=execution_version+1 WHERE id=${p.sub}`;
 await step(p.pub);assert.equal((await finish(p.privateRun)).status,'completed');assert.equal(calls.length,before+2);assert.equal((await listItems(users[1]!,p.b.id,{})).items.length,1);
 const [pub]=await sql`SELECT count(*)::int n FROM operation_results WHERE run_id=${p.pub} AND article_id IS NOT NULL`;assert.equal(pub!.n,0);
});

test('legacy in-flight AgentKey collection blocks new purchase without adopting old receipts',async()=>{
 const p=await pair(),before=calls.length;
 await sql`UPDATE operation_runs SET input=input-'sharedHomepageVersion'-'sharedIntervalMinutes'-'sharedLastSample' WHERE id=${p.pub}`;
 await step(p.privateRun);assert.equal(calls.length,before);assert.match(String((await row(p.privateRun)).wait_reason),/Legacy AgentKey/);
 assert.equal((await finish(p.pub)).status,'completed');assert.equal(calls.length,before+2);
 assert.equal((await finish(p.privateRun)).status,'completed');assert.equal(calls.length,before+4);
 const [old]=await sql`SELECT receipt_id FROM operation_results WHERE run_id=${p.pub} AND step_version=1 LIMIT 1`;assert.notEqual((await row(p.privateRun)).input.sharedHomepage.receiptId,old!.receipt_id);
});

test('canonical homepage and known user ID share one feed; share parameters never persist or buy',async()=>{
 const before=calls.length,uid=randomUUID().replaceAll('-',''),c=await createColumn(users[0]!,{name:'主页输入',platform:'xiaohongshu',creationKey:randomUUID()});
 const home=await addAccount(users[0]!,c.id,{editVersion:1,locatorKind:'authorUrl',locator:`https://www.xiaohongshu.com/user/profile/${uid}?xsec_token=synthetic-secret&xsec_source=share`});
 const direct=await addAccount(users[0]!,c.id,{editVersion:2,locatorKind:'userid',locator:uid});assert.equal(home.feedId,direct.feedId);assert.equal(direct.editVersion,2);
 const [f]=await sql`SELECT provider,locator_kind,normalized_locator,validated_config,shared_homepage FROM account_feeds WHERE id=${home.feedId}`;
 assert.equal(f!.provider,'agentkey');assert.equal(f!.locator_kind,'userid');assert.equal(f!.normalized_locator,uid);assert.deepEqual(f!.validated_config,{user_id:uid,cursor:''});assert.doesNotMatch(JSON.stringify(f),/synthetic-secret|xsec_token|xsec_source/);
 for(const value of [`https://www.xiaohongshu.com.evil/user/profile/${uid}`,`https://www.xiaohongshu.com@evil.test/user/profile/${uid}`,`https://evil.test/user/profile/${uid}`,'https://xhslink.com/a/test','昵称',`http://www.xiaohongshu.com/user/profile/${uid}`,`https://www.xiaohongshu.com/user/profile/${uid}#fragment`])assert.throws(()=>normalizeAgentKeyLocator('authorUrl',value));
 assert.throws(()=>normalizeAgentKeyLocator('userid','用户昵称'));assert.throws(()=>normalizeAgentKeyLocator('redId','display-id'));assert.equal(calls.length,before);
});
