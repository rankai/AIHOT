import {object} from '../providers/agentkey/response.ts';
import {xiaohongshuCatalogOutcome} from '../providers/agentkey/xiaohongshu-cost.ts';
import {randomUUID} from 'node:crypto';
import {sql,type Db,type Tx} from '../db.ts';
import {sha256,stableJson} from '../lib/ids.ts';
import {paidRequest,logicalKeyFor,type PaidRequestOptions} from '../providers/receipts.ts';
import {receiptOptions,requireExecution,lockRunAdmission,lockRun,type Execution,type RunRow} from '../providers/operations/store.ts';
import {agentKeyTransport,type AgentKeyTransportOptions} from '../providers/agentkey/transport.ts';
import {AGENTKEY_MCP_URL,AgentKeyConfigurationError} from '../providers/agentkey/config.ts';
import {agentKeyOutboundAllowed} from '../providers/agentkey/routes.ts';
import {xiaohongshuPostsRoute,xiaohongshuDetailRoute,xiaohongshuPostsInput,type AgentKeyXiaohongshuRoute} from '../providers/agentkey/xiaohongshu-contract.ts';
import {parseAgentKeyXiaohongshu} from '../providers/agentkey/xiaohongshu-parser.ts';
import {COLUMN_OPERATION,columnSettings,ensureFeed} from './store.ts';
export const AGENTKEY_SHARED_VERSION='agentkey-xhs-homepage-v1';
interface Physical {receiptId?:number;attempt?:number;validated?:boolean;sampledAt?:string}
export interface AgentKeyPage extends Physical {version:typeof AGENTKEY_SHARED_VERSION;fingerprint:string;window:string;feedId:string;endpoint:string;intervalMinutes:number;target?:string|null;detail?:Physical}
export function agentKeySharedCompatible(parameters:unknown,enrich:unknown,detail:unknown,limit:unknown){const p=xiaohongshuPostsInput.safeParse(parameters);return p.success&&p.data.cursor===''&&enrich===true&&detail==='KR1LPTBF'&&limit===1;}
function identity(round:AgentKeyPage,route:AgentKeyXiaohongshuRoute,params:Record<string,unknown>){return {version:AGENTKEY_SHARED_VERSION,provider:'agentkey',upstream:'TikHub',endpoint:round.endpoint,contractVersion:1,tool:route.tool,accessScope:'site-agentkey-collectors',dataset:'xiaohongshu-app-v2',window:round.window,fingerprint:round.fingerprint,params,...(route===xiaohongshuDetailRoute?{parentReceiptId:round.receiptId,parentAttempt:round.attempt}: {})};}
function fingerprint(endpoint:string,params:Record<string,unknown>,intervalMinutes:number){return sha256(stableJson({version:AGENTKEY_SHARED_VERSION,endpoint,provider:'agentkey',upstream:'TikHub',tool:xiaohongshuPostsRoute.tool,contractVersion:1,accessScope:'site-agentkey-collectors',dataset:'xiaohongshu-app-v2',params,intervalMinutes,detail:{tool:xiaohongshuDetailRoute.tool,limit:1}}));}
async function choose(e:Execution,endpoint:string):Promise<AgentKeyPage>{return sql.begin(async tx=>{
 const run=await requireExecution(tx,e);
 if(run.input.sharedHomepageVersion!==AGENTKEY_SHARED_VERSION||run.provider!=='agentkey'||run.input.operationId!=='XN3ULENA'||!agentKeySharedCompatible(run.input.parameters,run.input.enrichDetails,run.input.detailOperationId,run.limits.details))throw new Error('Unsupported shared AgentKey recipe');
 const frozen=run.input.sharedHomepage as AgentKeyPage|undefined;if(frozen){if(frozen.endpoint!==endpoint)throw new Error('Shared endpoint changed');return frozen;}
 const params=xiaohongshuPostsInput.parse(run.input.parameters),interval=Number(run.input.sharedIntervalMinutes??run.input.intervalMinutes);
 const [legacy]=await tx`SELECT r.id FROM operation_runs r WHERE r.provider='agentkey' AND r.input->>'mode'='collection' AND r.input->>'operationId'='XN3ULENA' AND r.input->'parameters'=${tx.json(params)} AND r.input->>'sharedHomepageVersion' IS DISTINCT FROM ${AGENTKEY_SHARED_VERSION} AND r.id<>${run.id} AND (r.status IN ('active','waiting','needs_review') OR EXISTS(SELECT 1 FROM receipts p WHERE (p.id=r.current_receipt_id OR r.progress->'retainedReceiptIds' @> jsonb_build_array(p.id)) AND p.status IN ('pending','unknown'))) LIMIT 1`;
 if(legacy)throw new AgentKeyConfigurationError('Legacy AgentKey homepage requires reconciliation before shared procurement');
 if(!Number.isSafeInteger(interval)||interval<=0)throw new Error('Missing shared update window');
 const feed=await ensureFeed(tx,'userid',params.user_id,params,'XN3ULENA','agentkey');
 const [locked]=await tx`SELECT shared_homepage FROM account_feeds WHERE id=${feed.id} FOR UPDATE`;
 let round=locked!.shared_homepage as AgentKeyPage;const fp=fingerprint(endpoint,params,interval);
 const unresolved=round.window&&(!round.validated||(round.target&&!round.detail?.validated));
 if(round.window&&round.fingerprint!==fp&&unresolved)throw new Error('Previous shared recipe requires reconciliation');
 const fresh=round.sampledAt&&Date.parse(round.sampledAt)>Date.parse(String(run.input.sharedLastSample??'1970-01-01'))&&Date.parse(round.sampledAt)>=Date.now()-interval*60_000;
 if(!round.window||!unresolved&&(!fresh||round.fingerprint!==fp))round={version:AGENTKEY_SHARED_VERSION,fingerprint:fp,window:`agentkey-xhs:${randomUUID()}`,feedId:feed.id,endpoint,intervalMinutes:interval};
 await tx`UPDATE account_feeds SET shared_homepage=${tx.json(round as never)} WHERE id=${feed.id}`;
 await tx`UPDATE operation_runs SET input=jsonb_set(input,'{sharedHomepage}',${tx.json(round as never)}) WHERE id=${run.id}`;
 return round;
});}
async function admission(tx:Tx,run:RunRow,id:number,tool:string){
 const limits=await columnSettings(tx);
 if(!limits?.enabled||!limits.maxAgentKeyPriceUsd||!limits.maxAgentKeyCredits||limits.maxAgentKeyCredits<2)throw new AgentKeyConfigurationError('AgentKey shared collection limits are missing');
 const [a]=await tx`SELECT price_snapshot FROM receipt_attempts WHERE receipt_id=${id} ORDER BY attempt DESC LIMIT 1`;
 const price=a?.price_snapshot;
 if(price?.state!=='ready'||price.service!=='agentkey.collect'||price.model!==tool||price.currency!=='USD'||typeof price.perRequest!=='string'||!/^\d+(?:\.\d+)?$/.test(price.perRequest)||!price.sourceUrl||!price.verifiedOn||Number(price.perRequest)>limits.maxAgentKeyPriceUsd)throw new AgentKeyConfigurationError('AgentKey shared price missing, changed, or above approved USD limit');
 const [current]=await tx`SELECT per_request::text,currency,source_url,verified_on::text FROM service_prices WHERE service='agentkey.collect' AND model=${tool}`;
 if(!current||current.currency!==price.currency||Number(current.per_request)!==Number(price.perRequest)||current.source_url!==price.sourceUrl||current.verified_on!==price.verifiedOn)throw new AgentKeyConfigurationError('AgentKey price changed before admission');
 const [count]=await tx`SELECT count(*)::int AS n FROM receipt_attempts a JOIN operation_runs r ON r.id=a.operation_run_id WHERE (r.operation_key=${COLUMN_OPERATION} OR r.input->>'sharedHomepageVersion'=${AGENTKEY_SHARED_VERSION}) AND a.origin='live' AND a.started_at>now()-interval '1 day'`;
 if(count!.n>limits.callsPerDay)throw new AgentKeyConfigurationError('Shared collection daily call limit exhausted');
}
/** Fixed recipe only. Old run-scoped AgentKey request identities and retries are untouched. */
export async function querySharedAgentKey(e:Execution,route:AgentKeyXiaohongshuRoute,params:Record<string,unknown>,options:AgentKeyTransportOptions&{onReceipt?:PaidRequestOptions['onReceipt']}={}){
 let transport:ReturnType<typeof agentKeyTransport>|undefined;
 const endpoint=new URL((options.env??process.env).AGENTKEY_MCP_URL??AGENTKEY_MCP_URL).href;
 const round=await choose(e,endpoint),detail=route===xiaohongshuDetailRoute;
 if(route!==xiaohongshuPostsRoute&&!detail)throw new Error('Unsupported shared route');
 const [run]=await sql<RunRow[]>`SELECT * FROM operation_runs WHERE id=${e.runId}`;
 if(stableJson(params)!==stableJson(detail?{note_id:round.target}:run!.input.parameters)||detail&&(!round.validated||!round.receiptId||!round.target))throw new Error('Shared query differs from frozen recipe');
 const request=identity(round,route,params),base=receiptOptions(e);
 const result=await paidRequest({service:'agentkey.collect',purpose:route.operationKey,model:route.tool,subject:round.window,identity:request,requestSummary:request,estimatedUsage:{estimatedCredits:2},costIdentity:{billingProvider:'agentkey',upstreamProvider:'TikHub',operation:route.tool,model:null}},({priceSnapshot})=>xiaohongshuCatalogOutcome(route.tool,priceSnapshot,()=>transport!.execute(params,route)) ,{
  beforeClaim:async tx=>{const context=await base.beforeClaim!(tx);await tx`SELECT id FROM account_feeds WHERE id=${round.feedId} FOR UPDATE`;return {...context,ownerKind:'system',ownerUserId:null,budgetScope:null};},
  onReceipt:async(tx,id,info)=>{
   const [receipt]=await tx`SELECT attempts FROM receipts WHERE id=${id}`;
   // paidRequest's legacy failed-claim path is rolled back before any dispatch.
   if(Number(receipt!.attempts)!==1)throw new Error('Shared receipt cannot be repurchased');
   if(info.kind==='call'){
    if(!agentKeyOutboundAllowed(run!,options.env))throw new AgentKeyConfigurationError('AgentKey calls disabled for this execution');
    transport=agentKeyTransport(options);
    await admission(tx,run!,id,route.tool);
   }
   await base.onReceipt!(tx,id,info);await options.onReceipt?.(tx,id,info);
   const physical={receiptId:id,attempt:1};
   await mergePhysical(tx,round,detail,physical);
   await tx`UPDATE operation_runs SET input=jsonb_set(input,'{sharedHomepage}',${tx.json(round as never)}) WHERE id=${e.runId}`;
  }
 });
 const [receipt]=await sql`SELECT usage FROM receipts WHERE id=${result.receiptId}`;
 if(receipt!.usage?.chargedCredits!==undefined&&![0,2].includes(receipt!.usage.chargedCredits))throw new Error('Unexpected AgentKey credit debit; reconciliation required');
 const page=parseAgentKeyXiaohongshu(result.response,route,params);
 if(detail)validateDetailAuthors(result.response,String((run!.input.parameters as Record<string,unknown>).user_id));
 const [attempt]=await sql`SELECT started_at FROM receipt_attempts WHERE receipt_id=${result.receiptId} AND attempt=${result.attempt}`;
 const completed={receiptId:result.receiptId,attempt:result.attempt,validated:true,sampledAt:attempt!.started_at.toISOString()};
 if(detail)round.detail=completed;else {Object.assign(round,completed);round.target=page.candidates.find(c=>c.kind==='xiaohongshu_work')?.data.workId as string??null;}
 // Persist physical success independently of the winning consumer's continued authorization.
 await sql.begin(async tx=>{await lockRunAdmission(tx,[e.runId]);await lockRun(tx,e.runId);await mergePhysical(tx,round,detail,completed);await tx`UPDATE operation_runs SET input=jsonb_set(input,'{sharedHomepage}',${tx.json(round as never)}) WHERE id=${e.runId}`;});
 return {...result,page,shared:round};
}
export async function validateSharedAgentKeyProof(db:Db,input:Record<string,any>,receiptId:number,route:AgentKeyXiaohongshuRoute,params:Record<string,unknown>){
 const round=input.sharedHomepage as AgentKeyPage,detail=route===xiaohongshuDetailRoute,physical=detail?round?.detail:round;
 if(!agentKeySharedCompatible(input.parameters,input.enrichDetails,input.detailOperationId,1)||Number(input.sharedIntervalMinutes??input.intervalMinutes)!==round?.intervalMinutes||input.sharedHomepageVersion!==AGENTKEY_SHARED_VERSION||round?.version!==AGENTKEY_SHARED_VERSION||!physical?.validated||physical.receiptId!==receiptId||round.fingerprint!==fingerprint(round.endpoint,input.parameters,round.intervalMinutes)||stableJson(params)!==stableJson(detail?{note_id:round.target}:input.parameters))throw new Error('Invalid shared AgentKey proof');
 const request=identity(round,route,params),key=logicalKeyFor({service:'agentkey.collect',purpose:route.operationKey,model:route.tool,identity:request});
 const [receipt]=await db`SELECT * FROM receipts WHERE id=${receiptId}`;
 const [attempt]=await db`SELECT id FROM receipt_attempts WHERE receipt_id=${receiptId} AND attempt=${physical.attempt??0} AND status IN ('received','completed')`;
 if(detail)validateDetailAuthors(receipt?.response,String(input.parameters.user_id));
 if(!attempt||receipt?.logical_key!==key||receipt.subject!==round.window||receipt.service!=='agentkey.collect'||receipt.purpose!==route.operationKey||receipt.model!==route.tool||stableJson(receipt.request)!==stableJson(request)||!['received','completed'].includes(receipt.status))throw new Error('Receipt does not prove shared AgentKey query');
}

