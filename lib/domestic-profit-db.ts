import type { PoolClient } from "pg";
import {withSystemClient} from "./system-db";
import {findOakDomesticContainers,oakHeaderOnlyDirectIds} from "./source-db";
import {confirmedBasesRevision,directCostOrderIds} from "./direct-cost-db";
import {checkSales,type DomesticEntry,type SalesTab,type SaleSelection} from "./domestic-profit";

const exists=async(c:PoolClient)=>Boolean((await c.query("select to_regclass('oak_domestic_profit') as tbl")).rows[0].tbl);
const fields=`id::text as id,order_id as "orderId",container,invoice,bill_cents::float8 as "billCents",
  cents::float8 as cents,source_file as file,source_sheet as sheet,source_row as row,mode`;
async function entries(c:PoolClient,ids:number[]):Promise<DomesticEntry[]>{
  if(!ids.length||!await exists(c))return [];
  return (await c.query<DomesticEntry>(`select ${fields} from oak_domestic_profit where order_id=any($1::int[])`,[ids])).rows;
}
export const loadDomesticEntries=(ids:number[])=>withSystemClient(c=>entries(c,ids));
// Include registered direct costs even for billed orders without cargo detail rows.
export const domesticLedgerScope=async ()=>{
  const state=await withSystemClient(async c=>{
  const scope=await exists(c)?(await c.query<{revision:number;orderIds:number[]}>(`select count(*)::int as revision,
    coalesce(array_agg(distinct order_id),'{}'::int[]) as "orderIds" from oak_domestic_profit`)).rows[0]:{revision:0,orderIds:[]};
  const directIds=await directCostOrderIds(c);
  const hasQuotes=(await c.query("select to_regclass('oak_direct_quote_sheets') as tbl")).rows[0].tbl;
  const quote=hasQuotes?(await c.query("select min(starts_on)::text since,string_agg(version,',' order by starts_on) revision from oak_direct_quote_sheets")).rows[0]:null;
  return {since:quote?.since as string|null,revision:`${scope.revision}:${directIds.length}:${quote?.revision??""}:${await confirmedBasesRevision(c)}`,orderIds:[...scope.orderIds,...directIds]};
  });
  const headerOnly=state.since?await oakHeaderOnlyDirectIds(state.since):[];
  return {revision:state.revision,orderIds:[...new Set([...state.orderIds,...headerOnly])]};
};
export const recentDomesticEntries=()=>withSystemClient(async c=>await exists(c)?
  (await c.query<DomesticEntry>(`select ${fields} from oak_domestic_profit order by oak_domestic_profit.id desc limit 100`)).rows:[]);
export async function previewDomestic(tab:SalesTab){
  const sources=await findOakDomesticContainers([...new Set(tab.rows.map(r=>r.container).filter(Boolean))]);
  return checkSales(tab,sources,await loadDomesticEntries(sources.map(r=>r.orderId)));
}
export async function saveDomestic(tab:SalesTab,selected:SaleSelection[],allowNegative:boolean){
  if(!Array.isArray(selected)||!selected.length||selected.length>tab.rows.length||selected.some(s=>!s||!Number.isSafeInteger(s.row)||!Number.isSafeInteger(s.orderId))||
    new Set(selected.map(s=>s.row)).size!==selected.length)throw new Error("请刷新预览并选择已匹配的柜号");
  const sources=await findOakDomesticContainers([...new Set(tab.rows.map(r=>r.container).filter(Boolean))]);
  return withSystemClient(async c=>{
    await c.query("begin");
    try{
      await c.query("select pg_advisory_xact_lock(hashtext('oak_domestic_profit_import'))");
      await c.query(`create table if not exists oak_domestic_profit(
        id bigserial primary key, invoice_id integer unique,order_id integer not null,
        container text not null,invoice text not null,mode text not null,bill_cents bigint,cents bigint not null,
        source_file text not null,source_sheet text not null,source_row integer not null,created_at timestamptz not null default now()
      )`);
      // Keep legacy invoice links intact; new entries belong to the source order.
      if(!(await c.query("select to_regclass('oak_domestic_order_sales_key') as idx")).rows[0].idx){
        await c.query("alter table oak_domestic_profit alter column invoice_id drop not null, alter column bill_cents drop not null");
        await c.query("create unique index oak_domestic_order_sales_key on oak_domestic_profit(order_id,invoice) where invoice_id is null");
      }
      const checked=checkSales(tab,sources,await entries(c,sources.map(r=>r.orderId)));
      const wanted=new Map(selected.map(s=>[s.row,s.orderId])), chosen=checked.filter(r=>r.orderId!==undefined&&wanted.get(r.row)===r.orderId);
      if(chosen.length!==wanted.size||chosen.some(r=>r.status==="review"||r.cents===null||r.cents<0&&!allowNegative))
        throw new Error("匹配结果已变化或负数未确认，请重新预览");
      const insert=chosen.filter(r=>r.status==="ready");
      await c.query(`insert into oak_domestic_profit(order_id,container,invoice,bill_cents,cents,source_file,source_sheet,source_row,mode)
        select "orderId",container,invoice,"billCents",cents,$2,$3,"row",mode
        from jsonb_to_recordset($1::jsonb) as r("orderId" int,container text,invoice text,"billCents" bigint,cents bigint,"row" int,mode text)`,
        [JSON.stringify(insert),tab.file,tab.sheet]);
      await c.query("commit");return insert.length;
    }catch(err){await c.query("rollback");throw err;}
  });
}
