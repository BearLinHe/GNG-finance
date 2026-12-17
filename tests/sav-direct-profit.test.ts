import test from "node:test";
import assert from "node:assert/strict";
import {directProfitRow,filterDirectProfit,type SavDirectSource} from "../lib/sav-direct-profit";
import {defaultProfitMetricQuery as defaults} from "../lib/profit-metrics";
import {emptyDestinationMetrics} from "../lib/container-destination-mix";
import {buildProfitWorkbook} from "../lib/profit-export-workbook";
import {exportFreight} from "../lib/container-profit-export";
import {estimateSavDirect,savDirectTotal,type SavDirectBase} from "../lib/sav-direct-price";

const sample:SavDirectSource={id:1,container:"EXAMPLE",customer:"Alpha",pickup:"2026-11-17",orderDay:null,
  eta:null,returnDeadline:null,bills:[{id:1,invoice:"A",type:"direct_delivery",currency:"USD",status:"draft",cents:196000,settlement:null}]};
const rates=[{point:"CLT2",deliveryCents:110000,start:"2026-10-26"}];
const mix=(nonAmazonPct:number|null)=>({...emptyDestinationMetrics,nonAmazonPct});
test("an effective SAV quote is not a posted cost or finalized net profit",()=>{
  const row=directProfitRow(sample,["CLT2"],rates,mix(0));
  assert.deepEqual(row.quote,{...rates[0],totalCents:182000});
  assert.equal(row.income,196000);assert.equal(row.balance,null);
  for(const bills of [[],[{...sample.bills[0],currency:"CNY"}],[{...sample.bills[0],currency:null}],[{...sample.bills[0],cents:null}]]){
    assert.equal(directProfitRow({...sample,bills},[],rates,mix(null)).income,null);
  }
  assert.equal(directProfitRow({...sample,bills:[{...sample.bills[0],cents:0}]},[],rates,mix(null)).income,0);
  assert.equal(filterDirectProfit([row],"clt2","alP",defaults).length,1);
  assert.equal(filterDirectProfit([row],"clt2","other",defaults).length,0);
});
test("direct export keeps quoted dollars separate from booked dollars",()=>{
  const row={...sample,business:"直送",nonAmazonPct:0,income:1960,expense:null,profit:null,freight:exportFreight([]),
    directQuote:{point:"CLT2",cents:182000,deliveryCents:110000,start:"2026-10-26",note:"国内分成未登记"}};
  const s=buildProfitWorkbook("SAV","",[row],"sav").worksheets[0];
  assert.equal(s.getCell("F4").value,null);assert.equal(s.getCell("G4").value,null);
  assert.equal(s.getCell("I4").value,1100);assert.equal(s.getCell("J4").value,1820);assert.equal(s.getCell("L4").value,"待核算");
});
test("posted costs keep the original delivery rate and never settle a missing domestic share",()=>{
  const base:SavDirectBase={orderId:1,container:"EXAMPLE",pickup:sample.pickup!,points:[""],postcodes:["GA 31302"],
    point:"GA 31302",start:"2026-10-26",deliveryCents:20000,totalCents:65000,basis:"按邮编",transferRow:null};
  const row=directProfitRow(sample,[null],rates,mix(0),[],base,["GA 31302"]);
  assert.equal(row.balance,null);
  assert.deepEqual(row.points,["GA 31302"]);
  assert.ok("totalCents" in row.quote);
  assert.equal(row.quote.totalCents,65000);
  assert.equal(row.quote.bookedBasis,base.basis);
  for(const changed of [{orderId:2},{container:"OTHER"},{pickup:"2026-11-18"},{postcodes:["GA 31407"]},
    {points:["CLT2"]},{totalCents:95000},{transferRow:7}]){
    assert.ok("reason" in directProfitRow(sample,[null],rates,mix(null),[],{...base,...changed},["GA 31302"]).quote);
  }
});
test("fixed per-container costs never become delivery rates, even at the same postcode",()=>{
  const base:SavDirectBase={orderId:1,container:"EXAMPLE",pickup:sample.pickup!,points:["","LOCAL"],postcodes:["GA 31302"],
    start:"2026-10-26",point:"GA 31302",deliveryCents:null,fixedCents:30000,totalCents:30000,basis:"每柜固定价",transferRow:null};
  const row=directProfitRow(sample,["LOCAL",null],rates,mix(0),[],base,base.postcodes);
  assert.ok("totalCents" in row.quote);
  assert.equal(row.quote.totalCents,30000);
  assert.equal(row.quote.deliveryCents,null);
  assert.equal(row.quote.bookedBasis,base.basis);
  assert.equal(row.balance,null);
  for(const changed of [{totalCents:78000},{deliveryCents:30000},{fixedCents:null},{fixedCents:0,totalCents:0},{transferRow:7}]){
    assert.ok("reason" in directProfitRow(sample,["LOCAL",null],rates,mix(0),[],{...base,...changed},base.postcodes).quote);
  }
  assert.ok("reason" in directProfitRow(sample,["OTHER",null],rates,mix(0),[],base,base.postcodes).quote);
  assert.ok("reason" in directProfitRow(sample,["LOCAL",null],rates,mix(0),[],base,["GA 31407"]).quote);
  const sheet=buildProfitWorkbook("SAV","",[{...sample,business:"直送",nonAmazonPct:0,income:1960,
    expense:row.quote.totalCents/100,profit:null,freight:exportFreight([]),directQuote:{point:base.point,
      cents:row.quote.totalCents,deliveryCents:row.quote.deliveryCents,start:base.start,note:base.basis}}],"sav").worksheets[0];
  assert.equal(sheet.getCell("F4").value,300);
  assert.equal(sheet.getCell("I4").value,null);
  assert.equal(sheet.getCell("J4").value,300);
});
test("a verified domestic share is charged once, and requires a booked base for net profit",()=>{
  const share={orderId:1,container:"EXAMPLE",pickup:sample.pickup!,invoiceId:1,invoice:"A",
    billCents:196000,cents:3500,sheet:"Sales",row:42};
  const base:SavDirectBase={...rates[0],orderId:1,container:"EXAMPLE",pickup:sample.pickup!,points:["CLT2"],
    postcodes:[],totalCents:182000,basis:"quote",transferRow:null};
  const row=directProfitRow(sample,["CLT2"],rates,mix(20),[],base,[],share);
  assert.equal(row.income,196000);
  assert.equal(row.domesticCents,3500);
  assert.equal(row.expense,185500);
  assert.equal(row.balance,10500);
  assert.match(row.domesticBasis,/Sales.*42/);
  const unpriced=directProfitRow(sample,["CLT2"],rates,mix(20),[],undefined,[],share);
  assert.equal(unpriced.domesticCents,3500);
  assert.equal(unpriced.expense,3500);
  assert.equal(unpriced.balance,null);
  assert.deepEqual(filterDirectProfit([unpriced,row],"","",{...defaults,netProfit:{op:"eq",value:"105"}}),[row]);
  for(const changed of [{invoice:"B"},{id:2},{cents:195000},{currency:"CNY"}]){
    const stale=directProfitRow({...sample,bills:[{...sample.bills[0],...changed}]},["CLT2"],rates,mix(20),[],base,[],share);
    assert.equal(stale.domesticReview,true);
    assert.equal(stale.domesticCents,null);
    assert.equal(stale.balance,null);
  }
  const extra=directProfitRow({...sample,bills:[...sample.bills,...sample.bills]},["CLT2"],rates,mix(20),[],base,[],share);
  assert.equal(extra.balance,null);
  const sheet=buildProfitWorkbook("SAV","",[{...sample,business:"直送",nonAmazonPct:20,income:1960,expense:1855,profit:105,
    freight:exportFreight([]),directQuote:{point:"CLT2",cents:182000,deliveryCents:110000,start:base.start,
      domesticCents:row.domesticCents,note:row.domesticBasis}}],"sav").worksheets[0];
  assert.equal(sheet.getCell("N4").value,35);
  assert.equal(sheet.getCell("L4").value,"已核算");
});
test("renumbered sales shares allow only the reviewed zero-dollar unload invoice",()=>{
  const share={orderId:1,container:"EXAMPLE",pickup:sample.pickup!,invoiceId:1,invoice:"A",sourceInvoice:"OLD",
    billCents:196000,cents:3500,sheet:"Sales",row:42,zeroInvoiceId:2};
  const extra={...sample.bills[0],type:"unload",id:2,invoice:"B",cents:0};
  const read=(bills:SavDirectSource["bills"])=>directProfitRow({...sample,bills},["CLT2"],rates,mix(20),[],undefined,[],share);
  const row=read([extra,...sample.bills]);
  assert.equal(row.domesticCents,3500);
  assert.equal(row.income,196000);
  assert.match(row.domesticBasis,/OLD.*源账单 A/);
  for(const changed of [{cents:1},{id:3},{currency:"CNY"},{type:"direct_delivery"}]){
    assert.equal(read([...sample.bills,{...extra,...changed}]).domesticReview,true);
  }
  assert.equal(read(sample.bills).domesticReview,true);
  assert.equal(read([extra,...sample.bills,{...extra,id:3}]).domesticReview,true);
});
test("an order-specific warehouse transfer is consumed once and must still match",()=>{
  const transfer={orderId:1,container:"EXAMPLE",pickup:sample.pickup!,point:"CLT2",deliveryCents:115000,sourceRow:7};
  const base:SavDirectBase={...transfer,points:["CLT2"],postcodes:[],start:transfer.pickup,transferRow:7,
    totalCents:savDirectTotal(transfer.deliveryCents),basis:"送仓表"};
  const quote=estimateSavDirect(sample.pickup,["CLT2"],rates,sample,[transfer],base);
  assert.ok("totalCents" in quote);
  assert.equal(quote.totalCents,188500);
  for(const transfers of [[],[transfer,transfer],[{...transfer,deliveryCents:100000}]]){
    assert.ok("reason" in estimateSavDirect(sample.pickup,["CLT2"],rates,sample,transfers,base));
  }
});
