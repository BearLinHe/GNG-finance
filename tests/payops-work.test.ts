import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool, type PoolClient} from 'pg';
import {changeWorkIncome,readWorkPostings} from '../lib/payops-work-db';
import {workPendingCount,workPostingStatus} from '../lib/payops';
import {runSavTransport} from '../lib/transport-db';
import {weeklyDriverWork, withPostedWork, workSourceKey, type WorkLeg, type WorkFreight} from '../lib/payops-work';
import {mergePostedTasks} from '../lib/active-driver-ledger';
import {payopsDriverDirectory,postedWeekUses} from '../lib/oak-driver-accounting';
import {oakVehicleSeeds} from '../lib/oak-vehicles';
import {buildDriverIncomeRows, summarizeVehicleIncome} from '../lib/oak-vehicle-income';
import {validateIncomeRule,type IncomeRule} from '../lib/oak-income';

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

test('a delivery cannot duplicate a documented direct trip; expired and ambiguous rates stay pending',()=>{
  const rate = {...rule, workLabel:'SMF3 直送', billingBasis:'trip' as const};
  const [row]=weeklyDriverWork([delivery,{...appointment,id:'2'}],'OAK',[rate],[]);
  assert.equal(row.income.amount,250);
  assert.equal(row.lines[1].amount,null);
  assert.equal(weeklyDriverWork([delivery],'OAK',[{...rate,validTo:'2026-10-26'}],[])[0].income.pendingCount,1);
  assert.equal(weeklyDriverWork([delivery],'OAK',[rate,{...rate,id:2}],[])[0].lines[0].status,'conflict');
  assert.equal(weeklyDriverWork([delivery,{...delivery,id:'2'}],'OAK',[rate],[])[0].income.pendingCount,2);
});

const mce = {...appointment, name:'刘志豪', truck:'0608', date:'2026-11-07', from:'HW', to:'MCE1', reference:'132002019985'};
const empty = {...mce, id:'2', operation:'EMPTY', from:'MCE1', to:'HW', reference:''};
const mceRate = {...rule, name:'亚马逊 MCE1', workLabel:'MCE1 直送', amount:506, billingBasis:'trip' as const};
const emptyRate = {...rule, id:2, name:'带空柜', workLabel:'带空柜', amount:0};

test('weekly truck fallback requires exclusive posted and current evidence without a saved timeline',()=>{
  const range = {dateFrom:'2026-11-07',dateTo:'2026-11-13'};
  const week = [mce,empty];
  const [snapshot] = weeklyDriverWork(week,'OAK',[mceRate,emptyRate],oakVehicleSeeds);
  const postings = [{weekStart:range.dateFrom,confirmedAt:'2026-11-14',snapshot}];
  const ids = new Map([['luke',mce.driverId]]);
  const vehicleId = oakVehicleSeeds.find(v=>v.vehicleNumber==='0608')!.id;
  const use = {...range,vehicleId};
  const match = (legs:WorkLeg[]) => postedWeekUses(range,oakVehicleSeeds,[],ids,postings,legs);
  assert.deepEqual(match(week).get('luke'),use);
  const blankReturn = [...week,{...mce,truck:null}];
  assert.deepEqual(match(blankReturn).get('luke'),use);
  assert.equal(postedWeekUses(range,oakVehicleSeeds,[],ids,postings,blankReturn,'SAV').size,0);
  assert.equal(match([...week,{...mce,truck:null,date:'2026-11-08'}]).size,0);
  assert.equal(match([...week,{...mce,truck:'905'}]).size,0);
  assert.equal(match([...week,{...mce,driverId:'other',truck:'608'}]).size,0);
  assert.equal(postedWeekUses(range,oakVehicleSeeds,[],ids,[],week).size,0);
  assert.equal(postedWeekUses({...range,dateTo:'2026-11-12'},oakVehicleSeeds,[],ids,postings,week).size,0);
  const saved = {driverKey:'luke',version:1,uses:[{...use,dateFrom:null,dateTo:'2026-11-06'}]};
  assert.equal(postedWeekUses(range,oakVehicleSeeds,[saved],ids,postings,week).size,0);
  assert.equal(postedWeekUses(range,oakVehicleSeeds,[{...saved,driverKey:'other',uses:[use]}],ids,postings,week).size,0);
});

