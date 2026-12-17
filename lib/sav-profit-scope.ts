import {applyProfitMetrics,type ProfitMetricQuery} from "./profit-metrics";
import type {ExportFreight} from "./container-profit-export";
import type {DestinationMetrics} from "./container-destination-mix";

export type SavProfitRow=DestinationMetrics & {id:number;container:string;customer:string|null;pickup:string|null;unload:string|null;hasFreight:boolean;income:number|null;expense:number;balance:number|null;bills:number;lineCount:number;billStatuses:string[];freight:ExportFreight};
export const savProfitScopes={unload:"拆柜日期",pickup:"提柜日期",freight:"本期已匹配运费"};
export type SavProfitScope=keyof typeof savProfitScopes;
export type SavProfitFilters={scope:SavProfitScope;from:string;to:string;query:string;customer:string};
type Period={start:string;end:string};

export function filterSavProfits(rows:SavProfitRow[],p:Period,f:SavProfitFilters,metrics?:ProfitMetricQuery){
  const query=f.query.trim().toUpperCase(),customer=f.customer.trim().toUpperCase();
  const matched=rows.filter(r=>{
    if(!r.container.toUpperCase().includes(query)||!(r.customer||"").toUpperCase().includes(customer))return false;
    if(f.scope==="freight")return r.hasFreight;
    const date=r[f.scope];return date&&date>=p.start&&date<=p.end&&(!f.from||date>=f.from)&&(!f.to||date<=f.to);
  });
  return metrics ? applyProfitMetrics(matched,metrics,r=>({
    netProfit:r.balance===null?null:r.balance/100,
    nonAmazonPct:r.nonAmazonPct,
    completionPct:r.completionPct,
    dispatchedPallets:r.dispatchedPallets,
  })) : matched;
}
