import test from "node:test";
import assert from "node:assert/strict";
import {directProfitRow,filterDirectProfit,type SavDirectSource} from "../lib/sav-direct-profit";
import {defaultProfitMetricQuery as defaults} from "../lib/profit-metrics";
import {buildProfitWorkbook} from "../lib/profit-export-workbook";
import {exportFreight} from "../lib/container-profit-export";

const sample:SavDirectSource={id:1,container:"EXAMPLE",customer:"Alpha",pickup:"2026-11-17",orderDay:null,
  eta:null,returnDeadline:null,bills:[{id:1,invoice:"A",type:"direct_delivery",currency:"USD",status:"draft",cents:196000,settlement:null}]};
const rates=[{point:"CLT2",deliveryCents:110000,start:"2026-10-26"}];
test("an effective SAV quote is not a posted cost or finalized net profit",()=>{
  const row=directProfitRow(sample,["CLT2"],rates,0);
  assert.deepEqual(row.quote,{...rates[0],totalCents:182000});
  assert.equal(row.income,196000);assert.equal(row.balance,null);
  for(const bills of [[],[{...sample.bills[0],currency:"CNY"}],[{...sample.bills[0],currency:null}],[{...sample.bills[0],cents:null}]]){
    assert.equal(directProfitRow({...sample,bills},[],rates,null).income,null);
  }
  assert.equal(directProfitRow({...sample,bills:[{...sample.bills[0],cents:0}]},[],rates,null).income,0);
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
