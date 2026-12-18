import test from 'node:test';
import assert from 'node:assert/strict';
import {weeklyDriverWork, type WorkLeg, type WorkFreight} from '../lib/payops-work';
import type {IncomeRule} from '../lib/oak-income';

const rule: IncomeRule = {id:1, workLabel:'提柜', name:'提柜标准', amount:250, billingBasis:'segment',
  active:true, fromLocation:null, toLocation:null, validFrom:null, validTo:null};
const leg: WorkLeg = {id:'1', driverId:'1', name:'Test', date:'2026-10-27', truck:'12', operation:'CNTRPU', label:'提货',
  reference:'ABCU1234567', from:'PORT', to:'94587', miles:15.25, deferred:false};
const delivery = {...leg, operation:'DEL', label:'DEL', to:'SMF3'};
const appointment = {...delivery, reference:'123456789'};
const freight: WorkFreight = {dateFrom:'2026-10-26',dateTo:'2026-11-25',row:34,point:'SMF3',reference:appointment.reference,cents:40135};

test('weekly work uses actual dates and driver IDs, not payroll amounts or names',()=>{
  const pay = {...leg, payAmount:155, deferred:true};
  const rows = weeklyDriverWork([pay,{...leg,id:'2',operation:'CNTRDEL',truck:'13',date:'2026-10-28'},
    {...leg,id:'3',driverId:'9',operation:'PU'}],'OAK',[rule,{...rule,id:2,workLabel:'还柜',amount:150.35}],[]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].days,2);
  assert.equal(rows[0].miles,30.5);
  assert.deepEqual(rows[0].trucks,['12','13']);
  assert.equal(rows[0].lines[0].deferred,true);
  assert.equal(rows[0].lines[0].date,leg.date);
  assert.equal(rows[0].lines[0].amount,250);
  assert.equal('payAmount' in rows[0].lines[0],false);
  assert.deepEqual(rows[0].income,{amount:400.35,pricedCount:2,pendingCount:0,includedCount:0});
  assert.equal(rows[1].income.pendingCount,1);
  assert.equal(rows[1].lines[0].activity,'提货');
  assert.equal(rows[1].lines[0].amount,null);
});

test('regular delivery is not automatically the direct rate; expired and ambiguous rates stay pending',()=>{
  const rate = {...rule, workLabel:'SMF3 直送', billingBasis:'trip' as const};
  const [row]=weeklyDriverWork([delivery,{...appointment,id:'2'}],'OAK',[rate],[]);
  assert.equal(row.income.amount,250);
  assert.equal(row.lines[1].amount,null);
  assert.equal(weeklyDriverWork([delivery],'OAK',[{...rate,validTo:'2026-10-26'}],[])[0].income.pendingCount,1);
  assert.equal(weeklyDriverWork([delivery],'OAK',[rate,{...rate,id:2}],[])[0].lines[0].status,'conflict');
  assert.equal(weeklyDriverWork([delivery,{...delivery,id:'2'}],'OAK',[rate],[])[0].income.pendingCount,2);
});

test('only OAK applies its verified round-trip rule; return is not billed twice',()=>{
  const outbound = {...leg,name:'David Gao',reference:'R002',from:'94587',to:'94544',operation:'DEL'};
  const inbound = {...outbound,id:'2',from:'94544',to:'94587',operation:'BOBTAIL'};
  assert.deepEqual(weeklyDriverWork([outbound,inbound],'OAK',[],[])[0].income,
    {amount:900,pricedCount:1,includedCount:1,pendingCount:0});
  assert.equal(weeklyDriverWork([outbound,inbound],'SAV',[],[])[0].income.pendingCount,2);
});

test('card delivery reference requires one matching appointment, week and destination and is never added to standard income',()=>{
  const work = (legs:WorkLeg[], actuals:WorkFreight[], rules:IncomeRule[]=[])=>weeklyDriverWork(legs,'SAV',rules,[],actuals)[0];
  const [line] = work([appointment],[freight]).lines;
  assert.equal(line.freight?.cents,40135);
  assert.equal(line.amount,null);
  assert.equal(work([appointment],[freight]).income.pendingCount,1);
  for(const charges of [[freight,{...freight,row:35}],[{...freight,point:'SMF5'}],[{...freight,dateTo:'2026-10-26'}]]) {
    assert.equal(work([appointment],charges).lines[0].freight,undefined);
  }
  assert.equal(work([appointment,{...appointment,id:'2',driverId:'2'}],[freight]).lines[0].freight,undefined);
  assert.equal(work([{...appointment,repeatedDelivery:true}],[freight]).lines[0].freight,undefined);
  const rated=work([appointment],[freight],[{...rule,workLabel:'送仓',toLocation:'SMF3'}]);
  assert.equal(rated.lines[0].freight,undefined);
  assert.equal(rated.income.amount,250);
});
