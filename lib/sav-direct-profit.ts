import { estimateSavDirect, type SavDirectBase, type SavDirectEstimate, type SavDirectRate, type SavDirectTransfer } from "./sav-direct-price";
import { applyProfitMetrics, type ProfitMetricQuery } from "./profit-metrics";
import type { DestinationMetrics } from "./container-destination-mix";

export type SavDirectBill = {id:number;invoice:string; type:string|null;currency:string|null; cents:number|null; status:string|null;settlement:"open"|"partial"|"closed"|null};
export type SavDirectSource = {
  id:number; container:string; customer:string|null; pickup:string|null; orderDay:string|null;eta:string|null;returnDeadline:string|null; bills:SavDirectBill[];
};
export type SavDirectShare = {
  orderId:number; container:string; pickup:string; invoiceId:number; invoice:string;
  billCents:number; cents:number; sheet:string; row:number;
  sourceInvoice?:string|null; zeroInvoiceId?:number|null;
};
export type SavDirectRow = SavDirectSource & DestinationMetrics & {
  points:string[]; quote:SavDirectEstimate; income:number|null;
  domesticCents:number|null; domesticBasis:string; domesticReview:boolean; expense:number|null; balance:number|null;
};
// Never silently ignore new bills, even if the current amount is zero.
function matchesShare(source:SavDirectSource, share:SavDirectShare) {
  const bill=source.bills.find(b=>b.id===share.invoiceId);
  if(!bill || source.bills.length!==(share.zeroInvoiceId==null?1:2))return false;
  if(share.zeroInvoiceId!=null){
    const extra=source.bills.find(b=>b.id===share.zeroInvoiceId);
    if(bill.type!=="direct_delivery" || extra?.type!=="unload" || extra.currency!=="USD" || extra.cents!==0)return false;
  }
  return source.id===share.orderId && source.pickup===share.pickup &&
    source.container.trim().toUpperCase()===share.container && bill.id===share.invoiceId &&
    bill.invoice?.trim().toUpperCase()===share.invoice && bill.currency==="USD" &&
    bill.cents===share.billCents && Number.isSafeInteger(share.cents);
}
export function directProfitRow(source:SavDirectSource, points:(string|null)[], rates:SavDirectRate[], destinations:DestinationMetrics,
  transfers:SavDirectTransfer[]=[],base?:SavDirectBase,postcodes:string[]=[],share?:SavDirectShare):SavDirectRow {
  const {bills}=source;
  const income=bills.length && bills.every(b=>b.currency==="USD" && Number.isSafeInteger(b.cents))
    ? bills.reduce((sum,b)=>sum+b.cents!,0) : null;
  // A rate match alone does not establish the domestic share or a final margin.
  const quote=estimateSavDirect(source.pickup,points,rates,source,transfers,base,postcodes);
  const baseCents="totalCents" in quote && quote.bookedBasis ? quote.totalCents : null;
  const domesticCents=share && matchesShare(source,share)?share.cents:null;
  const domesticBasis=!share?"国内分成未登记":domesticCents===null?"国内分成与源账单不符，待核对":
    `${share.sheet} · 第 ${share.row} 行 · `+(share.sourceInvoice && share.sourceInvoice!==share.invoice
      ? `销售表 ${share.sourceInvoice} · 源账单 ${share.invoice}` : share.invoice);
  const expense=baseCents===null?domesticCents:baseCents+(domesticCents??0);
  const balance=income!==null && baseCents!==null && domesticCents!==null ? income-baseCents-domesticCents : null;
  const labels=[...new Set(points.filter((p):p is string=>!!p))];
  if(!labels.length && "totalCents" in quote && quote.bookedBasis)labels.push(quote.point);
  return {...source,points:labels,...destinations,income,quote,domesticCents,domesticBasis,
    domesticReview:!!share&&domesticCents===null,expense,balance};
}
export function filterDirectProfit(rows:SavDirectRow[], query:string, customer:string, metrics:ProfitMetricQuery) {
  const q=query.trim().toLowerCase(), c=customer.trim().toLowerCase();
  return applyProfitMetrics(rows.filter(r=>(!q||[r.container,...r.points].some(s=>s.toLowerCase().includes(q)))
    && (!c||r.customer?.toLowerCase().includes(c))),metrics,r=>({
      nonAmazonPct:r.nonAmazonPct,completionPct:r.completionPct,dispatchedPallets:r.dispatchedPallets,
      netProfit:r.balance===null?null:r.balance/100
    }));
}
