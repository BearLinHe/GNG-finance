import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { parseWarehouseWorkbook } from "../lib/warehouse-expense-import";
import { readFreightCharges } from "../lib/warehouse-freight-workbook";
import { dray, truck, pickup, buildFreightPlan } from "../lib/warehouse-freight-plan";
import { accountingPeriod, currentAccountingPeriod, registeredWarehousePeriods, warehousePeriodOptions, accountTotal, checkWarehouseChanges, validatePeriod, validateAccountRows } from "../lib/warehouse-accounts";
import { periodExpenseInput } from "../lib/period-expense-input";

async function workbook(data: unknown[][], period?: string, storage?:unknown[][]) {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("2026 10月 OAK仓库损益表");
  if (period) sheet.getCell("G1").value = period;
  sheet.addRow(["科目编码", "10月"]);
  for (const row of data) sheet.addRow(row);
  if(storage){const store=book.addWorksheet("仓储收入-其他");for(const row of storage)store.addRow(row);}
  const detail = book.addWorksheet("明细"); detail.mergeCells("A1:B2");
  return Buffer.from(await book.xlsx.writeBuffer());
}
const rentRows=[["107.3.3",151087.66],["107.1.3",45400],["107.1.4.2",23467.5]];
const storageHeader=["部门","客户","Invoice #","Invc金额","支票金额"];
test("September freight tabs use the expense register and the date from each container block",()=>{
  const book=new ExcelJS.Workbook(),s=book.addWorksheet("OAK码头车队运输费-提还柜");
  book.addWorksheet("OAK码头运输费-提还柜"); // Income register, not fleet expense.
  s.addRows([
    ["柜号","MBL","订单日期","提柜日期","柜号","MBL","订单日期","提柜日期","还柜日期","提柜数量",1,"还柜数量",1],
    ["BOX1","M1","2026-08-01","2026-08-26","BOX2","M2","2026-08-02","2026-08-10","2026-08-29","提柜单价",275,"还柜单价",275]
  ]);
  book.addWorksheet("OAK车队运输费-送目标仓点").addRows([["目的地","ISA/预约号","价格"],["MCC1","123",440]]);
  const rows=[{code:dray,amount:550},{code:truck,amount:440}],period=accountingPeriod(2026,9);
  const input=readFreightCharges(book,period,rows)!;
  assert.deepEqual(input.charges.filter(c=>c.code===dray).map(c=>[c.container,c.day,c.mbl,c.orderDay,c.issue]),[
    ["BOX1","2026-08-26","M1","2026-08-01",undefined],["BOX2","2026-08-29","M2","2026-08-02",undefined]]);
  assert.deepEqual(input.charges.filter(c=>c.code===truck).map(c=>[c.ref,c.point,c.cents]),[["123","MCC1",44000]]);
  assert.doesNotThrow(()=>buildFreightPlan(input.charges,input.totals,[],[]));
  assert.throws(()=>readFreightCharges(book,period,[...rows,{code:pickup,amount:1}]),/缺少运费明细表/);
  s.getCell("I1").value="其他";
  s.spliceColumns(4,0,["还柜日期","2026-08-28"]);
  assert.throws(()=>readFreightCharges(book,period,rows),/缺少列：还柜日期/);
  book.addWorksheet("OAK车队运输服务费-提还柜");
  assert.throws(()=>readFreightCharges(book,period,rows),/多张运费明细表/);
});
test("parses a period, posts only expense leaves, preserves gross rent and reads only OAK Gotion invoices", async () => {
  const fixture = await workbook([["107.1",10000], ["107.2.1",323137], ["107.2.1.1",142450], ["107.2.1.2",180687],
    ["107.2.3.3",{formula:"0+0",result:0}],...rentRows,["107.1.3.2",9600]],undefined,[
      ["部门","客户","Invoice #","Invc金额","送仓地点"],["OAK","GOTION","ST123",20586,"AAA"],storageHeader,
      ["OAK"," Gotion ","ST123",20586],["OAK","其他","ST124",2881.5],["SAV","GOTION","ST125",99]]);
  const preview = await parseWarehouseWorkbook(fixture,"财务.xlsx");
  assert.deepEqual(preview.period,{start:"2026-09-26",end:"2026-10-25"});
  assert.equal(preview.rows.length,4);
  assert.equal(preview.rows.find(r=>r.code === "107.2.3.3")?.amount,0);
  assert.equal(accountTotal("107",preview.rows),474224.66);
  assert.deepEqual(preview.rows.find(r=>r.code==="107.3.3")?.rentOffsets,{rentIncome:45400,gotionStorageIncome:20586});
});
test("missing or ambiguous Gotion evidence never falls back to the overall other-storage total",async()=>{
  await assert.rejects(parseWarehouseWorkbook(await workbook(rentRows),"OAK.xlsx"),/明细页/);
  for(const [rows,reason] of [
    [[storageHeader],/缺少 OAK/],
    [[storageHeader,["OAK","GOTION","A",1],["OAK","gotion","A",1]],/重复/],
    [[storageHeader,["OAK","GOTION","A",null]],/金额为空/],
  ] as [unknown[][],RegExp][])await assert.rejects(parseWarehouseWorkbook(await workbook(rentRows,undefined,rows),"OAK.xlsx"),reason);
  const p=await parseWarehouseWorkbook(await workbook(rentRows,undefined,[storageHeader,["OAK","其他","A",23467.5]]),"OAK.xlsx");
  assert.equal(p.rows.find(r=>r.code==="107.3.3")?.rentOffsets?.gotionStorageIncome,0);
});
test("the report's explicit period takes precedence over its month, and invalid dates are rejected", async () => {
  for (const [label, start, end] of [
    ["核算期间：09.26-10.25","2026-09-26","2026-10-25"],
    ["核算期间：2026/09/27 至 2026/10/24","2026-09-27","2026-10-24"]
  ]) {
    const preview = await parseWarehouseWorkbook(await workbook([["107.2.4",100]], label), "财务.xlsx");
    assert.deepEqual(preview.period, {start, end});
  }
  await assert.rejects(parseWarehouseWorkbook(await workbook([["107.2.4",100]], "核算期间：09.31-10.25"), "财务.xlsx"), /有效的起止日期/);
});
test("refuses duplicates, subtotal mismatches, missing detail, missing amounts and unknown expense codes", async () => {
  for (const [rows,message] of [
    [[["107.2.1.1",20],["107.2.1.1",20]],/重复/],
    [[["107.2.1",70],["107.2.1.1",20],["107.2.1.2",40]],/不一致/],
    [[["107.2.1",20],["107.2.1.1",20]],/缺少末级/],
    [[["107.2.4",null]],/金额为空/],
    [[["107.3.20",10]],/未配置/]
  ] as [unknown[][],RegExp][]) await assert.rejects(parseWarehouseWorkbook(await workbook(rows),"OAK.xlsx"),message);
});
test("manual entries require valid dates, cents and a leaf account", () => {
  assert.deepEqual(accountingPeriod(2027,1),{ start:"2026-12-26",end:"2027-01-25" });
  assert.deepEqual(currentAccountingPeriod(new Date(2026,9,25)),accountingPeriod(2026,10));
  assert.deepEqual(currentAccountingPeriod(new Date(2026,9,26)),accountingPeriod(2026,11));
  assert.throws(()=>validatePeriod({start:"2026-02-29",end:"2026-03-01"}));
  assert.throws(()=>validatePeriod({start:"2026-03-01",end:"2026-02-28"}));
  assert.throws(()=>validateAccountRows([{code:"107.2",amount:40}]));
  assert.throws(()=>validateAccountRows([{code:"107.2.4",amount:0.001}]));
  const data = {category:"transport",standardName:"运费",periodStart:"2026-10-01",periodEnd:"2026-10-31",amount:0};
  assert.equal(periodExpenseInput(data).applicationRule,"monthly_prorated");
  assert.equal(periodExpenseInput({...data,periodStart:"2026-09-26",periodEnd:"2026-10-25"}).billingMonth,"2026-10-01");
  assert.throws(()=>periodExpenseInput({...data,category:"warehouse"}));
});