const sckRate={...mceRate,id:6,name:'亚马逊 SCK8',workLabel:'SCK8直送',amount:440};
const sckOut={...mce,date:'2026-11-12',name:'Don',truck:'168',reference:'167614027988',from:'SHIPPER',to:'SCK8'};
const sckBack={...sckOut,id:'2',operation:'EMPTY',reference:'',from:'SCK8',to:'HW'};
const sckNext={...sckOut,id:'4',reference:'167619027988'};

test('OAK 168: two SCK8 appointments separated by an empty return each earn one trip, independent of container jobs',()=>{
  const separate={...sckOut,id:'3',operation:'CNTRDEL',reference:'HMMU5476113',from:'HW',to:'94607'};
  const work=[sckOut,sckBack,separate,sckNext,{...sckBack,id:'5'},{...separate,id:'6',to:'ETS',reference:'EGSU6112302'}];
  const [driver]=weeklyDriverWork(work,'OAK',[sckRate,emptyRate,{...rule,workLabel:'还柜'}],[]);
  assert.deepEqual(driver.lines.map(l=>l.amount),[440,0,250,440,0,250]);
  assert.deepEqual(driver.lines.map(l=>l.activity),['送仓','带空柜','还柜','送仓','带空柜','还柜']);
  assert.equal(driver.income.amount,1380);
  assert.equal(driver.income.pendingCount,0);
  assert.equal(weeklyDriverWork(work,'SAV',[sckRate,emptyRate],[])[0].lines[0].amount,null);
});

test('OAK SCK8 accepts a same-truck empty return to SHIPPER, not ambiguous or separately paid work',()=>{
  const back={...sckBack,operation:'BOBTAIL',to:'SHIPPER'};
  const trip=[{...sckOut,from:'HW'},back,sckNext];
  const [driver]=weeklyDriverWork(trip,'OAK',[{...sckRate,amount:450}],[]);
  assert.deepEqual(driver.lines.map(l=>l.amount),[450,0,450]);
  assert.equal(driver.lines[1].activity,'空车');
  for(const work of [[sckOut,sckNext],[sckOut,back,{...sckNext,reference:sckOut.reference}],
    [sckOut,back,{...sckNext,reference:''}],[sckOut,{...back,truck:'777'},sckNext],
    [sckOut,{...back,operation:'CNTRDEL'},sckNext],[sckOut,{...back,to:'ETS'},sckNext]]){
    assert.equal(weeklyDriverWork(work,'OAK',[sckRate],[])[0].lines[0].amount,null);
  }
  const manual={id:back.id,sourceKey:workSourceKey(back),amount:80,version:1,note:'单独收费'};
  assert.deepEqual(weeklyDriverWork(trip,'OAK',[sckRate],[],[],[manual])[0].lines.map(l=>l.amount),[null,80,null]);
});

const mccRate = {...sckRate,id:22,name:'亚马逊 MCC1',workLabel:'MCC1直送',amount:612};
const mccOut = {...sckOut,truck:'3183',to:'MCC1',reference:'93621056997'};
const mccReturn = {...sckBack,truck:'3183',from:'MCC1',to:'95776'};
const pickup = {...mccReturn,id:'3',operation:'PU',reference:'2193239',from:'95776',to:'HW'};
const mccNext = {...mccOut,id:'5',reference:'93623056997'};

test('OAK 3183: the empty move to a separate pickup splits MCC1 appointments without absorbing the manual pickup',()=>{
  const work=[mccOut,mccReturn,pickup,
    {...mccReturn,id:'4',operation:'BOBTAIL',from:'SHIPPER',to:'94545'},
    mccNext,{...mccReturn,id:'6',to:'SHIPPER'}];
  const rates=[mccRate,emptyRate,{...emptyRate,id:38,workLabel:'空车'}];
  const manual={id:pickup.id,sourceKey:workSourceKey(pickup),amount:300,note:'核定',version:1};
  const [row]=weeklyDriverWork(work,'OAK',rates,[],[],[manual]);
  assert.deepEqual(row.lines.map(l=>l.amount),[612,0,300,0,612,0]);
  assert.equal(row.lines[2].manualNote,'核定');
  assert.equal(row.income.amount,1524);
  assert.equal(workPostingStatus(row),'priced');
  assert.equal(workPostingStatus(weeklyDriverWork(work,'OAK',rates,[])[0]),'pending');
});

