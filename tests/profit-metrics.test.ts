import assert from "node:assert/strict";
import test from "node:test";
import { applyProfitMetrics, defaultProfitMetricQuery as base, readProfitMetricQuery, writeProfitMetricQuery, type ProfitMetricQuery } from "../lib/profit-metrics";

const rows = [
  {id: 1, netProfit: 0, nonAmazonPct: null},
  {id: 2, netProfit: -12.35, nonAmazonPct: 33.3},
  {id: 3, netProfit: null, nonAmazonPct: 0},
  {id: 4, netProfit: -47, nonAmazonPct: 100},
  {id: 5, netProfit: -12.35, nonAmazonPct: 33.3}
];
const result = (query: ProfitMetricQuery) => applyProfitMetrics(rows, query, r => r).map(r => r.id);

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
  const query:ProfitMetricQuery={nonAmazonPct:{op:"gt",value:"0"},netProfit:{op:"lte",value:"-1.50"},sort:"netProfit",dir:"desc"};
  const params=new URLSearchParams({page:"2"});
  writeProfitMetricQuery(params,query);
  assert.deepEqual(readProfitMetricQuery(params),query);
  writeProfitMetricQuery(params,base);
  assert.equal(params.toString(),"page=2");
  assert.deepEqual(readProfitMetricQuery(params),base);
});