test("pickup shortcuts include only distinct registered date ranges, without filling missing months", () => {
  const october = { start: "2026-09-26", end: "2026-10-25" };
  const custom = { start: "2026-10-01", end: "2026-10-25" };
  const january = { start: "2026-12-26", end: "2027-01-25" };
  assert.deepEqual(registeredWarehousePeriods([]), []);
  assert.deepEqual(registeredWarehousePeriods([october, october]), [october]);
  assert.deepEqual(registeredWarehousePeriods([october, january, custom, october]), [january, custom, october]);
});

test("period menus list earliest first without changing the latest default or preview metadata", () => {
  const august = { start: "2026-08-01", end: "2026-08-25", confirmed: true };
  const september = { ...accountingPeriod(2026, 9), confirmed: true };
  const january = { ...accountingPeriod(2027, 1), confirmed: false };
  const periods = [january, september, august];
  assert.deepEqual(warehousePeriodOptions(periods), [august, september, january]);
  assert.deepEqual(periods, [january, september, august]);
});

test("saves are repeatable without double posting; overlapping periods and stale edits are rejected", () => {
  const code = "107.3.4", posted = [{code, amount:20, exact:true}];
  checkWarehouseChanges([{code,previous:null,amount:20}],posted);
  checkWarehouseChanges([{code,previous:20,amount:0}],posted);
  checkWarehouseChanges([{code,previous:20,amount:null}],posted);
  assert.throws(()=>checkWarehouseChanges([{code,previous:17,amount:0}],posted), /已被修改/);
  assert.throws(()=>checkWarehouseChanges([{code,previous:null,amount:20}],[{...posted[0],exact:false}]), /重叠/);
});

test("rent offsets can be registered without changing gross; stale offsets cannot overwrite a newer confirmation",()=>{
  const rentOffsets={rentIncome:10,gotionStorageIncome:5};
  const row={code:"107.3.3",amount:100,exact:true,rentOffsets};
  checkWarehouseChanges([{code:row.code,amount:100,previous:100,rentOffsets}],[row]);
  assert.throws(()=>checkWarehouseChanges([{code:row.code,amount:100,previous:100,rentOffsets:{...rentOffsets,rentIncome:12}}],[row]),/抵扣已被修改/);
  assert.throws(()=>checkWarehouseChanges([{code:row.code,amount:100,previous:null}],[]),/同时登记/);
});
