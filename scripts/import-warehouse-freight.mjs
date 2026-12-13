// Node 22.18+; defaults to verification only. The two input workbooks are never modified.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import ExcelJS from "exceljs";
import pg from "pg";
import { freightAccounts, freightTableSql } from "../lib/warehouse-freight.ts";

const [start,end,financialPath,splitPath,...flags]=process.argv.slice(2);
assert.ok(start && end && financialPath && splitPath && flags.every(f=>f==="--apply"),
  "Usage: YYYY-MM-DD YYYY-MM-DD financial.xlsx reviewed-splits.xlsx [--apply]");
assert.ok([start,end].every(d=>/^\d{4}-\d\d-\d\d$/.test(d) && new Date(d).toISOString().slice(0,10)===d) && start<=end);
const book=async file=>{const w=new ExcelJS.Workbook();await w.xlsx.readFile(file);return w;};
const value=c=>c.type===ExcelJS.ValueType.Formula?c.result:c.value;
const text=c=>String(value(c)??"").trim();
function cents(v){assert.ok(v!=null && String(v).trim()!=="" && Number.isFinite(Number(v)) && Number(v)>=0 && Math.abs(Number(v)*100-Math.round(Number(v)*100))<1e-6,`无效金额 ${v}`);return Math.round(Number(v)*100);}
function column(sheet,label,n=0){
  const cols=[];sheet.getRow(1).eachCell((c,i)=>{if(text(c)===label)cols.push(i);});
  assert.ok(cols.length>n,`${sheet.name} 缺列 ${label}`);return cols[n];
}
// Read cached values from the reviewed export, including OOXML with namespace-prefixed tags.
const review=new ExcelJS.Workbook();
const extracted=JSON.parse(execFileSync(process.env.FREIGHT_PYTHON || "python3",["-c",`
import json,sys,openpyxl
w=openpyxl.load_workbook(sys.argv[1],read_only=True,data_only=True)
print(json.dumps({k:list(w[k].values) for k in ('本期分柜明细','本次核对')},ensure_ascii=False))
`,splitPath],{encoding:"utf8",maxBuffer:16*1024*1024}));
for(const [name,rows] of Object.entries(extracted))review.addWorksheet(name).addRows(rows);
const finance=await book(financialPath);
const sheet=(w,name)=>{const s=w.getWorksheet(name);assert.ok(s,`缺少工作表：${name}`);return s;};
const byCode=Object.fromEntries(Object.keys(freightAccounts).map(c=>[c,{rows:[],pending:[]}]));
const [dray,truck,pickup]=["107.2.1.1","107.2.1.2","107.2.2.1"];
const drayIdentity=new Map();
const summary=finance.worksheets[0], totals={};
assert.ok(summary.getRow(1).values.some(v=>String(v).includes(start.slice(5).replace("-",".")+"-"+end.slice(5).replace("-","."))) && summary.getCell("A1").text.includes(end.slice(0,4)), "财务表核算期间不符");
summary.eachRow(r=>{const code=text(r.getCell(3));if(byCode[code])totals[code]=cents(value(r.getCell(4)));});
const head=sheet(finance,"OAK车队运输服务费-提还柜");
for (const [i,kind] of ["提柜","还柜"].entries()){
  const idCol=column(head,"柜号",i),dateCol=kind==="提柜"?column(head,"提柜日期"):column(head,"还柜日期",1);
  const countCol=column(head,kind+"数量");assert.equal(text(head.getRow(2).getCell(countCol)),kind+"单价");
  const rate=cents(value(head.getRow(2).getCell(countCol+1))), count=Number(value(head.getRow(1).getCell(countCol+1)));
  const ids=new Set();
  head.eachRow((row,n)=>{
    const id=text(row.getCell(idCol)).toUpperCase();if(n===1 || !id)return;
    const raw=value(row.getCell(dateCol));const day=raw instanceof Date?raw.toISOString().slice(0,10):String(raw).slice(0,10);
    assert.ok(day>=start && day<=end && !ids.has(id),`需核对${kind}：${id} ${day}`);ids.add(id);
    const rec={ref:kind+" "+day,container:id,cents:rate,basis:"财务"+kind+"清单第 "+n+" 行"};
    const date=value(row.getCell(column(head,"订单日期",i)));
    drayIdentity.set(rec,{mbl:text(row.getCell(column(head,"MBL",i))),date:date instanceof Date?date.toISOString().slice(0,10):String(date??"").slice(0,10)});
    byCode[dray].rows.push(rec);
  });
  assert.equal(ids.size,count,kind+"数量不符");
}
const shipments=new Map();
for(const [code,sheetName,idCol,amountCol,pointCol] of [
  [truck,"OAK车队运输服务费-送目标仓","ISA/预约号","价格","目的地"],[pickup,"亚马逊自提","Shipment ID","Amount paid","Shipment delivery location"]]){
  const s=sheet(finance,sheetName);const [ic,ac,pc]=[idCol,amountCol,pointCol].map(c=>column(s,c));
  const optionalColumn=label=>s.getRow(1).values.findIndex(v=>v===label);
  const invoiceCol=optionalColumn("Invoice ID"),paidCol=optionalColumn("Date paid");
  s.eachRow((r,n)=>{
    if(n===1)return;const ref=text(r.getCell(ic));const amount=value(r.getCell(ac));
    if(!ref){assert.ok(!amount||!text(r.getCell(pc)),"存在有费用无预约的行");return;}
    const key=code+":"+ref;assert.ok(!shipments.has(key),"财务预约重复，需要独立趟次编号："+ref);
    const payment={};
    if(code===pickup && invoiceCol>0 && text(r.getCell(invoiceCol)))payment.invoiceId=text(r.getCell(invoiceCol));
    if(code===pickup && paidCol>0){
      const paid=value(r.getCell(paidCol));
      if(paid)payment.paidAt=paid instanceof Date?paid.toISOString():String(paid).trim();
    }
    shipments.set(key,{code,ref,point:text(r.getCell(pc)),cents:cents(amount),payment,split:0,containers:new Set()});
  });
}
const detail=sheet(review,"本期分柜明细");
assert.deepEqual(detail.getRow(4).values.slice(1,10),["预约号","方式","目的仓","海柜号","分摊方式","本柜排车板数","本柜权重","总权重","分得金额 USD"]);
detail.eachRow((r,n)=>{
  if(n<=4)return;const ref=text(r.getCell(1));const code={"卡派":truck,"自提":pickup}[text(r.getCell(2))];
  const fee=shipments.get(code+":"+ref),container=text(r.getCell(4)).toUpperCase();
  assert.ok(fee && container && fee.point===text(r.getCell(3)) && !fee.containers.has(container),"分柜行无法唯一对应财务预约 "+ref);
  const amount=cents(value(r.getCell(9)));fee.split+=amount;fee.containers.add(container);
  const basis=text(r.getCell(5)),weight=Number(value(r.getCell(7))),den=Number(value(r.getCell(8)));
  assert.ok(weight>0 && weight<=den);
  byCode[code].rows.push({ref,container,cents:amount,point:fee.point,...fee.payment,basis:`${basis} ${weight}/${den} · ${text(r.getCell(10))}`});
});
const decisions=sheet(review,"本次核对"), holds=new Set();
decisions.eachRow(r=>{if(text(r.getCell(4))==="待定"){
  const ref=text(r.getCell(1)),code={"卡派":truck,"自提":pickup}[text(r.getCell(2))],key=code+":"+ref;
  const fee=shipments.get(key);assert.ok(fee && !holds.has(key) && fee.cents===cents(value(r.getCell(7))) && !fee.containers.size);
  holds.add(key);byCode[code].pending.push({ref,cents:fee.cents,point:fee.point,...fee.payment});
}});
for(const [key,f] of shipments) assert.ok(holds.has(key)||f.split===f.cents && f.containers.size,"预约金额不平："+f.ref);
for(const [code,group] of Object.entries(byCode)){
  const total=group.rows.concat(group.pending).reduce((s,r)=>s+r.cents,0);
  assert.equal(total,totals[code],code+" 与损益表科目总额不符");
  console.log(code,freightAccounts[code],"明细",group.rows.length,"待定",group.pending,"合计 USD",total/100);
}
const ids=[...new Set(Object.values(byCode).flatMap(g=>g.rows.map(r=>r.container)))];
const pool=name=>{assert.ok(process.env[name],name+" 未设置");return new pg.Client({connectionString:process.env[name],ssl:{rejectUnauthorized:true}});};
const source=pool("SOURCE_DATABASE_URL");await source.connect();const orders=new Map();
try{
  await source.query("begin read only");
  const result=await source.query(`select order_id::int, upper(trim(order_number)) as num, trim(mbl_number) as mbl,order_date::date::text as day from public.orders
    where upper(trim(order_number))=any($1::text[]) and lower(trim(coalesce(status,''))) not in ('archived','cancelled','canceled')`,[ids]);
  const grouped=Map.groupBy(result.rows,r=>r.num);
  const duplicates=result.rows.filter(r=>grouped.get(r.num).length>1);
  const linked=(await source.query(`select distinct od.order_id::int, trim(a.reference_number) as ref,a.delivery_method as method
    from public.order_detail od join oms.appointment_detail_lines l on l.order_detail_id=od.id
    join oms.delivery_appointments a on a.appointment_id=l.appointment_id where od.order_id=any($1::bigint[])`,[duplicates.map(r=>r.order_id)])).rows;
  const unmatched=[];
  for(const [code,group] of Object.entries(byCode))for(const line of group.rows){
    let candidates=grouped.get(line.container)??[];
    if(candidates.length>1){
      if(code===dray){const h=drayIdentity.get(line);candidates=candidates.filter(c=>h.mbl && c.mbl===h.mbl && (!h.date || c.day===h.date));}
      else candidates=candidates.filter(c=>linked.some(x=>x.order_id===c.order_id && x.ref===line.ref && x.method===freightAccounts[code]));
    }
    if(candidates.length!==1)unmatched.push([line.container,line.ref]);else orders.set(line,candidates[0].order_id);
  }
  assert.ok(!unmatched.length,"未找到唯一源订单："+JSON.stringify(unmatched));
}finally{await source.end();}
const db=pool("SYSTEM_DATABASE_URL");await db.connect();
try{
  const apply=flags.includes("--apply");await db.query(apply?"begin":"begin read only");
  if(apply)await db.query(freightTableSql);
  if(apply){
    const protectedPeriod=await db.query(`select 1 from warehouse_freight_actuals
      where period_start=$1 and period_end=$2 and period_only<>'[]'::jsonb for update`,[start,end]);
    assert.equal(protectedPeriod.rowCount,0,"本期有已核定的仅计周期费用，不可用旧版核对表覆盖");
  }
  for(const [code,group] of Object.entries(byCode)){
    const {rows}=await db.query(`select amount from expense_standards where is_active and is_period_ledger and category='warehouse'
      and account_code=$1 and period_start=$2 and period_end=$3`+(apply?" for update":""),[code,start,end]);
    assert.equal(rows.length,1,"请先登记对应周期和科目："+code);
    assert.equal(cents(rows[0].amount),totals[code],"系统周期实账与原表不符："+code);
    const byOrder={};for(const r of group.rows)(byOrder[orders.get(r)]??=[]).push(r);
    const data=[JSON.stringify(byOrder),JSON.stringify(group.pending)];
    const version=createHash("sha256").update(JSON.stringify(data)).digest("hex");
    if(apply)await db.query(`insert into warehouse_freight_actuals (period_start,period_end,account_code,total_cents,by_order,pending,revision)
      values($1,$2,$3,$4,$5,$6,$7) on conflict (period_start,period_end,account_code) do update set
      total_cents=excluded.total_cents, by_order=excluded.by_order,pending=excluded.pending,revision=excluded.revision
      where warehouse_freight_actuals.revision<>excluded.revision`,[start,end,code,totals[code],...data,version]);
  }
  await db.query("commit");console.log(apply?"已登记分柜依据，原账未改":"校验通过，未写入",new Set(orders.values()).size,"个源订单");
}catch(err){await db.query("rollback");throw err;}finally{await db.end();}
