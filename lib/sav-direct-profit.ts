import { estimateSavDirect, type SavDirectEstimate, type SavDirectRate, type SavDirectTransfer } from "./sav-direct-price";
import { applyProfitMetrics, type ProfitMetricQuery } from "./profit-metrics";

export type SavDirectBill = {id:number;invoice:string; type:string|null;currency:string|null; cents:number|null; status:string|null;settlement:"open"|"partial"|"closed"|null};
export type SavDirectSource = {
  id:number; container:string; customer:string|null; pickup:string|null; orderDay:string|null;eta:string|null;returnDeadline:string|null; bills:SavDirectBill[];
};
export type SavDirectRow = SavDirectSource & {
  points:string[]; nonAmazonPct:number|null; quote:SavDirectEstimate; income:number|null; balance:null;
};
export function directProfitRow(source:SavDirectSource, points:(string|null)[], rates:SavDirectRate[], nonAmazonPct:number|null, transfers:SavDirectTransfer[]=[]):SavDirectRow {
  const {bills}=source;
  const income=bills.length && bills.every(b=>b.currency==="USD" && Number.isSafeInteger(b.cents))
    ? bills.reduce((sum,b)=>sum+b.cents!,0) : null;
  // A rate match alone does not establish the domestic share or a final margin.
  return {...source, points:[...new Set(points.filter((p):p is string=>!!p))], nonAmazonPct, income,
    quote:estimateSavDirect(source.pickup,points,rates,source,transfers), balance:null};
}
export function filterDirectProfit(rows:SavDirectRow[], query:string, customer:string, metrics:ProfitMetricQuery) {
  const q=query.trim().toLowerCase(), c=customer.trim().toLowerCase();
  return applyProfitMetrics(rows.filter(r=>(!q||[r.container,...r.points].some(s=>s.toLowerCase().includes(q)))
    && (!c||r.customer?.toLowerCase().includes(c))),metrics,r=>({nonAmazonPct:r.nonAmazonPct,netProfit:r.balance}));
}
