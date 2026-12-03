import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customerProfitRanking, readProfitRange, summarizeCustomerProfits } from '../lib/finance-customer-profit';

const row = (sourceOrderId:number,customerName:string|null,netProfit:number|null) => ({sourceOrderId,customerName,netProfit});
test('customer ranking sums confirmed cents, keeps ties and losses, and never ranks an unknown or pending-only customer',()=>{
  const result=summarizeCustomerProfits([
    row(1,'甲 ',12.11),row(2,'甲',3.52),row(3,'乙',15.63),row(4,'丙',-0.42),
    row(5,'甲',null),row(6,'丁',null),row(7,null,999),row(8,'戊',0),
  ]);
  assert.deepEqual(new Set(result.highest.map(c=>c.customer)),new Set(['甲','乙']));
  assert.equal(result.highest[0].confirmedNetUSD,15.63);
  assert.deepEqual(result.lowest,[{customer:'丙',confirmed:1,pending:0,confirmedNetUSD:-0.42}]);
  assert.equal(result.unnamedContainers,1);
  assert.equal(result.rankedCustomers,4);
  assert.equal(result.confirmedContainers,6);
  assert.equal(result.pendingContainers,2);
  for(const rows of [[],[row(1,'甲',null)]]) {
    const {highest,lowest}=summarizeCustomerProfits(rows);
    assert.deepEqual([highest,lowest],[[],[]]);
  }
});
test('last page can overturn the first 300; incomplete, duplicate and oversized ranges are rejected',async()=>{
  const data=Array.from({length:301},(_,i)=>({...row(i+1,i===300?'乙':'甲',i===300?401:1),totalCount:301}));
  const read=(page:number,size:number)=>Promise.resolve(data.slice((page-1)*size,page*size));
  const price=async(batch:typeof data)=>batch;
  assert.equal(summarizeCustomerProfits(await readProfitRange(read,price)).highest[0].customer,'乙');
  await assert.rejects(readProfitRange(async(p,s)=>p===1?read(p,s):[],price),/变化/);
  await assert.rejects(readProfitRange(async(p,s)=>p===1?read(p,s):[data[0]],price),/重复/);
  await assert.rejects(readProfitRange(async()=>[{...data[0],totalCount:1501}],price),/缩小/);
  await assert.rejects(readProfitRange(read,async()=>[]),/部分柜/);
});
test('invalid scope is rejected before reading finance records',async()=>{
  const scope={dateFrom:'2026-09-26',dateTo:'2026-10-25',operationMode:'unload',dateField:'pickupDate'};
  for(const invalid of [{dateTo:'2027-09-26'},{dateField:'wrong'},{operationMode:'other'},{search:999}])
    await assert.rejects(customerProfitRanking({...scope,...invalid}));
});
