import {estimatedCatalogCost,ProviderRejectedError,type CallOutcome,type PriceSnapshot} from '../receipts.ts';
import {xiaohongshuPostsRoute,xiaohongshuDetailRoute} from './xiaohongshu-contract.ts';
/** USD catalog evidence is an estimate; credits are retained independently, including zero. */
export async function xiaohongshuCatalogOutcome(tool:string,snapshot:PriceSnapshot|null,call:()=>Promise<CallOutcome>):Promise<CallOutcome>{
 const price=(outcome:CallOutcome):CallOutcome=>{
  if(!([xiaohongshuPostsRoute.tool,xiaohongshuDetailRoute.tool] as string[]).includes(tool)||outcome.cost)return outcome;
  const credits=outcome.usage?.chargedCredits;
  const estimate=snapshot?.state==='ready'&&snapshot.currency==='USD'&&snapshot.sourceUrl&&snapshot.verifiedOn&&(credits===0||credits===2)?estimatedCatalogCost(snapshot,null):null;
  return {...outcome,cost:estimate?{...estimate,amount:credits===0?'0.000000':estimate.amount}:null};
 };
 try{return price(await call());}catch(error){if(error instanceof ProviderRejectedError&&error.evidence)throw new ProviderRejectedError(error.message,error.status,error.retryable,price(error.evidence));throw error;}
}
