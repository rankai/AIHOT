import {queryXiaohongshu} from '../providers/redfox/xiaohongshu-parser.ts';
import {xiaohongshuOperations} from '../providers/redfox/xiaohongshu-contract.ts';
import {queryWechat} from '../providers/redfox/wechat.ts';
import {wechatOperations} from '../providers/redfox/wechat-contract.ts';
import {columnOperationId,recipePlatform,type ColumnOperationId} from './recipe.ts';
import {logicalKeyFor} from "../providers/receipts.ts";
import {randomUUID} from 'node:crypto';
import {sql,type Tx,type Db} from '../db.ts';
import {sha256,stableJson} from '../lib/ids.ts';
import {redfoxBaseUrl,RedfoxDisabledError,RedfoxResponseError} from '../providers/redfox/client.ts';
import {queryDouyin} from '../providers/redfox/douyin.ts';
import {douyinOperations} from '../providers/redfox/douyin-contract.ts';
import {receiptOptions,requireExecution,lockRunAdmission,lockRun,type Execution,type RunRow} from '../providers/operations/store.ts';
import {COLUMN_OPERATION,columnSettings,ensureFeed,normalizeLocator} from './store.ts';
export interface SharedPage {fingerprint:string;window:string;feedId:string;selectedAt:string;receiptId?:number;attempt?:number;sampledAt?:string;validated?:boolean}
export function sharedRecipe(parameters:Record<string,unknown>,operation:unknown='QEQLCKD6'){try{const op=columnOperationId(operation),kinds=(op==='QSL2ZSXM'?['uniqueName']:op==='XN3ULENA'?['redId','userid']:op==='8IQD0BJC'?['account','wxId']:['accountId','authorUrl','secUserId']).filter(k=>parameters[k]!==undefined);if(kinds.length!==1)return null;const kind=kinds[0]!,n=normalizeLocator(op==='QSL2ZSXM'?'accountId':kind,parameters[kind],op);return stableJson(n.parameters)===stableJson(parameters)?n:null;}catch{return null;}}
export async function sharedEnabled(db:Db=sql){return (await columnSettings(db))?.enabled===true;}
function fingerprint(parameters:Record<string,unknown>,base=redfoxBaseUrl(),operation:ColumnOperationId='QEQLCKD6'){return sha256(stableJson({platform:recipePlatform(operation),provider:'redfox',base,path:operation==='XN3ULENA'?xiaohongshuOperations[operation].path:operation==='8IQD0BJC'?wechatOperations[operation].path:douyinOperations[operation].path,accessScope:'site-redfox-collectors',dataset:['QEQLCKD6','XN3ULENA'].includes(operation)?'premium':'wide',contractVersion:1,parameters}));}
export async function chooseSharedPage(e:Execution,parameters:Record<string,unknown>):Promise<SharedPage>{
 return sql.begin(async tx=>{
  const run=await requireExecution(tx,e);
  const frozen=run.input.sharedHomepage as SharedPage|undefined;if(frozen)return frozen;
  const operation=columnOperationId(run.input.operationId),recipe=sharedRecipe(parameters,operation);if(!recipe)throw new Error('Not a compatible shared homepage');
  const legacy=await tx`SELECT r.id FROM operation_runs r WHERE r.provider='redfox' AND ((r.operation_key='redfox.platform.collection' AND r.input->>'operationId'=${operation} AND r.input->'parameters'=${tx.json(parameters as never)}) OR (r.operation_key='redfox.wechat.collection' AND ${operation}='8IQD0BJC' AND r.input->>'library'='wide' AND (r.input->'mapping'->'parameters'||'{"offset":0,"sortType":"2"}'::jsonb)=${tx.json(parameters as never)}))
   AND NOT(r.input ? 'sharedHomepageVersion') AND r.id<>${run.id}
   AND (r.status IN ('active','waiting','needs_review') OR EXISTS(SELECT 1 FROM receipts p WHERE p.id=r.current_receipt_id AND p.status IN ('pending','unknown'))) LIMIT 1`;
  if(legacy.length)throw new RedfoxDisabledError('Legacy homepage still in progress; finish reconciliation before sharing');
  const feed=await ensureFeed(tx,recipe.locatorKind,recipe.locator,parameters,operation),fp=fingerprint(parameters,redfoxBaseUrl(),operation);
  const [locked]=await tx`SELECT shared_homepage FROM account_feeds WHERE id=${feed.id} FOR UPDATE`;
  let round=locked!.shared_homepage as SharedPage;
  if(round.fingerprint&&round.fingerprint!==fp){
   const [receipt]=round.receiptId?await tx`SELECT status FROM receipts WHERE id=${round.receiptId}`:[];
   if(!round.receiptId||!receipt||!['received','completed'].includes(receipt.status)||!round.validated)throw new RedfoxDisabledError('Previous homepage requires reconciliation before changing recipe');
  }
  // A run consumes at most one frozen round. Public frequency is independent of the private daily cadence.
  const interval=run.operation_key===COLUMN_OPERATION?Number(run.input.intervalMinutes):Number(run.input.sharedIntervalMinutes);
  const lastConsumed=String(run.input.sharedLastSample??'');
  const fresh=round.validated&&round.sampledAt&&Date.parse(round.sampledAt)>Date.parse(lastConsumed||'1970-01-01')&&Date.parse(round.sampledAt)>=Date.now()-interval*60_000;
  const [physical]=round.receiptId?await tx`SELECT status FROM receipts WHERE id=${round.receiptId}`:[];
  const unresolved=round.fingerprint===fp&&(!round.validated||['pending','unknown'].includes(physical?.status));
  if(round.fingerprint!==fp||!unresolved&&!fresh)round={fingerprint:fp,window:`user-columns-homepage:${fp}:${randomUUID()}`,feedId:feed.id,selectedAt:new Date().toISOString()};
  await tx`UPDATE account_feeds SET shared_homepage=${tx.json(round as never)} WHERE id=${feed.id}`;
  await tx`UPDATE operation_runs SET input=input||${tx.json({sharedHomepage:round} as never)} WHERE id=${run.id}`;
  return round;
 });
}
async function privateCallAdmission(tx:Tx,run:RunRow,receiptId:number){
 const l=await columnSettings(tx);if(!l?.enabled)throw new RedfoxDisabledError('Private column collection is not enabled');
 const operation=columnOperationId(run.input.operationId);
 const [price]=await tx`SELECT per_request FROM service_prices WHERE service='redfox.collect' AND model=${operation} AND currency='CNY' AND per_request IS NOT NULL AND per_request>=0 AND source_url IS NOT NULL AND source_url<>''`;
 if(!price||Number(price.per_request)>l.maxPriceCny)throw new RedfoxDisabledError('Private column price is missing or exceeds its approved limit');
 const [attempt]=await tx`SELECT price_snapshot FROM receipt_attempts WHERE receipt_id=${receiptId} ORDER BY attempt DESC LIMIT 1`;
 const frozen=attempt?.price_snapshot;
 if(frozen?.state!=='ready'||frozen.service!=='redfox.collect'||frozen.model!==operation||frozen.currency!=='CNY'||Number(frozen.perRequest)!==Number(price.per_request)||frozen.sourceUrl==null)throw new RedfoxDisabledError('Private column price changed before admission');
 const [count]=await tx`SELECT count(*)::int AS n FROM receipt_attempts a JOIN operation_runs r ON r.id=a.operation_run_id WHERE r.operation_key=${COLUMN_OPERATION} AND a.origin='live' AND a.started_at>now()-interval '1 day'`;
 // onReceipt(call) executes after creating the new attempt, inside the budget lock/transaction.
 if(count!.n>l.callsPerDay)throw new RedfoxDisabledError('Private column daily call limit exhausted');
}
export async function querySharedHomepage(e:Execution,parameters:Record<string,unknown>){
 const round=await chooseSharedPage(e,parameters),base=receiptOptions(e);
 const [run]=await sql`SELECT input FROM operation_runs WHERE id=${e.runId}`;
 const operation=columnOperationId(run!.input.operationId);
 const query=operation==='XN3ULENA'?(p:Record<string,unknown>,w:string,o:Parameters<typeof queryDouyin>[3])=>queryXiaohongshu(operation,p,w,o,'collect'):operation==='8IQD0BJC'?(p:Record<string,unknown>,w:string,o:Parameters<typeof queryDouyin>[3])=>queryWechat(operation,p,w,o,'collect'):(p:Record<string,unknown>,w:string,o:Parameters<typeof queryDouyin>[3])=>queryDouyin(operation,p,w,o,'collect');
 const response=await query(parameters,round.window,{
  beforeClaim:async tx=>{const context=await base.beforeClaim!(tx);await tx`SELECT id FROM account_feeds WHERE id=${round.feedId} FOR UPDATE`;return {...context,ownerKind:'system',ownerUserId:null,budgetScope:null};},
  onReceipt:async(tx,id,info)=>{
   await base.onReceipt!(tx,id,info);
   const [run]=await tx<RunRow[]>`SELECT * FROM operation_runs WHERE id=${e.runId}`;
   if(info.kind==='call'&&run!.operation_key===COLUMN_OPERATION)await privateCallAdmission(tx,run!,id);
   const [r]=await tx`SELECT attempts FROM receipts WHERE id=${id}`;
   const bound={...round,receiptId:id,attempt:Number(r!.attempts)};
   await tx`UPDATE operation_runs SET input=jsonb_set(input,'{sharedHomepage}',${tx.json(bound as never)}) WHERE id=${e.runId}`;
   await tx`UPDATE account_feeds SET shared_homepage=shared_homepage||${tx.json({receiptId:id,attempt:Number(r!.attempts)})} WHERE id=${round.feedId} AND shared_homepage->>'window'=${round.window}`;
  }
 });
 validateListAuthors(operation,parameters,response.results);
 // Only a schema-validated, successful business response (including an explicit empty list) is fresh.
 const [attempt]=await sql`SELECT started_at FROM receipt_attempts WHERE receipt_id=${response.receiptId} AND attempt=${response.attempt}`;
 const complete={...round,receiptId:response.receiptId,attempt:response.attempt,sampledAt:attempt!.started_at.toISOString(),validated:true};
 await sql.begin(async tx=>{
  // Physical success survives consumer cancellation. Match recovery's business-run → feed
  // order without requireExecution's eligibility fence (delivery checks that separately).
  await lockRunAdmission(tx,[e.runId]);
  await lockRun(tx,e.runId);
  await tx`UPDATE account_feeds SET shared_homepage=shared_homepage||${tx.json(complete as never)} WHERE id=${round.feedId} AND shared_homepage->>'window'=${round.window}`;
  await tx`UPDATE operation_runs SET input=jsonb_set(input,'{sharedHomepage}',${tx.json(complete as never)}) WHERE id=${e.runId} AND input->'sharedHomepage'->>'window'=${round.window}`;
 });
 return {...response,shared:complete};
}
/** Validate new proof without weakening the historical own-page proof. */
export async function validateSharedProof(db:Db,input:Record<string,any>,receiptId:number){
 const operation=columnOperationId(input.operationId);
 const proof=input.sharedHomepage as SharedPage|undefined;if(!proof)return;
 const [receipt]=await db`SELECT request,model,status,logical_key,service,purpose FROM receipts WHERE id=${receiptId}`;
 const [attempt]=await db`SELECT id FROM receipt_attempts WHERE receipt_id=${receiptId} AND attempt=${proof.attempt??0} AND status IN ('received','completed')`;
 if(!proof.validated||proof.receiptId!==receiptId||!attempt||receipt?.model!==operation||!['received','completed'].includes(receipt.status)||receipt.request.window!==proof.window||proof.fingerprint!==fingerprint(receipt.request.input,receipt.request.base,operation)||receipt.service!=='redfox.collect'||receipt.purpose!==`redfox.${operation}`||receipt.logical_key!==logicalKeyFor({service:'redfox.collect',model:operation,purpose:`redfox.${operation}`,identity:receipt.request})||stableJson(receipt.request.input)!==stableJson(input.parameters))throw new Error('Invalid shared homepage evidence');
}

export function validateListAuthors(operation:ColumnOperationId,parameters:Record<string,unknown>,results:Array<{data:Record<string,unknown>}>){
 if(!['XN3ULENA','8IQD0BJC'].includes(operation))return;
 const seen:Record<string,string>={};
 if(operation==='XN3ULENA'&&typeof parameters.userid==='string')seen.userId=parameters.userid;
 if(operation==='8IQD0BJC'&&typeof parameters.wxId==='string')seen.wxId=parameters.wxId;
 for(const item of results){const identity=item.data.identity as Record<string,unknown>;for(const key of operation==='XN3ULENA'?['userId']:['wxId','bizInfo']){const value=identity?.[key];if(typeof value!=='string'||!value)continue;if(seen[key]&&seen[key]!==value)throw new RedfoxResponseError('Account homepage contains conflicting author evidence');seen[key]=value;}}
}