test('MCC1 requires distinct references and evidence connecting an off-site empty leg to the next pickup',()=>{
  for(const change of [{from:'95777'},{truck:'777'},{reference:''},{reference:mccOut.reference},
    {operation:'DEL'},{date:'2026-11-13'},{driverId:'92'}]){
    const [row]=weeklyDriverWork([mccOut,mccReturn,{...pickup,...change},mccNext],'OAK',[mccRate,emptyRate],[]);
    assert.equal(row.lines[0].amount,null);
  }
  const back={...mccReturn,to:'HW'};
  const [driver]=weeklyDriverWork([mccOut,back,mccNext],'OAK',[{...mccRate,amount:625}],[]);
  assert.deepEqual(driver.lines.map(l=>l.amount),[625,0,625]);
  assert.match(driver.lines[1].basis,/MCC1/);
  assert.equal(weeklyDriverWork([mccOut,back,{...mccNext,reference:mccOut.reference}],'OAK',[mccRate],[])[0].lines[0].amount,null);
});

test('STK is zero per destination leg, not per appointment, origin or partial ZIP match',()=>{
  const standard={...rule,id:40,name:'送达 STK',workLabel:'不限作业',toLocation:'STK',amount:0};
  const inbound={...mce,to:'STK',reference:'131767019985'};
  const [row]=weeklyDriverWork([inbound,{...inbound,id:'2',from:'STK',to:'MCE1'},
    {...inbound,id:'3',operation:'PU',to:' stk '},{...inbound,id:'4',to:'STK1'}],'OAK',[standard,mceRate],[]);
  assert.deepEqual(row.lines.map(l=>l.amount),[0,506,0,null]);
  assert.equal(workPostingStatus(row),'pending');
  const [zero]=weeklyDriverWork([inbound],'OAK',[standard],[]);
  assert.equal(workPostingStatus(zero),'priced');
  assert.equal(zero.income.amount,0);
  for(const change of [{billingBasis:'trip'},{toLocation:null}]) {
    assert.throws(()=>validateIncomeRule({...standard,...change}),/指定终点/);
  }
});

test('an empty summary or any unpriced segment can never enable confirmation',()=>{
  const [driver]=weeklyDriverWork([mce,empty],'OAK',[mceRate,emptyRate],[]);
  assert.equal(workPostingStatus(driver),'priced');
  assert.equal(workPostingStatus({...driver,income:{amount:0,pendingCount:0,pricedCount:0,includedCount:0}}),'pending');
  for(const change of [{amount:null},{status:'pending' as const},{status:'conflict' as const}]){
    const incomplete={...driver,lines:[{...driver.lines[0],...change},driver.lines[1]]};
    assert.equal(workPendingCount(incomplete),1);
    assert.equal(workPostingStatus(incomplete),'pending');
  }
});

test('PayOps delivery matches the destination, not the origin, pickup or empty return',()=>{
  for (const site of ['OAK','SAV'] as const) {
    const [row]=weeklyDriverWork([mce, empty, {...mce,id:'3',operation:'PU'}, {...mce,id:'4',from:'MCE1',to:'HW'},
      {...empty,id:'5',operation:'BOBTAIL'},{...empty,id:'6',operation:'CNTRDEL'}],site,[mceRate,emptyRate],[]);
    assert.deepEqual(row.lines.map(l=>l.amount),[506,0,null,null,null,null]);
    assert.equal(row.lines[0].activity,'送仓');
    assert.match(row.lines[0].basis,/亚马逊 MCE1/);
    assert.deepEqual(row.income,{amount:506,pricedCount:2,pendingCount:4,includedCount:0});
  }
  const price=(rules:IncomeRule[])=>weeklyDriverWork([mce],'OAK',rules,[])[0].lines[0];
  assert.equal(price([mceRate,{...rule,id:3,workLabel:'送仓',toLocation:'mce1'}]).amount,250);
  assert.equal(price([{...mceRate,validTo:'2026-11-06'}, {...mceRate,active:false}, {...mceRate,fromLocation:'SHIPPER'}]).amount,null);
  assert.equal(price([mceRate,{...mceRate,id:3}]).status,'conflict');
  assert.equal(weeklyDriverWork([mce,{...mce,id:'3'}],'OAK',[mceRate],[])[0].income.pendingCount,2);
});

