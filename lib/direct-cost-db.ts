import type {PoolClient} from "pg";
import {withSystemClient} from "./system-db";
import {findOakDomesticContainers} from "./source-db";
import type {SaleSelection,SalesTab} from "./domestic-profit";
import {checkDirectCosts,type DirectCost,type NonContainerCost} from "./direct-cost";

// Older ledgers may not have the explicit pre-unload approval column yet.
const fields=`order_id as "orderId",container,destination,cents::float8 as cents,source_file as file,source_sheet as sheet,source_row as row,invoice,
  (to_jsonb(t)->>'before_unload')::boolean is true as "beforeUnload",to_jsonb(t)->'reviewed_fees' as "reviewedFees"`;
const exists=async(c:PoolClient)=>Boolean((await c.query("select to_regclass('oak_direct_container_cost') as tbl")).rows[0].tbl);
async function read(c:PoolClient,ids:number[]) {
  if(!ids.length||!await exists(c))return [];
  return (await c.query<DirectCost>(`select ${fields} from oak_direct_container_cost t where order_id=any($1::int[])`,[ids])).rows;
}
async function exclusions(c:PoolClient,tab:SalesTab){
  if(!(await c.query("select to_regclass('oak_non_container_direct_cost') as tbl")).rows[0].tbl)return [];
  return (await c.query<NonContainerCost>(`select container,invoice,cents::float8 as cents from oak_non_container_direct_cost
    where source_file=$1 and source_sheet=$2`,[tab.file,tab.sheet])).rows;
}
export const loadDirectCosts=(ids:number[])=>ids.length?withSystemClient(c=>read(c,ids)):Promise.resolve([] as DirectCost[]);
export const recentDirectCosts=()=>withSystemClient(async c=>await exists(c)?
  (await c.query<DirectCost>(`select ${fields} from oak_direct_container_cost t order by created_at desc,order_id limit 100`)).rows:[]);
export const directCostOrderIds=async(c:PoolClient):Promise<number[]>=>await exists(c)?
  (await c.query<{id:number}>("select order_id as id from oak_direct_container_cost")).rows.map(r=>r.id):[];
const find=(tab:SalesTab)=>findOakDomesticContainers([...new Set(tab.rows.map(r=>r.container).filter(Boolean))]);
export async function previewDirectCosts(tab:SalesTab){
  const sources=await find(tab);
  return withSystemClient(async c=>checkDirectCosts(tab,sources,await read(c,sources.map(s=>s.orderId)),await exclusions(c,tab)));
}
export async function saveDirectCosts(tab:SalesTab,selected:SaleSelection[]){
  if(!Array.isArray(selected)||!selected.length||selected.length>tab.rows.length||
    selected.some(s=>!s||!Number.isSafeInteger(s.row)||!Number.isSafeInteger(s.orderId))||
    new Set(selected.map(s=>s.row)).size!==selected.length)throw new Error("请重新预览并选择直送柜号");
  const sources=await find(tab);
  return withSystemClient(async c=>{
    await c.query("begin");
    try {
      await c.query("select pg_advisory_xact_lock(hashtext('oak_direct_container_cost'))");
      await c.query(`create table if not exists oak_direct_container_cost(order_id integer primary key,container text not null,
        destination text not null, cents bigint not null check(cents>0), invoice text not null, source_file text not null,
        source_sheet text not null, source_row integer not null, created_at timestamptz not null default now(),before_unload boolean not null default false,reviewed_fees jsonb)`);
      const checked=checkDirectCosts(tab,sources,await read(c,sources.map(s=>s.orderId)),await exclusions(c,tab));
      const wanted=new Map(selected.map(s=>[s.row,s.orderId]));
      const chosen=checked.filter(r=>r.orderId!==undefined&&wanted.get(r.row)===r.orderId&&(r.status==="ready"||r.status==="existing"));
      if(chosen.length!==wanted.size)throw new Error("匹配结果已变化，请重新预览");
      const add=chosen.filter(r=>r.status==="ready");
      await c.query(`insert into oak_direct_container_cost(order_id,container,destination,cents,invoice,source_file,source_sheet,source_row)
        select "orderId",container,coalesce(destination,''),cents,invoice,$2,$3,row from
        jsonb_to_recordset($1::jsonb) as r("orderId" integer,container text,destination text,cents bigint,invoice text,row integer)`,
        [JSON.stringify(add),tab.file,tab.sheet]);
      await c.query("commit");return add.length;
    }catch(e){await c.query("rollback");throw e;}
  });
}
