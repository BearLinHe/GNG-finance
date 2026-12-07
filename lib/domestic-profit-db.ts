import type { PoolClient } from "pg";
import {withSystemClient} from "./system-db";
import {findDomesticInvoices} from "./source-db";
import {checkSales,salesMode,type DomesticEntry,type SalesTab} from "./domestic-profit";

const exists=async(c:PoolClient)=>Boolean((await c.query("select to_regclass('oak_domestic_profit') as tbl")).rows[0].tbl);
const fields=`order_id as "orderId",invoice_id as "invoiceId",container,invoice,bill_cents::float8 as "billCents",
  cents::float8 as cents,source_file as file,source_sheet as sheet,source_row as row,mode,false as voided`;
async function entries(c:PoolClient,ids:number[]):Promise<DomesticEntry[]>{
  if(!ids.length||!await exists(c))return [];
  return (await c.query<DomesticEntry>(`select ${fields} from oak_domestic_profit where order_id=any($1::int[])`,[ids])).rows;
}
export const loadDomesticEntries=(ids:number[])=>withSystemClient(c=>entries(c,ids));
export const domesticVersion=()=>withSystemClient(async c=>await exists(c)?(await c.query("select count(*)::int as n from oak_domestic_profit")).rows[0].n:0);
export const recentDomesticEntries=()=>withSystemClient(async c=>await exists(c)?
  (await c.query<DomesticEntry>(`select ${fields} from oak_domestic_profit order by id desc limit 100`)).rows:[]);
export async function previewDomestic(tab:SalesTab){
  const sources=await findDomesticInvoices([...new Set(tab.rows.map(r=>r.invoice).filter(Boolean))]);
  return checkSales(tab,sources,await loadDomesticEntries(sources.map(r=>r.orderId)));
}
export async function saveDomestic(tab:SalesTab,selected:number[],allowNegative:boolean){
  if(!Array.isArray(selected)||!selected.length||selected.length>tab.rows.length||selected.some(id=>!Number.isSafeInteger(id))||
    new Set(selected).size!==selected.length)throw new Error("请选择已匹配的账单");
  const sources=await findDomesticInvoices([...new Set(tab.rows.map(r=>r.invoice).filter(Boolean))]);
  return withSystemClient(async c=>{
    await c.query("begin");
    try{
      await c.query("select pg_advisory_xact_lock(hashtext('oak_domestic_profit_import'))");
      await c.query(`create table if not exists oak_domestic_profit(
        id bigserial primary key, invoice_id integer not null unique,order_id integer not null,
        container text not null,invoice text not null,mode text not null,bill_cents bigint not null,cents bigint not null,
        source_file text not null,source_sheet text not null,source_row integer not null,created_at timestamptz not null default now()
      )`);
      const checked=checkSales(tab,sources,await entries(c,sources.map(r=>r.orderId)));
      const wanted=new Set(selected), chosen=checked.filter(r=>r.invoiceId&&wanted.has(r.invoiceId));
      if(chosen.length!==wanted.size||chosen.some(r=>r.status==="review"||r.cents===null||r.cents<0&&!allowNegative))
        throw new Error("匹配结果已变化或负数未确认，请重新预览");
      const insert=chosen.filter(r=>r.status==="ready");
      await c.query(`insert into oak_domestic_profit(invoice_id,order_id,container,invoice,bill_cents,cents,source_file,source_sheet,source_row,mode)
        select "invoiceId","orderId",container,invoice,"billCents",cents,$2,$3,"row",$4
        from jsonb_to_recordset($1::jsonb) as r("invoiceId" int,"orderId" int,container text,invoice text,"billCents" bigint,cents bigint,"row" int)`,
        [JSON.stringify(insert),tab.file,tab.sheet,salesMode(tab.sheet)]);
      await c.query("commit");return insert.length;
    }catch(err){await c.query("rollback");throw err;}
  });
}
