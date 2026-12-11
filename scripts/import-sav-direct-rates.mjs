// One-time import of the reviewed SAV fixed-destination sheets; never writes per-order expenses.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {basename} from "node:path";
import ExcelJS from "exceljs";
import pg from "pg";

const [oct,nov,...flags]=process.argv.slice(2);
assert.ok(oct&&nov&&flags.every(f=>f==="--apply"),"expected October and November SAV workbooks, optionally --apply");
const sheetName="SAV车队-卡派后程单价更新表";
const periods=[
  [oct,"2026-09-26",25,"9ccd1e59cc1bd0ff6d17743c889e3795eaef82770525c5db4058888a8d5e8332"],
  [nov,"2026-10-26",29,"6d8c3ef14b9c7b1838a033970191e579f6a0a976e3d5e615b9b31d0fe16a9b47"],
];
const batches=[];
for(const [file,start,count,hash] of periods){
  const buf=await readFile(file);assert.equal(createHash("sha256").update(buf).digest("hex"),hash,"文件与已核对的报价表不同");
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(buf);
  const s=wb.getWorksheet(sheetName);assert.equal(s.getCell("B1").value,"仓点");assert.equal(s.getCell("F1").value,"价格");
  const rows=[];
  s.eachRow((r,row)=>{
    const point=r.getCell(2).text.trim().toUpperCase();
    if(!/^(WAL-)?[A-Z]{3}[0-9]$/.test(point)&&point!=="IUSR")return;
    assert.equal(Number(r.getCell(3).value),31302);
    const cell=r.getCell(6),usd=cell.type===ExcelJS.ValueType.Formula?cell.result:cell.value;
    assert.ok(typeof usd==="number"&&Number.isSafeInteger(usd*100)&&usd>0);
    rows.push({point,delivery_cents:usd*100,source_row:row});
  });
  rows.sort((a,b)=>a.point.localeCompare(b.point));assert.equal(new Set(rows.map(r=>r.point)).size,count);assert.equal(rows.length,count);
  batches.push({start,rows,file:basename(file),hash});console.log(start,count,"个固定仓点");
}
if(flags.includes("--apply")){
  const db=new pg.Client({connectionString:process.env.SYSTEM_DATABASE_URL,ssl:{rejectUnauthorized:true}});await db.connect();
  try{
    await db.query("begin");await db.query("select pg_advisory_xact_lock(hashtext('sav_direct_rate_catalog'))");
    await db.query(`create table if not exists sav_direct_rate_catalog (
      starts_on date not null,point text not null,delivery_cents integer not null check(delivery_cents>0),
      source_file text not null,source_sha text not null,source_row integer not null,primary key(starts_on,point))`);
    for(const b of batches){
      const args=[b.start,JSON.stringify(b.rows),b.file,b.hash];
      const inserted=await db.query(`insert into sav_direct_rate_catalog(starts_on,point,delivery_cents,source_file,source_sha,source_row)
        select $1,point,delivery_cents,$3,$4,source_row from jsonb_to_recordset($2) x(point text,delivery_cents int,source_row int) on conflict do nothing`,args);
      const saved=await db.query("select point,delivery_cents,source_row,source_sha from sav_direct_rate_catalog where starts_on=$1",[b.start]);
      assert.equal(saved.rowCount,b.rows.length);assert.ok(b.rows.every(r=>saved.rows.some(s=>s.point===r.point&&s.delivery_cents===r.delivery_cents&&s.source_row===r.source_row&&s.source_sha===b.hash)),"已有报价不一致，不覆盖");
      console.log(b.start,"新增",inserted.rowCount);
    }
    await db.query("commit");
  }catch(e){await db.query("rollback");throw e}finally{await db.end()}
}
