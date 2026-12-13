import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import {parseSavWarehouseWorkbook,readSavWarehouseBook} from "../lib/sav-warehouse-book";
import {planSavLedger} from "../lib/sav-warehouse-ledger";
import {parseWarehouseWorkbook} from "../lib/warehouse-expense-import";
import {buildFreightPlan,dray,truck} from "../lib/warehouse-freight-plan";

test("September SAV uses the fleet expense tabs and keeps MBL and order dates local to each leg",async()=>{
  const b=new ExcelJS.Workbook();
  const summary=b.addWorksheet("9月");
  summary.addRows([
    ["2026 09月 SAV仓库损益表","核算期间：08.26-09.25"],
    ["类型","科目明细","科目编码","9月"],
    ["支出","成本",108.2,490],["支出","提还柜","108.2.1.1",270],
    ["支出","送仓","108.2.1.2",200],["支出","自提","108.2.2.1",20],
    ["支出","费用",108.3,1],["支出","仓库租金","108.3.3",1]
  ]);
  b.addWorksheet("SAV码头运输费-提还柜").addRow(["客户","Container#","Invc金额"]);
  const fleet=b.addWorksheet("SAV车队运输费-提还柜");
  fleet.addRows([
    ["柜号","订单日期","操作方式","柜号","MBL","订单日期","操作方式","提柜数量",1,"还柜数量",1],
    ["A","2026-09-15","拆柜","B","B-MBL","2026-09-10","拆柜","提柜单价",135,"还柜单价",135]
  ]);
  b.addWorksheet("SAV车队运输费-送目标仓").addRows([
    ["预约号码","Trailer/柜号","送货日期","目的地","派送方式","卸货顺序","板数","送仓司机","价格"],
    ["ISA1","925","2026-09-12","P","卡派","1/2",0,"D",200]
  ]);
  b.addWorksheet("亚马逊自提 ").addRows([
    ["Invoice ID","Shipment ID","Date paid","Amount paid","Amount paid unit","Shipment delivery location"],
    ["I","S","2026-09-18",20,"USD","ABC1"]
  ]);
  const parsed=await parseSavWarehouseWorkbook(Buffer.from(await b.xlsx.writeBuffer()));
  const rows=parsed.charges.filter(c=>c.code===dray);
  assert.deepEqual(rows.map(c=>[c.container,c.orderDay,c.orderMode,c.mbl]),[
    ["A","2026-09-15","unload",undefined],["B","2026-09-10","unload","B-MBL"]]);
  assert.equal(parsed.charges.find(c=>c.code===truck)?.reportedPallets,0);
  const orders=[
    {id:1,container:"A",mode:"unload",day:"2026-09-15",mbl:null},
    {id:2,container:"A",mode:"direct_delivery",day:"2026-09-01",mbl:"X"}
  ];
  const plan=(row:typeof rows[number])=>buildFreightPlan([row],{[dray]:13500},orders,[])[dray];
  assert.equal(plan(rows[0]).byOrder[1][0].cents,13500);
  assert.equal(plan({...rows[0],orderDay:undefined}).pending.length,1);
  assert.equal(plan({...rows[0],orderMode:undefined}).pending.length,1);
  assert.equal(plan({...rows[0],orderDay:"2026-09-01"}).pending.length,1);
  b.addWorksheet("SAV车队运输服务费-提还柜");
  assert.throws(()=>readSavWarehouseBook(b),/多张运费明细表/);
  b.removeWorksheet(fleet.id);
  b.removeWorksheet(b.getWorksheet("SAV车队运输服务费-提还柜")!.id);
  assert.throws(()=>readSavWarehouseBook(b),/缺少 SAV车队运输服务费-提还柜/);
});

function legacyBook(){
  const book=new ExcelJS.Workbook(),s=book.addWorksheet("8月");
  s.addRow(["2026 08月 SAV仓库损益表","核算期间：08.01-08.25"]);
  s.addRow(["类型","科目明细","科目编码","8月"]);
  for(const [label,code,amount] of [
    ["成本合计：",107.2,502],["SAV码头车队运输费-提还柜","107.2.1.1",270],["SAV码头车队运输费-送目标仓点","107.2.1.2",200],
    ["Amazon-Amazon Freight自提","107.2.2.1",20],["卡板（durms pallets）","107.2.5",12],
    ["费用合计：",107.3,30],["拿货平台账号费","107.3.7",10],["快递费","107.3.8",20],
    ["维修费","107.3.9",{formula:"D12",result:0}],["维修费-维修部帮SAV仓库维修","107.3.9.1",0]
  ])s.addRow(["支出",label,code,amount]);
  const d=book.addWorksheet("SAV码头车队运输费-提还柜");
  d.addRows([["部门","Container#","Invoice #","拆柜-提还柜数量",1],["SAV","A-2","I1","拆柜-提还柜单价",270]]);
  const t=book.addWorksheet("SAV码头车队运输费-送目标仓点");
  t.addRows([["派送方式","Trailer","目的地","ISA","预约日期","送仓司机","备注","价格"],
    ["卡派",123,"GA 12345","X","8月5日","D","两卸第一卸",180],["卡派",null,"ABC1","Y","8月5日","D","两卸第二卸",20]]);
  t.mergeCells("B2:B3");
  book.addWorksheet("亚马逊自提").addRows([["Invoice ID","Shipment ID","Shipment Ref ID","Date paid","Amount paid","Amount paid unit","Shipment delivery location"],
    ["I","Z","Z","2026-08-04",20,"USD","ABC1"]]);
  return book;
}

