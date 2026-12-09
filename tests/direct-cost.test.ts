import {test} from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {openSalesWorkbook} from "../lib/domestic-sales-workbook";
import {checkDirectCosts,directCostSheet} from "../lib/direct-cost";
import {applyDomesticEntries} from "../lib/profit-calculation";
import type {SalesTab} from "../lib/domestic-profit";
import type {SourceInvoiceSummary} from "../lib/source-db";

const file="2026海柜销售.xlsx",sheet="10.26-11.25OAK直送";
const tab:SalesTab={file,sheet,rows:[{department:"OAK",row:3,container:"BOX",destination:"SCK8",invoice:"INV",cents:98000,billCents:144000}]};
const source={orderId:1,container:"BOX",mode:"direct_delivery",bills:[]};
const cost={...source,file,sheet,row:3,invoice:"INV",destination:"SCK8",cents:98000};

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
test("direct P&L uses the registered base once plus other registered costs, preserving unpriced and void-only cases",()=>{
  const order={sourceOrderId:1,operationMode:"direct_delivery",containerNumber:"BOX",sourceInvoices:[{invoiceStatus:"approved"} as SourceInvoiceSummary]};
  const base={expenseLines:[],expenses:[],totalExpense:0,hasAllocatedCosts:false};
  const share={...cost,id:"d1",billCents:144000,cents:22000};
  const priced=applyDomesticEntries(base,order,[share],cost);
  assert.equal(priced.totalExpense,1200);assert.equal(priced.hasAllocatedCosts,true);assert.equal(priced.expenseLines.length,2);
  assert.equal(applyDomesticEntries(base,order,[],cost).totalExpense,980);
  assert.equal(applyDomesticEntries(base,order,[share]).hasAllocatedCosts,false);
  assert.equal(applyDomesticEntries(base,{...order,containerNumber:"OTHER"},[],cost).hasAllocatedCosts,false);
  assert.equal(applyDomesticEntries(base,{...order,sourceInvoices:[]},[],cost).hasAllocatedCosts,false);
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
test("confirmed fee lines replace, not supplement, a direct base; empty prices elsewhere stay pending",()=>{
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
  assert.deepEqual(result.expenseLines.map(l=>[l.standardName,l.amount]),[["派送费",1100]]);
  assert.equal(result.hasAllocatedCosts,true);assert.equal(applyDomesticEntries(base,order,[],direct).hasAllocatedCosts,false);
});
