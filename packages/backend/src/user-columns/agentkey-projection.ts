import type {Tx} from '../db.ts';
import {collectedXiaohongshu} from '../content/collected-work.ts';
import {savePrivateWork} from './delivery.ts';
import {xiaohongshuNoteId} from '../lib/url.ts';
import {advanceRun,type Execution,type RunRow} from '../providers/operations/store.ts';
import type {XiaohongshuCandidate} from '../providers/agentkey/xiaohongshu-parser.ts';
import type {AgentKeyPage} from './agentkey-page.ts';
/** Private delivery never imports an article or confers public source permissions. */
export async function savePrivateXiaohongshu(tx:Tx,e:Execution,run:RunRow,item:XiaohongshuCandidate,resultId:number,receiptId:number){
 const url=typeof item.data.url==='string'?item.data.url:null,native=url?xiaohongshuNoteId(url):null;
 if(item.kind!=='xiaohongshu_work'||!url||!native||native!==item.data.workId)return;
 const work=collectedXiaohongshu({provider:'agentkey',operationId:String(item.data.operationId),url,title:String(item.data.title),record:item.data.record as Record<string,unknown>});
 const round=run.input.sharedHomepage as AgentKeyPage;
 await savePrivateWork(tx,work,{feedId:String(run.input.feedId),sampledAt:round.sampledAt!,retentionDays:Number(run.input.retentionDays),runId:run.id,receiptId,resultId});
}
export async function finishPrivateXiaohongshu(tx:Tx,e:Execution,run:RunRow,progress:Record<string,unknown>){
 const round=run.input.sharedHomepage as AgentKeyPage;
 const [delivery]=await tx`SELECT count(*)::int AS kept FROM account_feed_items WHERE feed_id=${String(run.input.feedId)} AND last_run_id=${run.id}`;
 progress={...progress,kept:delivery!.kept,skipped:Math.max(0,Number(progress.items??0)-delivery!.kept)};
 await tx`UPDATE account_feeds SET last_success_at=${round.sampledAt!},next_run_at=now()+${Number(run.input.intervalMinutes)}*interval '1 minute',progress=${tx.json(progress as never)} WHERE id=${String(run.input.feedId)} AND active_run_id=${run.id}`;
 await advanceRun(tx,e,null);
 await tx`UPDATE account_feeds SET active_run_id=NULL WHERE id=${String(run.input.feedId)} AND active_run_id=${run.id}`;
}