test("legacy SAV uses the printed short period, maps old accounts by meaning and pools merged trailer blocks",async()=>{
  const b=await parseSavWarehouseWorkbook(Buffer.from(await legacyBook().xlsx.writeBuffer()));
  assert.deepEqual([b.start,b.end,b.cost,b.expense],["2026-08-01","2026-08-25",50200,3000]);
  assert.deepEqual(b.shared.find(a=>a.label.startsWith("卡板")),{code:"108.2.6",sourceCode:"107.2.5",label:"卡板（durms pallets）",cents:1200});
  assert.equal(b.shared.find(a=>a.label==="快递费")?.code,"108.3.7");
  assert.equal(b.charges.find(c=>c.code===dray)?.container,"A-2");
  assert.deepEqual(b.charges.filter(c=>c.code===truck).map(c=>c.trip),["1/2","2/2"].map(sequence=>({day:"2026-08-05",trailer:"123",driver:"D",block:2,sequence})));
  const orders=[{id:1,container:"A-2",mbl:null,day:null}],members=[{id:1,container:"A-2",unload:b.start}];
  const stops=["X","Y"].map((ref,i)=>({ref,id:ref,method:i?"卡派":"私仓",point:i?"ABC1":"GA 12345",enabled:true,completed:true,rejected:false,
    lines:[{id:i+1,container:i?"B":"A-2",pallets:i?3:1}]}));
  const plan=planSavLedger(b,"8月.xlsx",members,orders,stops);
  assert.deepEqual(Object.values(plan.freight[truck].byOrder).flat().map(l=>l.cents),[5000,15000]);
  const mixed=planSavLedger(b,"8月.xlsx",members,orders,[...stops,{...stops[0],method:"卡派",id:"other"}]);
  assert.equal(mixed.freight[truck].pending.length,2);
});
test("a legacy SAV summary can move its account and month columns, but is never an OAK register",async()=>{
  const b=legacyBook(),s=b.worksheets[0];
  s.eachRow((r,n)=>{
    if(n===1)return;
    r.getCell(6).value=r.getCell(3).value;
    r.getCell(3).value=null;
    r.getCell(7).value=n===2?"０８ 月":r.getCell(4).formula?{formula:"G12",result:0}:r.getCell(4).value;
    r.getCell(4).value=null;
  });
  const buf=Buffer.from(await b.xlsx.writeBuffer());
  const parsed=await parseSavWarehouseWorkbook(buf);
  assert.equal(parsed.cost,50200);
  assert.equal(parsed.expense,3000);
  await assert.rejects(parseWarehouseWorkbook(buf,"OAK.xlsx"),/在 SAV 仓库支出/);
  s.getCell("G11").value={formula:"G12"};
  await assert.rejects(parseSavWarehouseWorkbook(Buffer.from(await b.xlsx.writeBuffer())),/G11 金额无效/);
});
test("legacy counts reconcile independently: ambiguous lists are held, not trimmed or spread",()=>{
  const b=legacyBook(),d=b.getWorksheet("SAV码头车队运输费-提还柜")!;
  d.addRow(["SAV","B-2","I2"]);
  const rows=readSavWarehouseBook(b).charges.filter(c=>c.code===dray);
  assert.equal(rows.length,1);assert.match(rows[0].issue!,/计费 1 笔.*2 行/);
  assert.equal(rows[0].cents,27000);assert.equal(rows[0].container,undefined);
  d.getCell("E2").value=260;assert.throws(()=>readSavWarehouseBook(b),/单价与科目金额不符/);
  b.worksheets[0].getCell("D3").value=501;assert.throws(()=>readSavWarehouseBook(b),/501.00.*502.00/);
  b.worksheets[0].getCell("C3").value=108.2;assert.throws(()=>readSavWarehouseBook(b),/版本不一致/);
});
