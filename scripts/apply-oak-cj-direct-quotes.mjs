// One-time rollout of the approved quote and comparison. Without --apply all queries are read-only.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import ExcelJS from "exceljs";
import pg from "pg";
import {directQuoteCents} from "../lib/oak-direct-quote.ts";

const [rateFile,comparison,...args]=process.argv.slice(2);
assert.ok(rateFile&&comparison&&args.every(a=>a==="--apply"),"expected rate CSV, approved comparison CSV, and optional --apply");
const apply=args.includes("--apply"),version="CJ-HW-20261209",starts="2026-12-09",source="亚马逊收其他部门的.pdf";
async function csv(path,hash){
  const buf=await readFile(path);
  assert.equal(createHash("sha256").update(buf).digest("hex"),hash,"文件与确认的预览不一致");
  const book=new ExcelJS.Workbook(),sheet=await book.csv.readFile(path,{map:c=>c});
  return sheet.getSheetValues().slice(2).map(row=>row.slice(1));
}
const rates=await csv(rateFile,"a69ed9404564cc2fc03a01ca2827e838f0ade05292d3ccd7a76bedcfd6cf1eb5");
const approved=await csv(comparison,"dbe18f559445a7294caf2eab17af62abf147ad3b92b6d27c9c70c36d330b8686");
const cents=s=>{assert.match(s,/^-?\d+\.\d\d$/);return Math.round(Number(s)*100);};
const sheet={version,source,startsOn:starts,gateCents:6000,drayCents:12000,chassisCents:12000,storageCents:6000,markupPercent:30};
const tariff=new Map(rates.map(([origin,destination,trip,g,d,c,s,p,total])=>{
  assert.deepEqual([origin,g,d,c,s,p],["HW","60.00","120.00","120.00","60.00","30%"]);
  const rate={...sheet,destination,tripCents:cents(trip)};assert.equal(directQuoteCents(rate),cents(total));return [destination,rate];
}));
const rows=approved.map(([state,container,id,invoice,destination,,old,,amount,delta,,file,tab,row])=>{
  assert.equal(state,"可匹配基础价");assert.equal(cents(amount)-cents(old),cents(delta));
  assert.equal(directQuoteCents(tariff.get(destination)),cents(amount));
  return {id:Number(id),container,invoice,destination,old:cents(old),amount:cents(amount),file,tab,row:Number(row)};
});
assert.equal(tariff.size,24);assert.equal(rows.length,295);assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
const ids=rows.map(r=>r.id),pool=key=>new pg.Client({connectionString:process.env[key],ssl:{rejectUnauthorized:true}});
const src=pool("SOURCE_DATABASE_URL");await src.connect();
try{
  await src.query("begin read only");
  const valid=await src.query(`select o.order_id::int id,upper(trim(o.order_number)) box from public.orders o
    join public.warehouses w on w.warehouse_id=o.warehouse_id and w.warehouse_code='GG'
    where o.order_id=any($1::int[]) and o.operation_mode='direct_delivery'
      and lower(trim(coalesce(o.status,''))) not in ('archived','cancelled','canceled')`,[ids]);
  const boxes=new Map(valid.rows.map(r=>[r.id,r.box]));assert.ok(rows.every(r=>boxes.get(r.id)===r.container),"源订单已变更");
}finally{await src.end();}
const db=pool("SYSTEM_DATABASE_URL");await db.connect();
try{
  await db.query(apply?"begin":"begin read only");
  if(apply){
    await db.query("select pg_advisory_xact_lock(hashtext('oak_direct_container_cost'))");
    await db.query(await readFile(new URL("./oak-direct-quote-schema.sql",import.meta.url),"utf8"));
  }
  const existing=await db.query("select * from oak_direct_container_cost where order_id=any($1::int[])"+(apply?" for update":""),[ids]);
  const auditExists=(await db.query("select to_regclass('oak_direct_quote_applications') as tbl")).rows[0].tbl;
  const audits=auditExists?(await db.query("select * from oak_direct_quote_applications where order_id=any($1::int[])",[ids])).rows:[];
  const fresh=rows.filter(r=>{
    const old=existing.rows.find(o=>o.order_id===r.id),audit=audits.find(a=>a.order_id===r.id);
    assert.ok(old&&!old.before_unload&&!old.reviewed_fees&&old.container===r.container&&old.destination===r.destination&&old.invoice===r.invoice&&
      old.source_file===r.file&&old.source_sheet===r.tab&&old.source_row===r.row,"旧账身份或费用类型已变更："+r.container);
    if(audit)assert.ok(audit.version===version&&audit.destination===r.destination&&Number(audit.prior_cents)===r.old);
    assert.equal(Number(old.cents),audit?r.amount:r.old,r.container+" 已变更");return !audit;
  });
  if(apply){
    await db.query(`insert into oak_direct_quote_sheets values($1,$2,$3,6000,12000,12000,6000,30) on conflict(version) do nothing`,[version,source,starts]);
    const v=(await db.query(`select * from oak_direct_quote_sheets where version=$1 and source=$2 and starts_on=$3 and
      (gate_cents,dray_cents,chassis_cents,storage_cents,markup_percent)=(6000,12000,12000,6000,30)`,[version,source,starts])).rowCount;
    assert.equal(v,1,"版本与已保存的费率条件不同");
    for(const q of tariff.values())await db.query("insert into oak_direct_quote_rates values($1,$2,$3) on conflict do nothing",[version,q.destination,q.tripCents]);
    const check=await db.query("select * from oak_direct_quote_rates where version=$1",[version]);
    assert.equal(check.rowCount,tariff.size);assert.ok(check.rows.every(q=>tariff.get(q.destination)?.tripCents===q.trip_cents));
    const payload=JSON.stringify(fresh);
    const logged=await db.query(`insert into oak_direct_quote_applications(order_id,version,destination,prior_cents)
      select id,$2,destination,old from jsonb_to_recordset($1) as x(id int,destination text,old int)`,[payload,version]);
    const updated=await db.query(`update oak_direct_container_cost t set cents=x.amount from jsonb_to_recordset($1) as x(id int,old int,amount int)
      where t.order_id=x.id and t.cents=x.old`,[payload]);assert.equal(updated.rowCount,fresh.length);assert.equal(logged.rowCount,fresh.length);
  }
  await db.query("commit");console.log({mode:apply?"已登记":"只读校验",rates:tariff.size,matched:rows.length,changes:fresh.length,
    oldUSD:rows.reduce((s,r)=>s+r.old,0)/100,newUSD:rows.reduce((s,r)=>s+r.amount,0)/100});
}catch(e){await db.query("rollback");throw e;}finally{await db.end();}
