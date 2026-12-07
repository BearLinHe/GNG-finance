import {test} from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {openSalesWorkbook} from "../lib/domestic-sales-workbook";
import {checkSales,parseSalesInput,type SourceSale,type DomesticEntry} from "../lib/domestic-profit";
import {applyDomesticEntries,type MatchedExpenseLine} from "../lib/profit-calculation";
import type {SourceInvoiceSummary} from "../lib/source-db";

const row={row:58,container:"WHSU6934747",invoice:"ZO20261022002",billCents:97000,cents:7000};
const tab={sheet:"10月直送OAK",file:"销售.xlsx",rows:[row]};
const source:SourceSale={...row,orderId:42,invoiceId:11,mode:"direct_delivery",voided:false};
const entry:DomesticEntry={...source,...tab, row:58,cents:7000};
test("worksheet headers, OAK scope and actual cached values, not formatting or repeated dock lines",async()=>{
  const w=new ExcelJS.Workbook(),s=w.addWorksheet("10月拆柜OAK");w.addWorksheet("10月直送SAV");
  s.addRow(["Invoice #","部门","国内利润","Container#","Invc金额","利润调整"]);
  s.addRow(["A","OAK",{formula:"2+1",result:3},"TEST",970,100]);
  s.addRow([null,"OAK",0,null,null,0]);
  s.addRow(["B","SAV",30,"OTHER",100,0]);
  s.addRow(["C","OAK",{formula:"3-3",result:0},"ZERO",10]);
  s.addRow(["D","OAK",{formula:"1-1"},"MISSING",10]);
  s.addRow(["E","OAK",-1.25,"CREDIT",10]);
  const b=await openSalesWorkbook(new Uint8Array(await w.xlsx.writeBuffer()));
  assert.deepEqual(b.sheets,[s.name]);
  const rows=await b.read(s.name);
  assert.deepEqual(rows.map(r=>[r.row,r.invoice,r.cents]),[[2,"A",300],[5,"C",0],[6,"D",null],[7,"E",-125]]);
});
test("match a single nonvoid source invoice including amount, mode and container",()=>{
  const result=(rows:SourceSale[],saved:DomesticEntry[]=[])=>checkSales(tab,rows,saved)[0].status;
  assert.equal(result([source]),"ready");assert.equal(result([source],[entry]),"existing");
  for(const changes of [{container:"OTHER"},{mode:"unload"},{invoice:"OTHER"},{voided:true},{billCents:123}])
    assert.equal(result([{...source,...changes}]),"review");
  assert.equal(result([source,source]),"review");assert.equal(result([source],[{...entry,cents:0}]),"review");
  assert.ok(checkSales({...tab,rows:[row,{...row,row:59}]},[source],[]).every(r=>r.status==="review"));
  assert.throws(()=>parseSalesInput({...tab,sheet:"10月直送SAV"}));assert.throws(()=>parseSalesInput({...tab,rows:[{...row,cents:NaN}]}));
});
test("invoice-specific costs do not complete an unpriced direct delivery or charge voided invoices",()=>{
  const invoice={invoiceNumber:row.invoice,invoiceId:11,totalAmount:970,invoiceStatus:"approved"} as SourceInvoiceSummary;
  const order={sourceInvoices:[invoice],containerNumber:row.container,operationMode:source.mode,sourceOrderId:42};
  const base={expenseLines:[] as MatchedExpenseLine[],expenses:[],totalExpense:0,hasAllocatedCosts:false};
  const direct=applyDomesticEntries(base,order,[entry]);
  assert.equal(direct.totalExpense,70);assert.equal(direct.hasAllocatedCosts,false);
  assert.match(direct.expenseLines[0].condition,/第 58 行/);
  assert.equal(applyDomesticEntries(base,{...order,sourceInvoices:[{...invoice,invoiceStatus:"void"}]},[entry]),base);
  assert.equal(applyDomesticEntries(base,{...order,sourceInvoices:[{...invoice,totalAmount:980}]},[entry]).expenseLines[0].matched,false);
  const unload={...order,operationMode:"unload"},cost={...entry,mode:"unload",cents:-3000};
  const priced={...base,hasAllocatedCosts:true,expenseLines:[{...direct.expenseLines[0],key:"freight",category:"warehouse" as const,amount:180}]};
  const applied=applyDomesticEntries(priced,unload,[cost]);assert.equal(applied.totalExpense,150);assert.equal(applied.hasAllocatedCosts,true);
  const partial=applyDomesticEntries(priced,{...unload,sourceInvoices:[invoice,{...invoice,invoiceId:22,invoiceNumber:"B"}]},[cost]);
  assert.equal(partial.hasAllocatedCosts,false);
});
