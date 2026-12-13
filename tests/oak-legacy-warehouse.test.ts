import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { parseWarehouseWorkbook } from "../lib/warehouse-expense-import";
import { accountTotal } from "../lib/warehouse-accounts";
import { readFreightCharges } from "../lib/warehouse-freight-workbook";
import { dray, truck } from "../lib/warehouse-freight-plan";

const period={start:"2026-08-01",end:"2026-08-25"};
async function oldReport(change?:(s:ExcelJS.Worksheet)=>void) {
  const book=new ExcelJS.Workbook(), s=book.addWorksheet("2026 08月 OAK仓库损益表");
  s.addRows([
    ["核算期间：08.01-08.25"],
    ["科目明细","科目编码","8月"],
    ["成本合计：","106.2",{formula:"C4+C7+C9+C14+C15+C16",result:210}],
    ["OAK码头车队运输费","106.2.1",100],
    ["OAK码头车队运输费-提还柜","106.2.1.1",70],
    ["OAK码头车队运输费-送目标仓点","106.2.1.2",30],
    ["Amazon","106.2.2",{formula:"C8+C9",result:70}],
    ["Amazon-Amazon Freight自提","106.2.2.1",50],
    ["LTL 车行","106.2.3",{formula:"C10+C11+C12+C13",result:20}],
    ["LTL 车行-Uber Freight","106.2.3.1",0],
    ["LTL 车行-Flock Freight","106.2.3.2",12],
    ["LTL 车行-Mothership","106.2.3.3",8],
    ["LTL 车行-龙海","106.2.3.4",0],
    ["人工","106.2.4",10],
    ["卡板（durms pallets）","106.2.5",6],
    ["缠绕膜","106.2.6",4],
    ["仓租收入","106.1.3",20],
    ["仓储收入","106.1.4",50],
    ["仓库租金","106.3.3",300],
    ["拿货平台账号费","106.3.7",0],
    ["快递费","106.3.8",7],
    ["电费","106.3.11",3],
  ]);
  book.addWorksheet("仓储收入").addRows([
    ["部门","客户","Invoice #","Invc金额","支票金额"],
    ["OAK","Gotion","A",45],["OAK","other","B",5],
  ]);
  change?.(s);
  return parseWarehouseWorkbook(Buffer.from(await book.xlsx.writeBuffer()),"oak.xlsx");
}

test("OAK 106: remap by label, use explicit dates and only count Gotion storage and one LTL charge",async()=>{
  const {rows,notes,period:p}=await oldReport();
  assert.deepEqual(p,period);
  assert.equal(accountTotal("107.2",rows),190);
  assert.equal(accountTotal("107.3",rows),310);
  assert.match(notes!.join(" "),/重复计算 LTL \$20\.00/);
  assert.deepEqual(rows.find(r=>r.code==="107.3.3")?.rentOffsets,{rentIncome:20,gotionStorageIncome:45});
  for(const [code,amount] of Object.entries({"107.2.6":6,"107.2.7":4,"107.3.7":7,"107.3.10":3}))
    assert.equal(rows.find(r=>r.code===code)?.amount,amount);
  assert.ok(!rows.some(r=>r.code==="107.2.5"||r.code==="107.3.11"));
});

test("OAK 106: never guess from a matching difference, a changed chart or an unmapped charge",async()=>{
  await assert.rejects(oldReport(s=>{s.getCell("C7").value=70;}),/不一致/);
  await assert.rejects(oldReport(s=>{s.getCell("C3").value={formula:"C4+C7+C9+C14+C15+C16",result:211};}),/不一致/);
  await assert.rejects(oldReport(s=>{s.getCell("A15").value="工资税";}),/名称或编码不符/);
  await assert.rejects(oldReport(s=>{s.getCell("C20").value=1;}),/未配置/);
  await assert.rejects(oldReport(s=>{s.getCell("B20").value="107.3.7";}),/同时包含/);
  const normal=await oldReport(s=>{s.getCell("C7").value=50;s.getCell("C3").value=190;});
  assert.doesNotMatch(normal.notes!.join(" "),/重复计算/);
});

test("OAK combined dray: count merged container blocks once and require the register to reconcile",()=>{
  const book=new ExcelJS.Workbook(),s=book.addWorksheet("OAK码头车队运输费-提还柜");
  s.addRows([["部门","Container#","Invoice #","拆柜-提还柜数量",2],
    ["OAK","A","I1","拆柜-提还柜单价",550],["OAK"],["OAK","B","I2"]]);
  s.mergeCells("B2:B3");
  const read=()=>readFreightCharges(book,period,[{code:dray,amount:1100}])!;
  assert.deepEqual(read().charges.map(c=>[c.container,c.row,c.cents]),[["A",2,55000],["B",4,55000]]);
  s.getCell("E2").value=275;
  assert.throws(read,/单价/);
  s.getCell("E1").value=4;
  assert.throws(read,/数量/);
});

test("OAK mixed dispatch headers: exclude hidden charges only when visible lines alone reconcile",()=>{
  const book=new ExcelJS.Workbook(),s=book.addWorksheet("OAK码头车队运输费-送目标仓点");
  s.addRows([[],["trailer号码","送货日期","目的地","重量","PO","ISA和预约时间","送仓司机","贺麟提供价格"],
    ["309","8月1日","SMF3","第一卸","一车两卸","SMF3-619985583 08/01/2026 10:00 PDT","A",400],
    [null,"8月1日","SCK4","第二卸",null,"SCK4--322977008992 08/01/2026 13:00 PDT","A",200],
    ["101","8月1日","TST1","","","123456789 08/01/2026","B",150],
    ["派送方式","送仓时间","目的地","板数","ISA/预约号","贺麟提供价格"],
    ["卡派","2026-08-25","MCC1",25,"87059056997",520]]);
  s.mergeCells("A3:A4");s.mergeCells("E3:E4");s.getRow(5).hidden=true;
  const notes:string[]=[];
  const read=(amount:number)=>readFreightCharges(book,period,[{code:truck,amount}],notes)!.charges;
  const lines=read(1120);
  assert.deepEqual(lines.map(c=>[c.row,c.ref,c.trip?.sequence]),[[3,"619985583","1/2"],[4,"322977008992","2/2"],[7,"87059056997",undefined]]);
  assert.equal(lines[0].trip?.day,"2026-08-01");
  assert.equal(lines[2].reportedPallets,25);
  assert.match(notes.join(" "),/隐藏行 5/);
  assert.equal(read(1270).length,4);
  assert.throws(()=>read(1150),/金额不符/);
});