test('manual zero wins until restored or the PayOps source changes; confirmed snapshots never reprice',()=>{
  const change={id:mce.id,sourceKey:workSourceKey(mce),amount:0,note:'例外',version:1};
  const [manual]=weeklyDriverWork([mce],'SAV',[mceRate],[],[],[change]);
  assert.equal(manual.lines[0].manualNote,'例外');
  assert.equal(manual.income.amount,0);
  assert.equal(manual.income.pricedCount,1);
  const [restored]=weeklyDriverWork([mce],'SAV',[mceRate],[],[],[{...change,amount:null,version:2}]);
  assert.equal(restored.income.amount,506);
  assert.notEqual(manual.pricingKey,restored.pricingKey);
  const [changed]=weeklyDriverWork([{...mce,from:'SHIPPER'}],'SAV',[mceRate],[],[],[change]);
  assert.equal(changed.income.amount,506);
  assert.match(changed.lines[0].basis,/原手动价失效/);
  const postings=[{weekStart:mce.date,snapshot:manual,confirmedAt:'2026-11-14'}];
  assert.equal(withPostedWork([restored],postings)[0].income.amount,0);
  assert.equal(withPostedWork([changed],postings)[0].sourceChanged,true);
});

test('posted income is identified by department driver id, clipped by trip date, and not added to a duplicate workbook',()=>{
  const [snapshot]=weeklyDriverWork([{...mce,name:'0908'},{...empty,name:'0908',date:'2026-11-08'}],'OAK',[mceRate,emptyRate],[]);
  const directory=payopsDriverDirectory([],[{driverId:snapshot.id,name:snapshot.name}],'OAK');
  const postings=[{weekStart:mce.date,snapshot,confirmedAt:'2026-11-14'}];
  const range={dateFrom:mce.date,dateTo:mce.date};
  const posted=mergePostedTasks([],postings,range,directory.keyFor);
  assert.equal(posted.length,1);
  const tasks=mergePostedTasks([{...posted[0],postedWork:undefined}],postings,range,directory.keyFor);
  const rows=buildDriverIncomeRows([],tasks,[],range,[],'asc',directory,[]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].driverKey,'payops:1');
  assert.equal(rows[0].status,'posted');
  assert.equal(rows[0].vehicleNumber,mce.truck);
  assert.equal(summarizeVehicleIncome(rows).amount,506);
});

