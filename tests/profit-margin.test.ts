import assert from "node:assert/strict";
import test from "node:test";
import {analyzeProfitMargins, marginAxis, type MarginRow} from "../lib/profit-margin";

const row=(nonAmazonPct:number|null,income:number|null,balance:number|null):MarginRow=>({nonAmazonPct,income,balance});

test("summary and curve use the ratio of totals, not the average of container margins",()=>{
  const sample=analyzeProfitMargins([row(32,3489545,1342040)]);
  assert.equal(sample.margin?.toFixed(2),"38.46");
  const data=analyzeProfitMargins([row(32,10000,8000),row(38,90000,-18000)]);
  assert.equal(data.margin,-10);assert.equal(data.groups[3].margin,-10);
  assert.equal(data.groups[3].count,2);assert.equal(data.groups[3].income,100000);assert.equal(data.groups[3].profit,-10000);
});
test("zero and 100 percent are included, boundaries do not overlap, empty intervals stay empty",()=>{
  const data=analyzeProfitMargins([0,9.99,10,89.99,90,100].map(p=>row(p,100,0)));
  assert.deepEqual(data.groups.map(g=>g.count),[2,1,0,0,0,0,0,0,1,2]);
  assert.equal(data.groups[0].margin,0);assert.equal(data.groups[2].margin,null);
  assert.deepEqual([data.plotted,data.count],[6,6]);
});
test("pending profit, nonpositive revenue and unknown share are reported separately",()=>{
  const data=analyzeProfitMargins([row(0,100,25),row(40,100,null),row(20,null,null),
    row(60,0,-35),row(80,-10,-5),row(null,200,100),row(110,200,100)]);
  assert.equal(data.margin,null);assert.equal(data.plotted,1);
  assert.deepEqual(data.excluded,{pending:2,nonPositiveIncome:2,unknownShare:2});
  assert.equal(data.groups[0].margin,25);
  assert.equal(analyzeProfitMargins([row(null,100,40)]).margin,40);
  assert.equal(analyzeProfitMargins([row(0,0,-1)]).margin,null);
  assert.equal(analyzeProfitMargins([]).margin,null);
});
test("vertical scale includes zero and the whole observed range including losses",()=>{
  for(const values of [[],[0],[40],[-200],[-190,35],[0.003,0.01]]){
    const ticks=marginAxis(values);
    assert.ok(ticks.length>=2&&ticks.length<=7);assert.ok(ticks.includes(0));
    assert.ok(values.every(n=>ticks[0]<=n && ticks[ticks.length-1]>=n));
    assert.ok(ticks.every((v,i)=>!i||ticks[i-1]<v));
  }
});
