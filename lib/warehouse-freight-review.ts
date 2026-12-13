import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { parseWarehouseWorkbook } from "./warehouse-expense-import";
import {buildTripFreightPlan} from "./warehouse-freight-trips";
import {classifyEmptyOakStops,drayLookupNumbers,freightReferences,prepareFreight} from "./warehouse-freight-rules";
import type { FreightDraft, FreightReview } from "./warehouse-freight-preview";
import { freightSourceFacts } from "./source-db";
import { oakLookupDays, reconcileOakDispatch } from "./oak-legacy-freight";
import { withSystemClient } from "./system-db";
import {oakRentCode,sameRentOffsets} from "./warehouse-accounts";

function seal(draft:FreightDraft) {
  const key=process.env.WAREHOUSE_PREVIEW_SECRET || process.env.SYSTEM_DATABASE_URL;
  if(!key)throw new Error("分柜预览签名未配置");
  return createHmac("sha256",key).update("warehouse-freight-draft-v2\0").update(JSON.stringify(draft)).digest();
}
export function verifyFreightDraft(draft:FreightDraft, signature:string){
  if(!draft||typeof signature!=="string"||!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(seal(draft),Buffer.from(signature,"hex")))
    throw new Error("分柜预览无效，请重新上传");
  if(draft.expires<=Date.now())throw new Error("分柜预览已过期，请重新上传核对");
}
export async function previewWarehouseUpload(buffer:Buffer, source:string){
  const {freightInput, ...summary}=await parseWarehouseWorkbook(buffer,source);
  if(!freightInput||!summary.period)return {...summary,freight:null};
  const {charges,totals}=freightInput;
  const facts=await freightSourceFacts(drayLookupNumbers(charges),freightReferences(charges),oakLookupDays(charges));
  const notes:string[]=[];
  const dispatch=reconcileOakDispatch(charges,facts.appointments,notes);
  const adjusted=prepareFreight(dispatch,totals,facts.orders,facts.appointments);
  const plan=buildTripFreightPlan(adjusted.charges,adjusted.totals,facts.orders,facts.appointments);
  classifyEmptyOakStops(plan,adjusted.charges,facts.appointments);
  for(const row of summary.rows)if(plan[row.code])row.amount=plan[row.code].totalCents/100;
  const groups=Object.fromEntries(Object.entries(plan).map(([code,g])=>[code,{...g,
    revision:createHash("sha256").update(JSON.stringify(g)).digest("hex")}]));
  const period=summary.period;
  const state=await withSystemClient(async c=>(await c.query(`select s.account_code,s.amount,s.rent_offsets,f.revision
    from expense_standards s left join warehouse_freight_actuals f using(account_code,period_start,period_end)
    where s.is_active and s.is_period_ledger and s.category='warehouse' and period_start=$1 and period_end=$2`,
    [period.start,period.end])).rows);
  const previous=Object.fromEntries(state.map(r=>[r.account_code,Number(r.amount)]));
  const previousRentOffsets=state.find(r=>r.account_code===oakRentCode)?.rent_offsets??undefined;
  const draft:FreightDraft={source,period,expires:Date.now()+60*60*1000,rows:summary.rows,previous,previousRentOffsets,groups,notes:[...notes,...adjusted.notes]};
  const conflict=state.filter(r=>groups[r.account_code]&&r.revision&&r.revision!==groups[r.account_code].revision).map(r=>String(r.account_code));
  const booked=Object.entries(groups).every(([code,g])=>state.some(r=>r.account_code===code&&r.revision===g.revision))&&
    summary.rows.every(r=>previous[r.code]===r.amount && (!r.rentOffsets||sameRentOffsets(previousRentOffsets,r.rentOffsets)));
  const freight:FreightReview={draft,signature:seal(draft).toString("hex"),conflict,booked};
  return {...summary,freight};
}
