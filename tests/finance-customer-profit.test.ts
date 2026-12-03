import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customerProfitRanking, latestCustomerProfitPeriod, readProfitRange, summarizeCustomerProfits } from '../lib/finance-customer-profit';
import {matchesFreightKey} from '../lib/finance-container-trace';

test('a freight reference alone is not evidence for another destination or another account',()=>{
  const pickup={ref:'REF123',account:'107.2.2.1',point:'SCK8'};
  assert.ok(matchesFreightKey({...pickup,point:' sck8 '},[pickup]));
  for(const mismatch of [{point:'TCY2'},{account:'107.2.1.2'},{ref:'REF124'}])
    assert.equal(matchesFreightKey({...pickup,...mismatch},[pickup]),false);
});

const row = (sourceOrderId:number,customerName:string|null,netProfit:number|null) => ({sourceOrderId,customerName,netProfit});
test('customer ranking sums confirmed cents, keeps ties and losses, and never ranks an unknown or pending-only customer',()=>{
  const result=summarizeCustomerProfits([
    row(1,'甲 ',12.11),row(2,'甲',3.52),row(3,'乙',15.63),row(4,'丙',-0.42),
    row(5,'甲',null),row(6,'丁',null),row(7,null,999),row(8,'戊',0),
  ]);
  assert.deepEqual(new Set(result.highest.map(c=>c.customer)),new Set(['甲','乙']));
  assert.equal(result.highest[0].confirmedNetUSD,15.63);
  assert.deepEqual(result.lowest,[{customer:'丙',rank:4,confirmed:1,pending:0,confirmedNetUSD:-0.42}]);
  assert.deepEqual(result.leaderboard.map(r=>[r.rank,r.confirmedNetUSD]),[[1,15.63],[1,15.63],[3,0],[4,-0.42]]);
  assert.deepEqual(result.pendingOnly,[{customer:'丁',pending:1}]);
  assert.equal(result.unnamedContainers,1);
  assert.equal(result.rankedCustomers,4);
  assert.equal(result.confirmedContainers,6);
  assert.equal(result.pendingContainers,2);
  for(const rows of [[],[row(1,'甲',null)]]) {
    const {highest,lowest}=summarizeCustomerProfits(rows);
    assert.deepEqual([highest,lowest],[[],[]]);
  }
});
test('current means the latest distinct registered warehouse period, not calendar month or transport periods',()=>{
  const oct={category:'warehouse',standard_kind:'monthly',account_code:'107.2.5',period_start:'2026-09-26',period_end:'2026-10-25'} as const;
  const future={...oct,period_start:'2026-11-26',period_end:'2026-12-25'};
  assert.deepEqual(latestCustomerProfitPeriod([{...future,category:'transport'},oct,{...oct,period_start:'2026-08-26',period_end:'2026-09-25'},oct,
    {...future,account_code:null},{...future,standard_kind:'fixed'}]),{dateFrom:oct.period_start,dateTo:oct.period_end});
  assert.throws(()=>latestCustomerProfitPeriod([]),/没有已登记/);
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
  for(const invalid of [{dateTo:'2027-09-26'},{dateTo:null},{dateFrom:null},{dateField:'wrong'},{operationMode:'other'},{search:999}])
    await assert.rejects(customerProfitRanking({...scope,...invalid}));
});