test('posting rechecks the department, price, completeness, workbook and previous posting before writing only to Finance',async t=>{
  const before=process.env;
  process.env={NODE_ENV:'test',PAYOPS_DATABASE_URL:'postgresql://localhost/test',SYSTEM_DATABASE_URL:'postgresql://localhost/test'};
  const [driver]=weeklyDriverWork([mce,empty],'OAK',[mceRate,emptyRate],[]);
  const body={week:mce.date,driverId:mce.driverId,pricingKey:driver.pricingKey,amount:99999};
  let posted=false, overlap=false, pending=false;
  const snapshots:unknown[]=[];
  const writes:string[]=[];
  t.mock.method(Pool.prototype,'connect',async()=>{
    let payops=false;
    return {release:()=>{},query:async(sql:string,args:unknown[])=>{
      if(sql==='show transaction_read_only'){
        payops=true;
        return {rows:[{transaction_read_only:'on'}]};
      }
      if(payops){
        assert.doesNotMatch(sql,/\b(insert|update|delete|commit)\b/i);
        if(sql.includes('ops.departments'))return {rowCount:1,rows:[{id:'11'}]};
        if(sql.includes('truck_snapshot')){
          assert.deepEqual(args,['11','2026-11-07','2026-11-13']);
          return {rows:[mce,empty,{...mce,id:'3',driverId:'29',name:'0608'}]};
        }
      }
      if(sql.startsWith('select 1 from oak_payops_work_postings'))return {rowCount:posted?1:0};
      if(sql.includes('from oak_income_rules order by'))return {rows:pending?[emptyRate]:[mceRate,emptyRate]};
      if(sql.includes('select distinct t.driver_name'))return {rows:overlap?[{name:mce.name}]:[]};
      if(sql.startsWith('insert into oak_payops_work_postings')){
        posted=true;
        snapshots.push(JSON.parse(String(args[3])));
      }
      if(sql.startsWith('insert into oak_workflow_audit'))writes.push(String(args[1]));
      return {rows:[],rowCount:0};
    }};
  });
  try{
    await assert.rejects(changeWorkIncome({...body,driverId:'9'},true),/没有工单/);
    for(const confirm of [true,false]){
      await assert.rejects(changeWorkIncome({...body,driverId:'29',id:'3'},confirm),/无需单独/);
    }
    await assert.rejects(changeWorkIncome({...body,pricingKey:'0'.repeat(64)},true),/已变更/);
    pending=true;
    const [incomplete]=weeklyDriverWork([mce,empty],'OAK',[emptyRate],[]);
    await assert.rejects(changeWorkIncome({...body,pricingKey:incomplete.pricingKey},true),/全部路段/);
    pending=false;
    overlap=true;
    await assert.rejects(changeWorkIncome(body,true),/Excel/);
    overlap=false;
    await changeWorkIncome(body,true);
    await assert.rejects(changeWorkIncome(body,true),/已入账/);
    await assert.rejects(changeWorkIncome({...body,id:mce.id,amount:0},false),/已入账/);
    assert.deepEqual(snapshots,[driver]);
    assert.deepEqual(writes,['confirm']);
  }finally{process.env=before;}
});

test('only OAK applies its verified round-trip rule; return is not billed twice',()=>{
  const outbound = {...leg,name:'David Gao',reference:'R002',from:'94587',to:'94544',operation:'DEL'};
  const inbound = {...outbound,id:'2',from:'94544',to:'94587',operation:'BOBTAIL'};
  assert.deepEqual(weeklyDriverWork([outbound,inbound],'OAK',[],[])[0].income,
    {amount:960,pricedCount:1,includedCount:1,pendingCount:0});
  assert.equal(weeklyDriverWork([outbound,inbound],'SAV',[],[])[0].income.pendingCount,2);
});

const dahuaRate = {...rule, id:36, name:'大华 R002', workLabel:'R002', billingBasis:'trip' as const, amount:960};
const departure = {...mce, name:'David高', truck:'3033', from:'94587', to:'95014', reference:'R002'};
const stop = {...departure,id:'2',from:'95014',miles:0};
const home = {...empty,id:'3',name:'David高',truck:'3033',from:'95014',to:'94587'};

const r001Rate = {...dahuaRate, id:26, name:'大华 r001', workLabel:'R001', amount:1620};
const r001 = [
  {...departure,reference:'r001',to:'94804',miles:31},
  {...stop,reference:'R001',from:'94804',to:'95823',miles:83.1},
  {...stop,id:'3',reference:'R001',from:'95823',to:'95630',miles:33.7},
  {...home,id:'4',from:'95630',miles:128},
].map(l=>({...l,truck:'0527',name:'邓嘉毅Jay D'}));

test('OAK R001 counts every complete 94587 loop once at its own trip rate, including a blank empty return',()=>{
  const [driver]=weeklyDriverWork([...r001,...r001.map(l=>({...l,id:'1'+l.id}))],'OAK',[r001Rate,dahuaRate,emptyRate],[]);
  assert.deepEqual(driver.income,{amount:3240,pricedCount:2,pendingCount:0,includedCount:6});
  assert.deepEqual(driver.lines.map(l=>l.amount),[1620,0,0,0,1620,0,0,0]);
  assert.deepEqual(driver.lines.slice(0,4).map(l=>l.activity),['送仓','送仓','送仓','带空柜']);
  assert.match(driver.lines[0].basis,/R001.*1620.*94587.*4 段/);
  assert.match(driver.lines[3].basis,/R001.*第 1 行/);
  const manual={id:r001[0].id,sourceKey:workSourceKey(r001[0]),amount:1500,note:'已核',version:1};
  assert.deepEqual(weeklyDriverWork(r001,'OAK',[r001Rate],[],[],[manual])[0].lines.map(l=>l.amount),[1500,0,0,0]);
});

