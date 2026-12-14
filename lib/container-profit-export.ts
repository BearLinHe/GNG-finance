import { expensePalletBreakdown, oakExpenseDisplayLine } from "./container-expense-groups";
import type { MatchedExpenseLine } from "./profit-calculation";

type FreightLine = { accountCode?: string|null; basis: string; cents: number|null };
type FreightTotal = { pallets: number|null; cents: number|null };
export type ExportFreight = { truck: FreightTotal; pickup: FreightTotal };
export type ProfitExportRow = {
  id: number; container: string; customer: string|null; nonAmazonPct: number|null; business: string;
  income: number|null; expense: number|null; profit: number|null; freight: ExportFreight;
  directQuote?:{point:string; cents:number|null; deliveryCents:number|null; start:string|null; note:string;domesticCents?:number|null};
};

// Use only the container's share on a charged line, never the trip total or a manual allocation weight.
export function exportFreight(lines: FreightLine[]): ExportFreight {
  const totals: ExportFreight = { truck: {pallets:0,cents:0}, pickup: {pallets:0,cents:0} };
  for (const l of lines) {
    const t = l.accountCode==="107.2.1.2"||l.accountCode==="108.2.1.2" ? totals.truck
      : l.accountCode==="107.2.2.1"||l.accountCode==="108.2.2.1" ? totals.pickup : null;
    if (!t) continue;
    const pallets = l.cents===null ? null : expensePalletBreakdown(l)?.container;
    t.pallets = pallets==null||t.pallets===null ? null : t.pallets+pallets;
    t.cents = l.cents===null||t.cents===null ? null : t.cents+l.cents;
  }
  return totals;
}

export type OakExportSource = {
  sourceOrderId:number; containerNumber:string;customerName:string|null;nonAmazonPct:number|null;operationMode:string|null;
  directRejectionUnload:boolean;containerType:string|null;orderDate:string|null;incomeAmount:number;expenseAmount:number;
  expenseLines:MatchedExpenseLine[];netProfit:number|null;
};
export function oakExportRow(r: OakExportSource): ProfitExportRow {
  const business = r.directRejectionUnload?"直送拒收改拆":r.operationMode==="direct_delivery"?"直送":"拆柜";
  return {id:r.sourceOrderId,container:r.containerNumber,customer:r.customerName,nonAmazonPct:r.nonAmazonPct,
    business:[business,r.orderDate?.slice(0,10),r.containerType].filter(Boolean).join(" · "),
    income:r.incomeAmount,expense:r.expenseLines.some(l=>l.matched)?r.expenseAmount:null,profit:r.netProfit,
    freight:exportFreight(r.expenseLines.map(oakExpenseDisplayLine))};
}

export async function allProfitExportRows(read:(page:number)=>Promise<{rows:ProfitExportRow[];totalCount:number}>) {
  const rows:ProfitExportRow[]=[], seen=new Set<number>();
  let total:number|undefined;
  for(let page=1;;page++){
    const batch=await read(page);
    total??=batch.totalCount;
    if(!Number.isSafeInteger(total)||total<0||total!==batch.totalCount||(!batch.rows.length&&rows.length<total))
      throw new Error("结果数量已变化，请刷新后重新导出");
    for(const row of batch.rows){
      if(seen.has(row.id))throw new Error("导出时柜号记录发生变化，请刷新后重试");
      seen.add(row.id); rows.push(row);
    }
    if(rows.length===total)return rows;
    if(rows.length>total)throw new Error("结果数量不一致，请重新导出");
  }
}
