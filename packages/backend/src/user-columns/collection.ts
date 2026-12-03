import {AGENTKEY_SHARED_VERSION} from './agentkey-page.ts';
import {xiaohongshuPostsRoute} from '../providers/agentkey/xiaohongshu-contract.ts';
import {wechatArticleUrl} from '../providers/redfox/wechat.ts';
import {collectedDouyin,collectedXiaohongshu,collectedWechat} from '../content/collected-work.ts';
import {savePrivateWork} from './delivery.ts';
import {columnOperationId} from './recipe.ts';
import {sql} from '../db.ts';
import {createRun,requireExecution,saveResult,advanceRun,type Execution,type RunRow} from '../providers/operations/store.ts';
import {queueOperationStep} from '../providers/operations/queue.ts';
import {querySharedHomepage} from './shared-page.ts';
import {COLUMN_OPERATION,columnSettings,feedDemand} from './store.ts';
import {douyinVideoId,xiaohongshuNoteId,identityKeyForUrl} from '../lib/url.ts';
import {redfoxDouyinHasVideo} from '../providers/redfox/video-media.ts';
export async function scheduleUserColumns(){
 const l=await columnSettings();if(!l?.enabled||process.env.COLLECT_ENABLED==='false')return {scheduled:0};
 const feeds=await sql`SELECT f.id FROM account_feeds f LEFT JOIN operation_runs r ON r.id=f.active_run_id WHERE f.next_run_at<=now() AND (f.active_run_id IS NULL OR r.status IN ('completed','failed')) AND EXISTS(SELECT 1 FROM user_column_accounts a JOIN user_columns c ON c.id=a.column_id JOIN site_users u ON u.id=c.owner_user_id WHERE a.feed_id=f.id AND c.deleted_at IS NULL AND u.status='active') ORDER BY f.next_run_at LIMIT 100`;
 let scheduled=0;
 for(const feed of feeds)await sql.begin(async tx=>{
  await tx`SELECT pg_advisory_xact_lock(hashtext('user-columns:lifecycle'))`;
  const [f]=await tx`SELECT * FROM account_feeds WHERE id=${feed.id} FOR UPDATE`;
  if(!f||!await feedDemand(tx,f.id))return;
  if(f.active_run_id){const [r]=await tx`SELECT status FROM operation_runs WHERE id=${f.active_run_id}`;if(r&&!['completed','failed'].includes(r.status))return;}
  const run=await createRun(tx,{actor:'scheduler',commandKey:`user-columns:${f.id}:${f.next_run_at.toISOString()}`,provider:f.provider,operationKey:COLUMN_OPERATION,contractVersion:1,stepKey:f.provider==='agentkey'?xiaohongshuPostsRoute.stepKey:'user-columns.douyin.page',input:{...(f.provider==='agentkey'?{platform:'xiaohongshu',tool:xiaohongshuPostsRoute.tool,upstream:'TikHub',sharedHomepageVersion:AGENTKEY_SHARED_VERSION,enrichDetails:true,detailOperationId:'KR1LPTBF'}:{}),operationId:f.operation_id,feedId:f.id,feedVersion:f.execution_version,parameters:f.validated_config,mode:'collection',intervalMinutes:l.intervalMinutes,retentionDays:l.retentionDays,sharedLastSample:f.last_success_at?.toISOString()??null},limits:{pages:1,items:20,details:f.provider==='agentkey'?1:0,retries:0}});
  await tx`UPDATE account_feeds SET active_run_id=${run.id} WHERE id=${f.id}`;
  await queueOperationStep(tx,run.id);scheduled++;
 });
 return {scheduled};
}
export async function executeColumnCollection(e:Execution,run:RunRow){
 const operationId=columnOperationId(run.input.operationId);
 const response=await querySharedHomepage(e,run.input.parameters as Record<string,unknown>);
 await sql.begin(async tx=>{
  const current=await requireExecution(tx,e);const feedId=String(current.input.feedId);
  let kept=0,skipped=0;
  const resultId=await saveResult(tx,e,{itemKey:'homepage',kind:'private_feed_page',data:{operationId,count:response.results.length},receiptId:response.receiptId});
  for(const item of response.results.slice(0,20)){
   const record=item.data.record as Record<string,unknown>,url=typeof item.data.url==='string'?item.data.url:null;
   let identity:string|null=null;
   if(operationId==='8IQD0BJC'){const address=wechatArticleUrl(url);if(item.kind==='wechat_work'&&address)identity=identityKeyForUrl(address.url);}
   else if(operationId==='XN3ULENA'){const native=url?xiaohongshuNoteId(url):null;if(item.kind==='xiaohongshu_work'&&native&&native===item.data.workId)identity=`xiaohongshu:noteId:${native}`;}
   else{const native=url?douyinVideoId(url):null;if(item.kind==='douyin_work'&&native&&native===item.data.workId&&redfoxDouyinHasVideo(operationId,record))identity=`douyin:aweme_id:${native}`;}
   if(!identity||!url){skipped++;continue;}
   const input={provider:'redfox',operationId,record,url,title:String(item.data.title)};
   const work=operationId==='8IQD0BJC'?collectedWechat(input):operationId==='XN3ULENA'?collectedXiaohongshu(input):collectedDouyin({...input,hasVideo:true});
   await savePrivateWork(tx,work,{feedId,sampledAt:response.shared.sampledAt!,retentionDays:Number(run.input.retentionDays),runId:run.id,receiptId:response.receiptId,resultId});
   kept++;
  }
  await tx`UPDATE operation_results SET data=data||${tx.json({kept,skipped})} WHERE id=${resultId}`;
  await tx`UPDATE account_feeds SET last_success_at=${response.shared.sampledAt!},next_run_at=now()+${Number(run.input.intervalMinutes)}*interval '1 minute',progress=${tx.json({kept,skipped})} WHERE id=${feedId} AND active_run_id=${run.id}`;
  await advanceRun(tx,e,null);
  await tx`UPDATE account_feeds SET active_run_id=NULL WHERE id=${feedId} AND active_run_id=${run.id}`;
 });
}
