import type {PoolClient} from "pg";
import {withSystemClient} from "./system-db";
import {oakDirectQuoteTargets} from "./source-db";
import {directQuoteCents,matchDirectQuote,type DirectQuote} from "./oak-direct-quote";
import type {DirectCost} from "./direct-cost";

// Older ledgers may not have the explicit pre-unload approval column yet.
const fields=`order_id as "orderId",container,destination,cents::float8 as cents,source_file as file,source_sheet as sheet,source_row as row,invoice,
  (to_jsonb(t)->>'before_unload')::boolean is true as "beforeUnload",to_jsonb(t)->'reviewed_fees' as "reviewedFees"`;
const exists=async(c:PoolClient)=>Boolean((await c.query("select to_regclass('oak_direct_container_cost') as tbl")).rows[0].tbl);
const hasConfirmedBases=async(c:PoolClient)=>Boolean((await c.query("select to_regclass('oak_direct_confirmed_bases') as tbl")).rows[0].tbl);
export const confirmedBasesRevision=async(c:PoolClient)=>await hasConfirmedBases(c)?
  (await c.query("select md5(string_agg(to_jsonb(b)::text,',' order by order_id)) as revision from oak_direct_confirmed_bases b")).rows[0].revision??"":"";
async function read(c:PoolClient,ids:number[]) {
  if(!ids.length||!await exists(c))return [];
  return (await c.query<DirectCost>(`select ${fields} from oak_direct_container_cost t where order_id=any($1::int[])`,[ids])).rows;
}
async function quoteRates(c:PoolClient):Promise<DirectQuote[]>{
  if(!(await c.query("select to_regclass('oak_direct_quote_rates') as tbl")).rows[0].tbl)return [];
  return (await c.query<DirectQuote>(`select version,source,starts_on::text as "startsOn",destination,trip_cents as "tripCents",
    gate_cents as "gateCents",dray_cents as "drayCents",chassis_cents as "chassisCents",storage_cents as "storageCents",
    markup_percent as "markupPercent" from oak_direct_quote_rates join oak_direct_quote_sheets using(version)
    order by starts_on desc,destination`)).rows;
}
export const listOakDirectQuotes=()=>withSystemClient(quoteRates);
export async function loadDirectCosts(ids:number[],directIds:number[]=[]) {
  if(!ids.length)return [];
  const {saved,rates}=await withSystemClient(async c=>{
    const saved=await read(c,ids),rates=await quoteRates(c);
    if(saved.length&&await hasConfirmedBases(c)){
      const {rows}=await c.query<{order_id:number;container:string}&NonNullable<DirectCost["confirmedBase"]>>(
        "select order_id,container,destination,cents,basis from oak_direct_confirmed_bases where order_id=any($1::int[])",[ids]);
      const byId=new Map(rows.map(r=>[r.order_id,r]));
      for(const row of saved){
        const b=byId.get(row.orderId);
        if(b?.container===row.container)row.confirmedBase={destination:b.destination,cents:b.cents,basis:b.basis};
      }
    }
    if(rates.length&&saved.length){
      const apps=await c.query<{order_id:number;version:string;destination:string}>(`select order_id,version,destination
        from oak_direct_quote_applications where order_id=any($1::int[])`,[saved.map(r=>r.orderId)]);
      for(const row of saved){
        const applied=apps.rows.find(a=>a.order_id===row.orderId);
        if(!applied)continue;
        const quote=rates.find(q=>q.version===applied.version&&q.destination===applied.destination);
        if(!quote||row.destination!==quote.destination||directQuoteCents(quote)!==row.cents)
          throw new Error("已登记直送成本与报价版本不一致："+row.container);
        row.quote=quote;
      }
    }
    return {saved,rates};
  });
  if(!rates.length)return saved;
  const byId=new Map(saved.map(r=>[r.orderId,r]));
  const targets=await oakDirectQuoteTargets(directIds.filter(id=>!byId.get(id)?.quote&&!byId.get(id)?.confirmedBase),rates[rates.length-1].startsOn);
  for(const target of targets){
    const quote=matchDirectQuote(target,rates);
    if(!quote)continue;
    const old=byId.get(target.orderId);
    if(old){if(old.container===target.container)old.quote=quote;}
    else saved.push({orderId:target.orderId,container:target.container,cents:directQuoteCents(quote),
      destination:quote.destination,quote,file:quote.source,sheet:"源订单自动匹配",row:0,invoice:""});
  }
  return saved;
}
export const recentDirectCosts=()=>withSystemClient(async c=>await exists(c)?
  (await c.query<DirectCost>(`select ${fields} from oak_direct_container_cost t order by created_at desc,order_id limit 100`)).rows:[]);
export const directCostOrderIds=async(c:PoolClient):Promise<number[]>=>await exists(c)?
  (await c.query<{id:number}>("select order_id as id from oak_direct_container_cost")).rows.map(r=>r.id):[];