/** Feed lock serializes monotone physical evidence: late list reuse cannot erase detail. */
async function mergePhysical(tx:Tx,round:AgentKeyPage,detail:boolean,physical:Physical){
 const [row]=await tx`SELECT shared_homepage FROM account_feeds WHERE id=${round.feedId} FOR UPDATE`;
 const current=row!.shared_homepage as AgentKeyPage;
 if(current.window!==round.window)return;
 const previous=detail?current.detail:current;
 if(previous?.receiptId&&previous.receiptId!==physical.receiptId)throw new Error('Shared physical receipt changed');
 const merged={...current,...(!detail?{...physical,...(previous?.validated?{validated:true,sampledAt:previous.sampledAt}:{}),...(round.target!==undefined?{target:round.target}: {})}:{detail:{...previous,...physical,...(previous?.validated?{validated:true,sampledAt:previous.sampledAt}: {})}})};
 if(current.target!==undefined&&round.target!==undefined&&current.target!==round.target)throw new Error('Shared detail target changed');
 Object.assign(round,merged);
 await tx`UPDATE account_feeds SET shared_homepage=${tx.json(merged as never)} WHERE id=${round.feedId}`;
}

function validateDetailAuthors(response:unknown,userId:string){
 const groups=object(object(object(object(response)?.envelope)?.data)?.data)?.data;
 if(!Array.isArray(groups))return; // The fixed parser separately rejects malformed envelopes.
 for(const group of groups){const g=object(group),root=object(g?.user);const authors=[root];for(const note of Array.isArray(g?.note_list)?g.note_list:[])authors.push(object(object(note)?.user));for(const author of authors)for(const key of ['userid','id','user_id']){const value=author?.[key];if(typeof value==='string'&&value&&value!==userId)throw new Error('Shared detail author differs from requested account');}}
}
