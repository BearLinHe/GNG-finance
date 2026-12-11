import {test} from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {openSalesWorkbook} from "../lib/domestic-sales-workbook";
import {checkDirectCosts,directCostSheet,includesDirectDray} from "../lib/direct-cost";
import {applyDomesticEntries} from "../lib/profit-calculation";
import type {SalesTab} from "../lib/domestic-profit";
import type {SourceInvoiceSummary} from "../lib/source-db";

const file="2026海柜销售.xlsx",sheet="10.26-11.25OAK直送";
const tab:SalesTab={file,sheet,rows:[{department:"OAK",row:3,container:"BOX",destination:"SCK8",invoice:"INV",cents:98000,billCents:144000}]};
const source={orderId:1,container:"BOX",mode:"direct_delivery",bills:[]};
const cost={...source,file,sheet,row:3,invoice:"INV",destination:"SCK8",cents:98000};
const quote={version:"v1",source:"仓点报价",startsOn:"2026-12-09",destination:"SCK8",tripCents:44000,
  gateCents:6000,drayCents:12000,chassisCents:12000,storageCents:6000,markupPercent:30};

test("direct sales read the named base column, not extras, ALL-IN, invoice, profit, or a destination default",async()=>{
  for(const header of ["公司成本","仓点成本价","仓点成本"]){
    const b=new ExcelJS.Workbook(),s=b.addWorksheet("8月直送");b.addWorksheet("8月拆柜");b.addWorksheet("直送SAV");
    s.addRow(["客户","客户","柜号","账单金额","目的地","ALL-IN",header,"费用合计","成本费用合计","国内利润"]);
    s.addRow(["OAK","A","box",1440,"SCK8",1100,980,340,1320,220]);
    s.addRow(["SAV","A","box",1500,"SCK8",1200,1000,100,1100,0]);
    s.addRow(["OAK","B","B",620,"SCK8",0,null,620,620,0]);
    const book=await openSalesWorkbook(new Uint8Array(await b.xlsx.writeBuffer()),"directCost");
    assert.deepEqual(book.sheets,["8月直送"]);
    assert.deepEqual((await book.read(s.name)).map(r=>[r.container,r.destination,r.cents]),[["BOX","SCK8",98000],["B","SCK8",null]]);
  }
});
test("one quote per OAK direct order, never overwrites a different price or prices a blank",()=>{
  assert.equal(directCostSheet(file,"7月直送"),false);
  assert.equal(directCostSheet("2027海柜销售.xlsx","1月直送"),true);
  const check=(sources=[source],saved:typeof cost[]=[],t=tab)=>checkDirectCosts(t,sources,saved)[0].status;
  assert.equal(check(),"ready");assert.equal(check([source],[cost]),"existing");
  assert.equal(check([source],[{...cost,cents:1000}]),"review");
  assert.equal(check([{...source,mode:"unload"}]),"review");
  assert.equal(check([source,{...source,orderId:2}]),"review");
  assert.equal(check([source],[],{...tab,rows:[...tab.rows,{...tab.rows[0],row:4}]}),"review");
  assert.equal(check([source],[],{...tab,rows:[{...tab.rows[0],cents:null}]}),"review");
});
test("direct P&L requires both the formula price and a sales share; legacy base prices never fill either gap",()=>{
  const order={sourceOrderId:1,operationMode:"direct_delivery",containerNumber:"BOX",sourceInvoices:[{invoiceStatus:"approved"} as SourceInvoiceSummary]};
  const base={expenseLines:[],expenses:[],totalExpense:0,hasAllocatedCosts:false};
  const share={...cost,id:"d1",billCents:144000,cents:22000};
  const priced=applyDomesticEntries(base,order,[share],{...cost,quote});
  assert.equal(priced.totalExpense,1260);assert.equal(priced.hasAllocatedCosts,true);assert.equal(priced.expenseLines.length,2);
  for(const cents of [0,-3000]){
    const r=applyDomesticEntries(base,order,[{...share,cents}],{...cost,quote});
    assert.equal(r.totalExpense,1040+cents/100);assert.equal(r.hasAllocatedCosts,true);
  }
  const noShare=applyDomesticEntries(base,order,[],{...cost,quote});
  assert.equal(noShare.totalExpense,1040);assert.equal(noShare.hasAllocatedCosts,false);
  assert.deepEqual(noShare.expenseLines.filter(l=>!l.matched).map(l=>l.standardName),["国内利润分成"]);
  const noQuote=applyDomesticEntries(base,order,[share],cost);
  assert.equal(noQuote.totalExpense,220);assert.equal(noQuote.hasAllocatedCosts,false);
  assert.equal(applyDomesticEntries(base,order,[],cost).expenseLines.filter(l=>!l.matched).length,2);
  assert.equal(applyDomesticEntries(base,order,[share]).hasAllocatedCosts,false);
  assert.equal(applyDomesticEntries(base,{...order,containerNumber:"OTHER"},[],cost).hasAllocatedCosts,false);
  assert.equal(applyDomesticEntries(base,{...order,sourceInvoices:[]},[share],{...cost,quote}).hasAllocatedCosts,false);
  assert.equal(applyDomesticEntries(base,{...order,operationMode:"unload"},[],cost),base);
  const unload={...order,operationMode:"unload"},approved={...cost,beforeUnload:true};
  const reviewed=applyDomesticEntries(base,unload,[],approved);
  assert.equal(reviewed.totalExpense,980);assert.equal(reviewed.hasAllocatedCosts,false);
  assert.equal(reviewed.expenseLines.filter(l=>l.matched).length,1);
  assert.equal(applyDomesticEntries(base,{...unload,sourceOrderId:2},[],approved),base);
  assert.equal(applyDomesticEntries(base,{...unload,containerNumber:"OTHER"},[],approved),base);
});
test("explicitly reviewed rows do not become importable, including on a repeat upload",()=>{
  const unload={...source,mode:"unload"}, approved={...cost,beforeUnload:true};
  assert.equal(checkDirectCosts(tab,[unload],[approved])[0].status,"existing");
  assert.equal(checkDirectCosts(tab,[unload],[{...approved,cents:50000}])[0].status,"review");
  const skip={container:cost.container,invoice:cost.invoice,cents:cost.cents};
  assert.equal(checkDirectCosts(tab,[source],[],[skip])[0].status,"excluded");
  assert.equal(checkDirectCosts(tab,[source],[],[{...skip,cents:50000}])[0].status,"review");
  assert.equal(checkDirectCosts(tab,[source],[],[{...skip,invoice:"OTHER"}])[0].status,"ready");
});
test("an approved all-in price replaces only the same direct order's base, not its sales share",()=>{
  const order={sourceOrderId:1,containerNumber:"BOX",operationMode:"direct_delivery",sourceInvoices:[{invoiceStatus:"approved"}]};
  const base={expenseLines:[],expenses:[],totalExpense:0,hasAllocatedCosts:false};
  const share={...cost,id:"s",billCents:144000,cents:22000};
  for(const cents of [55000,104000,131300]){
    const confirmedBase={cents,destination:"收货地址",basis:"按柜确认的计价依据"};
    const saved={...cost,quote,confirmedBase};
    const calc=applyDomesticEntries(base,order,[share],saved);
    assert.equal(calc.hasAllocatedCosts,true);
    assert.deepEqual(calc.expenseLines.map(l=>l.amount),[cents/100,220]);
    assert.equal(calc.expenseLines[0].condition,confirmedBase.basis);
    assert.equal(calc.expenseLines[0].warehousePoint,confirmedBase.destination);
    assert.equal(includesDirectDray(saved,order),true);
    for(const other of [{...order,sourceOrderId:2},{...order,containerNumber:"OTHER"},{...order,operationMode:"unload"}]){
      assert.equal(includesDirectDray(saved,other),false);
      assert.ok(!applyDomesticEntries(base,other,[],saved).expenseLines.some(l=>l.matched));
    }
    assert.equal(applyDomesticEntries(base,order,[],saved).hasAllocatedCosts,false);
  }
});
test("reviewed unload fees are preserved; direct delivery is never charged on top of the quote",()=>{
  const fees=[{kind:"redelivery" as const,cents:42000},{kind:"unloading" as const,cents:20000}];
  const src={...source,mode:"unload"}, approved={...cost,cents:62000,reviewedFees:{mode:"unload" as const,lines:fees}};
  const sale={...tab,rows:[{...tab.rows[0],cents:null,reportedFees:fees}]};
  assert.equal(checkDirectCosts(sale,[src],[approved])[0].status,"existing");
  assert.equal(checkDirectCosts(sale,[src],[])[0].status,"review");
  assert.equal(checkDirectCosts(tab,[src],[approved])[0].status,"review");
  const order={sourceOrderId:1,containerNumber:"BOX",operationMode:"unload",sourceInvoices:[{invoiceStatus:"approved"} as SourceInvoiceSummary]};
  const base={expenseLines:[],expenses:[],totalExpense:0,hasAllocatedCosts:false};
  const first=applyDomesticEntries(base,order,[],approved);
  assert.deepEqual(first.expenseLines.filter(l=>l.matched).map(l=>[l.standardName,l.amount]),[["二次派送费",420],["卸货费",200]]);
  assert.equal(first.totalExpense,620);assert.equal(first.hasAllocatedCosts,false);
  const direct={...cost,cents:110000,reviewedFees:{mode:"direct_delivery" as const,lines:[{kind:"delivery" as const,cents:110000}]}};
  const result=applyDomesticEntries(base,{...order,operationMode:"direct_delivery"},[],direct);
  assert.equal(result.totalExpense,0);assert.equal(result.hasAllocatedCosts,false);
  const share={...cost,id:"s",billCents:110000,cents:10000};
  const priced=applyDomesticEntries(base,{...order,operationMode:"direct_delivery"},[share],{...direct,quote});
  assert.deepEqual(priced.expenseLines.map(l=>[l.standardName,l.amount]),[["直送基础成本（仓点标准）",1040],["国内利润分成",100]]);
  assert.equal(priced.hasAllocatedCosts,true);assert.equal(applyDomesticEntries(base,order,[],direct).hasAllocatedCosts,false);
  const extra=applyDomesticEntries(base,{...order,operationMode:"direct_delivery"},[share],{...direct,quote,cents:130000,
    reviewedFees:{mode:"direct_delivery",lines:[...direct.reviewedFees.lines,{kind:"unloading",cents:20000}]}});
  assert.equal(extra.totalExpense,1340);
});
