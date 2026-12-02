import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { parseWarehouseWorkbook } from "../lib/warehouse-expense-import";
import { accountingPeriod, currentAccountingPeriod, recentAccountingPeriods, accountTotal, checkWarehouseChanges, validatePeriod, validateAccountRows } from "../lib/warehouse-accounts";
import { periodExpenseInput } from "../lib/period-expense-input";

async function workbook(data: unknown[][], period?: string) {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("2026 10月 OAK仓库损益表");
  if (period) sheet.getCell("G1").value = period;
  sheet.addRow(["科目编码", "10月"]);
  for (const row of data) sheet.addRow(row);
  const detail = book.addWorksheet("明细"); detail.mergeCells("A1:B2");
  return Buffer.from(await book.xlsx.writeBuffer());
}
test("parses a period, posts only leaves, preserves zero, ignores income", async () => {
  const fixture = await workbook([["107.1",10000], ["107.2.1",323137], ["107.2.1.1",142450], ["107.2.1.2",180687],
    ["107.2.3.3",{formula:"0+0",result:0}], ["107.3.3",151087.66]]);
  const preview = await parseWarehouseWorkbook(fixture,"财务.xlsx");
  assert.deepEqual(preview.period,{start:"2026-09-26",end:"2026-10-25"});
  assert.equal(preview.rows.length,4);
  assert.equal(preview.rows.find(r=>r.code === "107.2.3.3")?.amount,0);
  assert.equal(accountTotal("107",preview.rows),474224.66);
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

test("pickup shortcuts list twelve consecutive closing periods, rolling over on the 26th", () => {
  const before = recentAccountingPeriods(new Date(2026, 11, 25));
  const after = recentAccountingPeriods(new Date(2026, 11, 26));
  assert.equal(after.length, 12);
  assert.deepEqual(after[0], { start: "2026-12-26", end: "2027-01-25" });
  assert.deepEqual(after.slice(1), before.slice(0, 11));
  assert.deepEqual(after[3], { start: "2026-09-26", end: "2026-10-25" });
  assert.deepEqual(after.at(-1), { start: "2026-01-26", end: "2026-02-25" });
});

test("saves are repeatable without double posting; overlapping periods and stale edits are rejected", () => {
  const code = "107.3.3", posted = [{code, amount:20, exact:true}];
  checkWarehouseChanges([{code,previous:null,amount:20}],posted);
  checkWarehouseChanges([{code,previous:20,amount:0}],posted);
  checkWarehouseChanges([{code,previous:20,amount:null}],posted);
  assert.throws(()=>checkWarehouseChanges([{code,previous:17,amount:0}],posted), /已被修改/);
  assert.throws(()=>checkWarehouseChanges([{code,previous:null,amount:20}],[{...posted[0],exact:false}]), /重叠/);
});