test('R001 never inherits the R002 price or bills an incomplete route',()=>{
  for(const rates of [[],[dahuaRate],[{...r001Rate,active:false}],[r001Rate,{...r001Rate,id:27}]]){
    assert.equal(weeklyDriverWork(r001,'OAK',rates,[])[0].lines[0].amount,null);
  }
  assert.equal(weeklyDriverWork(r001.slice(0,-1),'OAK',[r001Rate],[])[0].income.amount,0);
  assert.equal(weeklyDriverWork([...r001.slice(0,-1),{...r001[3],date:'2026-11-08'}],'OAK',[r001Rate],[])[0].income.amount,0);
  assert.equal(weeklyDriverWork(r001,'SAV',[r001Rate],[])[0].income.amount,0);
});

test('only a continuous same-day R001 empty return may close the loop without a truck snapshot',()=>{
  const end={...r001[3],truck:null};
  const amount=(last:WorkLeg)=>weeklyDriverWork([...r001.slice(0,-1),last],'OAK',[r001Rate,emptyRate],[])[0].income.amount;
  assert.equal(amount(end),1620);
  for(const other of [{truck:'77'},{from:'94589'},{date:'2026-11-08'},{operation:'DEL'},{driverId:'2'}]){
    assert.equal(amount({...end,...other}),0);
  }
});

test('a matching owner copy of a driver R001 schedule cannot double the weekly income',()=>{
  const owner=r001.map(l=>({...l,id:'2'+l.id,name:'O 其他车主',driverId:'7'}));
  const week=[...owner,...r001];
  const [copy,driver]=weeklyDriverWork(week,'OAK',[r001Rate],[]);
  assert.equal(driver.income.amount,1620);
  assert.equal(copy.income.amount,0);
  assert.equal(copy.lines[0].status,'pending');
  assert.match(copy.lines[0].basis,/重复/);
  for(const row of [driver,copy]){
    assert.deepEqual(weeklyDriverWork(week,'OAK',[r001Rate],[],[],[],{onlyDriverId:row.id}),[row]);
  }
  const other=owner.map(l=>({...l,truck:'877'}));
  assert.equal(weeklyDriverWork([...other,...r001],'OAK',[r001Rate],[])[0].income.amount,1620);
});

test('OAK split payroll copies keep their work but never add a second income or pending count',()=>{
  for(const [name,trip] of [['O 韩涛',r001],['韩涛',r001],['0608',[mce,empty]]] as const){
    const copy=trip.map(l=>({...l,id:'9'+l.id,driverId:'9',name,miles:l.miles+1}));
    const rates=[r001Rate,mceRate,emptyRate];
    const [secondary,primary]=weeklyDriverWork([...copy,...trip],'OAK',rates,[]);
    assert.ok(secondary.postingExempt);
    assert.equal(secondary.lines.length,trip.length);
    assert.ok(secondary.lines.every(l=>l.status==='exempt' && l.amount===null));
    assert.deepEqual(secondary.income,{amount:0,pricedCount:0,includedCount:0,pendingCount:0});
    assert.equal(primary.income.amount,name==='0608'?506:1620);
    assert.equal(primary.postingExempt,undefined);
    assert.equal(weeklyDriverWork(copy,'SAV',rates,[])[0].postingExempt,undefined);
  }
});

