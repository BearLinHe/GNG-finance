import {test} from 'node:test';import assert from 'node:assert/strict';
import {allocateFuelAmount,buildFuelMileageContexts,summarizeFuelLedger,summarizeFuelScope,summarizeFuelWorkMileage,sumRecordedVehicleMiles,type FuelMileageContext} from '../lib/oak-fuel';
import {payopsFuelMileage,queryFuelDays} from '../lib/oak-fuel-db';
import type {PoolClient} from 'pg';
import {calculateDatedVehicleAccounting,type VehicleAmount} from '../lib/oak-vehicle-amounts';
import {oakVehicleSeeds} from '../lib/oak-vehicles';
const month={dateFrom:'2026-08-01',dateTo:'2026-08-31'},week={dateFrom:'2026-08-01',dateTo:'2026-08-07'};
const source={...month,amount:5117.87},vehicle=oakVehicleSeeds[4];
const mileage:FuelMileageContext={coverage:[month],gaps:[],days:[{workDate:'2026-08-03',miles:154},{workDate:'2026-08-05',miles:99},{workDate:'2026-08-06',miles:99},{workDate:'2026-08-07',miles:506},{workDate:'2026-08-14',miles:532},{workDate:'2026-08-21',miles:3632},{workDate:'2026-08-28',miles:859},{workDate:'2026-08-31',miles:948}]};
test('877 first-week fuel uses monthly cost per mile, not 7/31 calendar days',()=>{
 const result=allocateFuelAmount(source,week,mileage);assert.equal(result.periodMiles,6829);assert.equal(result.rangeMiles,858);assert.equal(result.allocatedAmount,643.01);assert.equal(result.unitPrice,5117.87/6829);
});
test('full fuel periods retain their exact budget even before mileage is loaded',()=>{
 assert.equal(allocateFuelAmount(source,month).allocatedAmount,5117.87);
 assert.equal(allocateFuelAmount(source,{dateFrom:'2026-07-01',dateTo:'2026-09-30'}).allocatedAmount,5117.87);
 assert.equal(allocateFuelAmount(source,{dateFrom:'2026-09-01',dateTo:'2026-09-30'}).allocatedAmount,0);
});
test('fuel detail mileage covers the fee period or the inclusive intersection with the selected dates',()=>{
 assert.deepEqual(summarizeFuelWorkMileage(month,null,mileage),{...month,miles:6829,pendingReason:undefined});
 assert.deepEqual(summarizeFuelWorkMileage(month,{dateFrom:'2026-07-28',dateTo:week.dateTo},mileage),{...week,miles:858,pendingReason:undefined});
 assert.equal(summarizeFuelWorkMileage(month,{dateFrom:'2026-09-01',dateTo:'2026-09-30'},mileage),null);
 assert.equal(summarizeFuelWorkMileage(month,{dateFrom:month.dateTo,dateTo:month.dateTo},mileage)?.miles,948);
});
test('fuel detail distinguishes recorded partial mileage, unknown mileage, and confirmed zero',()=>{
 const partial={...mileage,coverage:[week],days:mileage.days.filter(item=>item.workDate<=week.dateTo)};
 const summary=summarizeFuelWorkMileage(month,null,partial);
 assert.equal(summary?.miles,858);assert.match(summary?.pendingReason||'',/未覆盖完整/);
 assert.equal(summarizeFuelWorkMileage(month,null,undefined)?.miles,null);
 assert.equal(summarizeFuelWorkMileage(month,null,{...mileage,days:[...mileage.days,{workDate:'2026-08-20',miles:null}]})?.miles,null);
 const noWork={dateFrom:'2026-08-01',dateTo:'2026-08-02'};
 assert.equal(summarizeFuelWorkMileage(month,noWork,mileage)?.miles,0);
 assert.equal(summarizeFuelWorkMileage(month,noWork,{...mileage,coverage:[]})?.miles,null);
});
test('mileage checks gaps in the display interval independently of full-period fuel allocation',()=>{
 const gap={dateFrom:'2026-08-15',dateTo:'2026-08-21',reason:'周表待同步'};
 const partial={...mileage,gaps:[gap]};
 assert.equal(summarizeFuelWorkMileage(month,null,partial)?.pendingReason,gap.reason);
 assert.deepEqual(summarizeFuelWorkMileage(month,week,partial),{...week,miles:858,pendingReason:undefined});
 assert.equal(allocateFuelAmount(source,week,partial).estimateReason,gap.reason);
});
test('fuel summary divides all matched fee amounts by independently recorded mileage once',()=>{
 const fees=[{...source,amount:6754.66},{...source,amount:3580.49}];
 assert.deepEqual(summarizeFuelLedger(fees,10723),{amount:10335.15,miles:10723,rate:10335.15/10723});
 assert.deepEqual(summarizeFuelLedger(fees,0),{amount:10335.15,miles:0,rate:null});
 assert.deepEqual(summarizeFuelLedger([],200),{amount:0,miles:200,rate:null});
 assert.equal(summarizeFuelLedger([{amount:0}],10).rate,0);
});
test('recorded miles include vehicle aliases without counting other or unmapped work in a selected vehicle',()=>{
 const rows=[{driverName:'877',miles:150.05},{driverName:'张晓澄',miles:707.95},{driverName:'905',miles:300},
  {driverName:'Unlinked',miles:500},{driverName:'877',miles:NaN}];
 assert.equal(sumRecordedVehicleMiles(oakVehicleSeeds,rows,vehicle.id),858);
 assert.equal(sumRecordedVehicleMiles(oakVehicleSeeds,rows,''),1158);
});
test('PayOps uses actual dates and the selected department, not the settlement or posting date',async()=>{
 const client={async query(sql:string,args:unknown[]){
  assert.match(sql,/from pay\.trips/);
  assert.match(sql,/d\.department_id=\$1/);
  assert.match(sql,/t\.trip_date between \$2::date and \$3::date/);
  assert.doesNotMatch(sql,/settle_date|oak_driver_tasks/);
  assert.deepEqual(args,['dept',week.dateFrom,week.dateTo]);
  return {rows:[]};
 }} as unknown as PoolClient;
 await queryFuelDays(client,'dept',week.dateFrom,week.dateTo);
});
test('fuel mileage follows actual truck numbers, skips split-pay copies and detects missing weeks',()=>{
 const leg={driverId:'A',name:'Driver',truck:'877',workDate:'2026-08-02',miles:100};
 const rows=[leg,{...leg,truck:'905',miles:42},{...leg,driverId:'B',workDate:'2026-08-12',miles:300},
   {...leg,name:'韩涛',driverId:'C'},{...leg,name:'0608',driverId:'D'}];
 const contexts=payopsFuelMileage('OAK',oakVehicleSeeds,rows);
 const bill={...source,dateTo:'2026-08-14',amount:1200};
 const actual=allocateFuelAmount(bill,week,contexts[vehicle.id]);
 assert.equal(actual.basis,'mileage');
 assert.equal(actual.allocatedAmount,300);
 assert.equal(actual.periodMiles,400);
 assert.equal(summarizeFuelWorkMileage(bill,week,contexts[vehicle.id])?.miles,100);
 assert.equal(allocateFuelAmount(source,week,contexts[vehicle.id]).basis,'estimated-days');
 const missing=payopsFuelMileage('OAK',oakVehicleSeeds,[...rows,{...leg,truck:null}]);
 assert.equal(allocateFuelAmount(bill,week,missing[vehicle.id]).basis,'estimated-days');
 const record={...bill,vehicleId:vehicle.id,category:'fuel'} as VehicleAmount;
 const summary=summarizeFuelScope([record,record],contexts,week);
 assert.equal(summary.amount,600);assert.equal(summary.miles,100);assert.equal(summary.rate,6);
 const partial=summarizeFuelScope([record],missing,week);
 assert.equal(partial.estimated,true);assert.equal(partial.rate,null);
});
test('incomplete, invalid or zero mileage is explicitly estimated by inclusive bill days',()=>{
 const expected=Math.floor(511787*7/31)/100;
 const missing=allocateFuelAmount(source,week);
 assert.equal(missing.basis,'estimated-days');assert.equal(missing.allocatedAmount,expected);
 assert.match(allocateFuelAmount(source,week,{...mileage,coverage:[week]}).estimateReason!,/未覆盖完整/);
 for(const miles of [null,-1,NaN,0]){
  const result=allocateFuelAmount(source,week,{...mileage,days:[{workDate:'2026-08-20',miles}]});
  assert.equal(result.basis,'estimated-days');
  assert.equal(result.allocatedAmount,expected);
 }
 assert.equal(allocateFuelAmount(source,{dateFrom:'2026-08-01',dateTo:'2026-08-02'},mileage).allocatedAmount,0);
 assert.equal(allocateFuelAmount({...source,amount:0},week).basis,'full');
 assert.equal(allocateFuelAmount(source,month).basis,'full');
 const days=Array.from({length:31},(_,i)=>'2026-08-'+String(i+1).padStart(2,'0'));
 assert.equal(days.reduce((sum,date)=>sum+Math.round(allocateFuelAmount(source,{dateFrom:date,dateTo:date}).allocatedAmount*100),0),511787);
});
test('daily, weekly and cross-month fuel slices reconcile to the exact original cents',()=>{
 const days=Array.from({length:31},(_,i)=>`2026-08-${String(i+1).padStart(2,'0')}`);
 assert.equal(days.reduce((sum,date)=>sum+Math.round(allocateFuelAmount(source,{dateFrom:date,dateTo:date},mileage).allocatedAmount!*100),0),511787);
 const a=allocateFuelAmount(source,week,mileage).allocatedAmount!,b=allocateFuelAmount(source,{dateFrom:'2026-08-08',dateTo:'2026-09-07'},mileage).allocatedAmount!;
 assert.equal(Math.round(a*100)+Math.round(b*100),511787);
 assert.equal(allocateFuelAmount({...source,amount:9999999999.99},week,mileage).allocatedAmount,1256406501.68);
});
test('mileage sources require original exact sheet keys and unambiguous vehicle links',()=>{
 const base={driverName:'张晓澄',sheetName:' 张晓澄',fileHash:'hash',fileName:'8_1-8_7.xlsx',...month};
 const wage={vehicleId:vehicle.id,...month,payroll:{fileHash:'hash',sheetName:' 张晓澄',fileName:base.fileName}} as VehicleAmount;
 const contexts=buildFuelMileageContexts([vehicle],[{driverName:'张晓澄',workDate:week.dateFrom,miles:100}],[base],[wage]);
 assert.equal(contexts[vehicle.id].gaps.length,0);assert.equal(contexts[vehicle.id].days.length,1);
 const mismatch=buildFuelMileageContexts([vehicle],[],[{...base,sheetName:'张晓澄'}],[wage]);assert.equal(mismatch[vehicle.id].gaps.length,1);
 const ambiguous=buildFuelMileageContexts([vehicle,{...vehicle,id:'duplicate'}],[],[base],[]);assert.deepEqual(ambiguous,{});
});
test('payroll gaps cannot be hidden by unrelated manual income and coverage keys are deterministic',()=>{
 const sources=[{driverName:'877',sheetName:'张晓澄',fileHash:'a',fileName:'a.xlsx',dateFrom:'2026-08-01',dateTo:'2026-08-14'},{driverName:'张晓澄',sheetName:'张晓澄',fileHash:'b',fileName:'b.xlsx',dateFrom:'2026-08-15',dateTo:'2026-08-31'}];
 const days=[{driverName:'877',workDate:'2026-08-03',miles:200},{driverName:'张晓澄',workDate:'2026-08-15',miles:300}];
 const a=buildFuelMileageContexts([vehicle],days,sources,[]),b=buildFuelMileageContexts([vehicle],[...days].reverse(),[...sources].reverse(),[]);assert.deepEqual(a,b);
 assert.equal(allocateFuelAmount(source,week,a[vehicle.id]).allocatedAmount,2047.15);
});
test('main accounting and line allocations use the same mileage result and flag estimates',()=>{
 const record:VehicleAmount={id:'fuel',vehicleId:vehicle.id,category:'fuel',...source,payeeType:null,note:'',version:1,requestKey:'fuel-source',sourceReviewId:null,updatedAt:week.dateFrom};
 const row=calculateDatedVehicleAccounting(vehicle,week,[],[],null,'hash',[record],undefined,undefined,mileage);
 assert.equal(row.lines.fuel.amount,643.01);assert.equal(row.amounts![0].allocatedAmount,643.01);
 const pending=calculateDatedVehicleAccounting(vehicle,week,[],[],null,'hash',[record]);assert.equal(pending.lines.fuel.estimated,true);assert.equal(pending.amounts![0].allocatedAmount,Math.floor(511787*7/31)/100);assert.equal(pending.totalCost,null);assert.equal(pending.net,null);
});
