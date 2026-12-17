import assert from "node:assert/strict";
import test from "node:test";
import { applyProfitMetrics, defaultProfitMetricQuery as base, readProfitMetricQuery, writeProfitMetricQuery, type ProfitMetricQuery } from "../lib/profit-metrics";

const rows = [
  {id: 1, netProfit: 0, nonAmazonPct: null, completionPct:null, dispatchedPallets:null},
  {id: 2, netProfit: -12.35, nonAmazonPct: 33.3, completionPct:200, dispatchedPallets:15},
  {id: 3, netProfit: null, nonAmazonPct: 0, completionPct:null, dispatchedPallets:0},
  {id: 4, netProfit: -47, nonAmazonPct: 100, completionPct:100, dispatchedPallets:30},
  {id: 5, netProfit: -12.35, nonAmazonPct: 33.3, completionPct:125, dispatchedPallets:24}
];
const result = (query: ProfitMetricQuery) => applyProfitMetrics(rows, query, r => r).map(r => r.id);

test("completion filters combine with existing thresholds and sort before pagination",()=>{
  const run=(s:string)=>{
    const query=readProfitMetricQuery(new URLSearchParams(s));
    const params=new URLSearchParams();
    writeProfitMetricQuery(params,query);
    assert.deepEqual(readProfitMetricQuery(params),query);
    return result(query);
  };
  assert.deepEqual(run("metricSort=completionPct"),[4,5,2,1,3]);
  assert.deepEqual(run("metricSort=completionPct&metricDir=desc"),[2,5,4,1,3]);
  assert.deepEqual(run("completionPct=125&completionPctOp=lte&netProfit=0&nonAmazonPct=33.3&nonAmazonPctOp=eq"),[5]);
  assert.deepEqual(run("completionPct=unsent"),[3]);
  assert.deepEqual(run("completionPct=unknown"),[1]);
});

test("loss and percent thresholds combine and preserve ties in source order", () => {
  assert.deepEqual(result({...base, netProfit: {op:"lt",value:"0"}, nonAmazonPct:{op:"eq",value:"33.3"}}),[2,5]);
  assert.deepEqual(result({...base, sort:"netProfit", dir:"asc"}), [4,2,5,1,3]);
  assert.deepEqual(result({...base, sort:"netProfit", dir:"desc"}), [1,2,5,4,3]);
  assert.deepEqual(result({...base, sort:"nonAmazonPct", dir:"asc"}), [3,2,5,4,1]);
  assert.deepEqual(result({...base, nonAmazonPct: {op:"eq",value:"0"}}),[3]);
  assert.deepEqual(result({...base, nonAmazonPct: {op:"gt",value:"33.3"}}),[4]);
  assert.deepEqual(result({...base, netProfit:{op:"lte",value:"-12.35"}, nonAmazonPct:{op:"gte",value:"100"}}),[4]);
});
test("URL round trip preserves zero, negative thresholds and independent sort; reset removes all conditions", () => {
  const query:ProfitMetricQuery={...base,nonAmazonPct:{op:"gt",value:"0"},netProfit:{op:"lte",value:"-1.50"},sort:"netProfit",dir:"desc"};
  const params=new URLSearchParams({page:"2"});
  writeProfitMetricQuery(params,query);
  assert.deepEqual(readProfitMetricQuery(params),query);
  writeProfitMetricQuery(params,base);
  assert.equal(params.toString(),"page=2");
  assert.deepEqual(readProfitMetricQuery(params),base);
});