test('a legacy 0608 snapshot remains auditable but cannot replace Luke or enter OAK work revenue',async()=>{
  const copy={...mce,id:'30',driverId:'29',name:'0608'};
  const [snapshot]=weeklyDriverWork([copy],'SAV',[mceRate],[],[],[
    {id:copy.id,version:1,sourceKey:workSourceKey(copy),amount:3158,note:'核定'}]);
  const posting={weekStart:mce.date,snapshot,confirmedAt:'2026-11-14'};
  const [jay]=weeklyDriverWork(r001,'OAK',[r001Rate],[]);
  const jayPosted={...posting,snapshot:jay};
  const hanPosted={...posting,snapshot:{...snapshot,id:'7',name:'O 韩涛'}};
  const archived=[posting,hanPosted,jayPosted];
  const client={query:async(sql:string)=>({rows:sql.includes('to_regclass')?[{present:true}]:archived})} as unknown as PoolClient;
  const range={dateFrom:mce.date,dateTo:'2026-11-13'};
  const postings=await readWorkPostings(client,range);
  assert.deepEqual(postings,[jayPosted]);
  assert.deepEqual(await runSavTransport(()=>readWorkPostings(client,range)),archived);
  assert.equal(mergePostedTasks([],postings,range,name=>name).length,r001.length);
  const work=[copy,{...mce,driverId:'19'},{...empty,driverId:'19'}];
  const rows=weeklyDriverWork(work,'OAK',[mceRate],[]);
  const [original,luke]=withPostedWork(rows,[posting]);
  assert.equal(workPostingStatus(original),'exempt');
  assert.equal(original.confirmedAt,undefined);
  assert.equal(snapshot.income.amount,3158);
  assert.equal(snapshot.lines[0].manualNote,'核定');
  assert.equal(workPostingStatus(luke),'pending');
  assert.deepEqual(luke.lines.map(l=>l.amount),[506,null]);
  assert.equal(workPostingStatus(weeklyDriverWork(work,'OAK',[mceRate,emptyRate],[])[1]),'priced');
});

test('OAK bills each 94587 loop once, including same-ZIP stops and the unnumbered empty return',()=>{
  const [driver]=weeklyDriverWork([departure,stop,home,
    {...departure,id:'4',to:'94804'},{...stop,id:'5',from:'94804',to:'94589'},{...home,id:'6',from:'94589'}],
    'OAK',[dahuaRate,emptyRate],[]);
  assert.deepEqual(driver.income,{amount:1920,pricedCount:2,pendingCount:0,includedCount:4});
  assert.deepEqual(driver.lines.map(l=>l.amount),[960,0,0,960,0,0]);
  assert.deepEqual(driver.lines.slice(0,3).map(l=>l.activity),['送仓','送仓','带空柜']);
  assert.match(driver.lines[0].basis,/R002.*960.*94587/);
  assert.match(driver.lines[5].basis,/R002.*第 4 行/);
});

test('R003 on a substitute driver follows the active trip price; manual review remains authoritative',()=>{
  const trip=[{...departure,reference:'r003'},home].map(l=>({...l,name:'代班司机'}));
  const standard={...dahuaRate,workLabel:'R003',amount:975};
  const [row]=weeklyDriverWork(trip,'OAK',[standard,emptyRate],[]);
  assert.deepEqual(row.lines.map(l=>l.amount),[975,0]);
  assert.match(row.lines[0].basis,/R003/);
  const manual={id:trip[0].id,sourceKey:workSourceKey(trip[0]),amount:850,note:'已核',version:1};
  assert.deepEqual(weeklyDriverWork(trip,'OAK',[standard],[],[],[manual])[0].lines.map(l=>l.amount),[850,0]);
  for(const invalid of [{active:false},{validTo:'2026-11-06'},{billingBasis:'segment' as const}]){
    assert.equal(weeklyDriverWork(trip,'OAK',[{...standard,...invalid}],[])[0].income.amount,0);
  }
});

test('no automatic trip across a different truck, driver, code, interrupted route or unrelated appointment',()=>{
  for(const change of [{truck:'77'},{driverId:'7'},{reference:'R003'},{reference:'132002019985'},
    {to:'94588'},{from:'94589'},{operation:'PU'}]){
    const rows=weeklyDriverWork([departure,stop,{...home,...change}],'OAK',[dahuaRate,emptyRate],[]);
    assert.equal(rows[0].lines[0].amount,null);
    assert.equal(rows[0].income.amount,0);
  }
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
