import type {Tx} from '../db.ts';
import type {CollectedWork} from '../content/collected-work.ts';
import {sha256,stableJson} from '../lib/ids.ts';

/** Caller owns live subscription/execution checks. No public material or processing side effects. */
export async function savePrivateWork(tx:Tx,work:CollectedWork,delivery:{feedId:string;sampledAt:string;retentionDays:number;runId:number;receiptId:number;resultId:number}) {
 const title=work.title.slice(0,200),excerpt=(work.excerpt??work.bodyText)?.slice(0,500)??null;
 const published=work.publishedAt&&work.publishedAt.getTime()<=Date.parse(delivery.sampledAt)?work.publishedAt:null;
 const hash=sha256(stableJson({title,excerpt,originalUrl:work.url,published,contentKind:work.contentKind,media:work.media}));
 await tx`INSERT INTO account_feed_items(feed_id,material_identity_key,title,original_url,excerpt,published_at,content_kind,media,expires_at,content_hash,sampled_at,last_run_id,receipt_id,result_id)
 VALUES(${delivery.feedId},${work.identityKey},${title},${work.url},${excerpt},${published},${work.contentKind},${tx.json(work.media as never)},now()+${delivery.retentionDays}*interval '1 day',${hash},${delivery.sampledAt},${delivery.runId},${delivery.receiptId},${delivery.resultId})
 ON CONFLICT(feed_id,material_identity_key) DO UPDATE SET title=EXCLUDED.title,original_url=EXCLUDED.original_url,excerpt=EXCLUDED.excerpt,published_at=EXCLUDED.published_at,content_kind=EXCLUDED.content_kind,media=EXCLUDED.media,content_hash=EXCLUDED.content_hash,sampled_at=EXCLUDED.sampled_at,last_run_id=EXCLUDED.last_run_id,receipt_id=EXCLUDED.receipt_id,result_id=EXCLUDED.result_id,revision=account_feed_items.revision+CASE WHEN account_feed_items.content_hash<>EXCLUDED.content_hash THEN 1 ELSE 0 END
 WHERE account_feed_items.sampled_at<=EXCLUDED.sampled_at`;
}
