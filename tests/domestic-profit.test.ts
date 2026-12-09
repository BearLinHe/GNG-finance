import {test} from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {openSalesWorkbook} from "../lib/domestic-sales-workbook";
import {checkSales,parseSalesInput,type SourceContainerMatch,type DomesticEntry,type SalesRow} from "../lib/domestic-profit";
import {applyDomesticEntries,type MatchedExpenseLine} from "../lib/profit-calculation";
import type {SourceInvoiceSummary} from "../lib/source-db";

const row:SalesRow={department:"OAK",row:58,container:"WHSU6934747",invoice:"ZO20261022002",billCents:97000,cents:7000};
const tab={sheet:"10月直送OAK",file:"销售.xlsx",rows:[row]};
const source:SourceContainerMatch={container:row.container,orderId:42,mode:"direct_delivery",bills:[{invoice:row.invoice,billCents:97000}]};
const entry:DomesticEntry={...row,file:tab.file,sheet:tab.sheet,id:"1",orderId:42,mode:source.mode,cents:7000};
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
test("客户 distinguishes departments before matching even when the same number appears in SAV",async()=>{
  const w=new ExcelJS.Workbook(),s=w.addWorksheet("9月直送");
  s.addRow(["客户","客户名称","柜号","国内利润"]);
  s.addRow([" oak ","Client"," box ",2]);s.addRow(["SAV","Other","BOX",500]);s.addRow(["","OAK","BOX",9]);
  const b=await openSalesWorkbook(new Uint8Array(await w.xlsx.writeBuffer()));
  assert.deepEqual(await b.read(s.name),[{department:"OAK",row:2,container:"BOX",invoice:"",billCents:null,cents:200}]);
});
test("match a unique OAK order by container alone; invoices and mode are advisory",()=>{
  const result=(sources:SourceContainerMatch[],saved:DomesticEntry[]=[])=>checkSales(tab,sources,saved)[0];
  for(const bills of [[],[{invoice:"DIFFERENT",billCents:123}],[{invoice:row.invoice,billCents:123}],source.bills])
    assert.equal(result([{...source,bills}]).status,"ready");
  assert.equal(result([{...source,mode:"unload"}]).mode,"unload");
  assert.equal(result([{...source,container:"OTHER"}]).status,"review");
  assert.equal(result([source,{...source,orderId:50}]).status,"review");
  assert.equal(result([source],[entry]).status,"existing");
  assert.equal(result([source],[{...entry,cents:0}]).status,"review");
  assert.equal(result([source],[{...entry,invoice:"RENAMED"}]).status,"review");
  assert.equal(parseSalesInput({...tab,rows:[{...row,container:" whsu6934747 "}]}).rows[0].container,row.container);
  assert.throws(()=>parseSalesInput({...tab,sheet:"10月直送SAV"}));assert.throws(()=>parseSalesInput({...tab,rows:[{...row,cents:NaN}]}));
  assert.throws(()=>parseSalesInput({...tab,rows:[{...row,department:"SAV" as "OAK"}]}));
});
test("one container can have multiple distinct sales rows; duplicate or ambiguous rows cannot charge twice",()=>{
  const result=(rows:SalesRow[],saved:DomesticEntry[]=[])=>checkSales({...tab,rows},[source],saved).map(r=>r.status);
  const another={...row,row:59,invoice:"SECOND",cents:-3000};
  assert.deepEqual(result([row,another],[entry]),["existing","ready"]);
  assert.deepEqual(result([row,{...row,row:59}]),["review","review"]);
  assert.deepEqual(result([{...row,invoice:"",billCents:null,cents:0}]),["ready"]);
  assert.deepEqual(result([{...row,invoice:""},another]),["review","review"]);
  assert.deepEqual(result([{...row,cents:null}]),["review"]);
});
test("container shares survive invoice changes, charge once, and do not complete unpriced work",()=>{
  const invoice={invoiceNumber:row.invoice,invoiceId:11,totalAmount:970,invoiceStatus:"approved"} as SourceInvoiceSummary;
  const order={sourceInvoices:[invoice],containerNumber:row.container,operationMode:source.mode,sourceOrderId:42};
  const base={expenseLines:[] as MatchedExpenseLine[],expenses:[],totalExpense:0,hasAllocatedCosts:false};
  const direct=applyDomesticEntries(base,order,[entry]);
  assert.equal(direct.totalExpense,70);assert.equal(direct.hasAllocatedCosts,false);
  const share=direct.expenseLines.find(l=>l.category==="domestic")!;
  assert.match(share.condition,/第 58 行/);
  assert.equal(applyDomesticEntries(base,{...order,sourceInvoices:[{...invoice,invoiceStatus:"void"}]},[entry]).totalExpense,70);
  assert.equal(applyDomesticEntries(base,{...order,sourceInvoices:[{...invoice,totalAmount:980}]},[entry]).expenseLines.find(l=>l.category==="domestic")?.matched,true);
  assert.equal(applyDomesticEntries(base,{...order,sourceOrderId:33},[entry]).totalExpense,0);
  assert.equal(applyDomesticEntries(base,{...order,containerNumber:"OTHER"},[entry]).totalExpense,0);
  const unload={...order,operationMode:"unload"},cost={...entry,mode:"unload",cents:-3000};
  const priced={...base,hasAllocatedCosts:true,expenseLines:[{...share,key:"freight",category:"warehouse" as const,amount:180}]};
  const applied=applyDomesticEntries(priced,unload,[cost]);assert.equal(applied.totalExpense,150);assert.equal(applied.hasAllocatedCosts,true);
  const multiple=applyDomesticEntries(priced,{...unload,sourceInvoices:[invoice,{...invoice,invoiceId:22,invoiceNumber:"B"}]},[cost,{...entry,id:"2"}]);
  assert.equal(multiple.totalExpense,220);assert.equal(multiple.hasAllocatedCosts,true);
  assert.equal(applyDomesticEntries(priced,{...unload,sourceInvoices:[]},[cost]).hasAllocatedCosts,false);
});
