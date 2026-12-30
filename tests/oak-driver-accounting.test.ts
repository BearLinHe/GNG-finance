import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PoolClient } from 'pg';
import { hasArchivedDriverWork, readActiveDriverLedger } from '../lib/active-driver-ledger';
import { davidDriverKey, davidTimeline, davidTrialRange, driverDirectory, driverProfit, DriverHandoffRequired, effectiveDriverTimelines, hasSharedUse, planDriverHandoffs, validateDriverUses } from '../lib/oak-driver-accounting';
import type { RepairDetails } from '../lib/oak-repair';
import type { DriverTask } from '../lib/oak-driver-types';
import type { VehicleAmount } from '../lib/oak-vehicle-amounts';
import { oakVehicleSeeds as vehicles } from '../lib/oak-vehicles';
import { fleetRow, summarizeFleet } from '../lib/oak-driver-fleet';

const { keyFor } = driverDirectory(vehicles, []);
const vehicle = (number: string) => vehicles.find(item => item.vehicleNumber === number)!.id;
const date = (dateFrom: string, dateTo = dateFrom) => ({ dateFrom, dateTo });
const timeline = davidTimeline(vehicles);
const fields = { dateFrom: '2026-08-01', dateTo: '2026-10-25', payeeType: null, version: 1, requestKey: 'test-entry', updatedAt: '', note: '', sourceReviewId: null } as const;
const amount = (category: VehicleAmount['category'], vehicleNumber: string, value: number, dates: ReturnType<typeof date>, id = '1'): VehicleAmount =>
  ({ ...fields, ...dates, id, category, vehicleId: vehicle(vehicleNumber), amount: value });
const task = (driverName: string, workDate: string, value: number): DriverTask => ({ driverName, sheetName: driverName, workDate, section: '', sourceRow: 1, reference: null, nature: null, fromLocation: null, toLocation: null, miles: 100, notes: null, rawCells: {},
  income: { status: 'priced', amount: value, workLabel: null, basis: '', source: 'rule', ruleId: 1, billingBasis: 'trip', includedTaskId: null, review: null } });
const payroll = (dates: ReturnType<typeof date>, sheetName = 'David Gao', vehicleNumber = '77', value = 700): VehicleAmount => ({ ...amount('labor', vehicleNumber, value, dates), payeeType: 'driver', payroll: {
  fileName: 'sample.xlsx', fileHash: 'sample', sheetName, candidate: { id: 'check', label: 'Check', amount: value, cells: [] }, warnings: [], note: '', originalAmount: value, confirmedAmount: value,
} });
const repairStatus = {configured:true, available:true, matchedVehicleIds:vehicles.map(v=>v.id), warnings:[], message:'维修库可用'};
const base = { range: davidTrialRange, timeline, timelines: [timeline], vehicles, tasks: [], amounts: [], sources: [], keyFor, repairStatus };

const previous = { driverKey:'former', version:2, uses:[
  { vehicleId:vehicle('77'), dateFrom:'2026-07-01', dateTo:'2026-07-31' },
  { vehicleId:vehicle('907'), dateFrom:'2026-08-01', dateTo:null },
] };
const incoming = {driverKey:'current',version:1,uses:[{vehicleId:vehicle('907'),dateFrom:'2026-11-17',dateTo:null}]};
const release = {driverKey:'former',version:2,vehicleId:vehicle('907'),dateFrom:'2026-08-01',takeover:'2026-11-17',dateTo:'2026-11-06'};

test('an inactive driver needs an explicit release date, preserving previous use and the idle gap', () => {
  const saved = structuredClone(previous);
  assert.throws(() => planDriverHandoffs(incoming, [saved], [], undefined), error => {
    assert.ok(error instanceof DriverHandoffRequired);
    assert.deepEqual(error.conflicts, [{driverKey:'former',version:2,vehicleId:vehicle('907'),dateFrom:'2026-08-01',takeover:'2026-11-17'}]);
    return true;
  });
  const [{before,after}] = planDriverHandoffs(incoming, [saved], [], [release]);
  assert.deepEqual(saved, previous);
  assert.deepEqual(before, previous);
  assert.deepEqual(after, {...previous,version:3,uses:[previous.uses[0],{...previous.uses[1],dateTo:'2026-11-06'}]});
  assert.deepEqual(planDriverHandoffs(incoming, [after], [], undefined), []);
  assert.equal(hasSharedUse(after.uses,incoming.uses),false);
});

test('a handoff cannot change an active driver, a closed period or a newer timeline', () => {
  assert.throws(() => planDriverHandoffs(incoming,[previous],[{key:'former',name:'prior'}],[release]),/重叠/);
  const closed = {...previous,uses:[{...previous.uses[1],dateTo:'2026-11-20'}]};
  assert.throws(() => planDriverHandoffs(incoming,[closed],[],[release]),/重叠/);
  assert.throws(() => planDriverHandoffs(incoming,[{...previous,version:3}],[],[release]),/变化/);
  assert.throws(() => planDriverHandoffs(incoming,[],[],[release]),/变化/);
  assert.throws(() => planDriverHandoffs(incoming,[previous],[],[{...release,vehicleId:vehicle('77')}]),/变化/);
  assert.throws(() => planDriverHandoffs(incoming,[previous],[],[{...release,takeover:'2026-11-18'}]),/变化/);
  for (const dateTo of ['', '2026-11-31','2026-07-31','2026-11-17']) {
    assert.throws(() => planDriverHandoffs(incoming,[previous],[],[{...release,dateTo}]),/日期无效|最后用车日/);
  }
  const [change] = planDriverHandoffs(incoming,[previous],[],[{...release,dateTo:'2026-11-16'}]);
  assert.equal(change.after.uses[1].dateTo,'2026-11-16');
});

test('archived Excel work cannot reappear as David trial revenue or create missing payroll work', async () => {
  const client = {query:async (sql:string, args:unknown[]) => {
    if (sql.includes('income_archived_at is not null')) return {rows:[{id:42, fileHash:'sample'}]};
    if (sql.includes('from oak_vehicle_amounts')) return {rows:[payroll(davidTrialRange)]};
    if (sql.includes('select distinct driver_name as name')) {
      assert.deepEqual(args,[[42],davidTrialRange.dateFrom,davidTrialRange.dateTo]);
      return {rows:[{name:'David Gao'}]};
    }
    if (sql.includes('from oak_driver_tasks t')) {
      assert.match(sql,/t.import_id <> all/);
      assert.deepEqual(args[2],[42]);
    }
    if (sql.includes('from oak_driver_imports i join oak_driver_tasks')) assert.deepEqual(args,[[42]]);
    return {rows:[]};
  }} as unknown as PoolClient;
  const ledger = await readActiveDriverLedger(client,vehicles,davidTrialRange);
  assert.deepEqual(ledger.amounts,[]);
  const archivedWork = await hasArchivedDriverWork(client,davidTrialRange,ledger.excludedImportIds,keyFor,davidDriverKey);
  assert.equal(archivedWork,true);
  assert.equal(await hasArchivedDriverWork(client,davidTrialRange,ledger.excludedImportIds,keyFor,'other'),false);
  const result = driverProfit({...base,...ledger,archivedWork});
  assert.equal(result.income.subtotal,null);
  assert.equal(result.net,null);
  assert.match(result.income.pending.join(''),/已归档/);
});

test('confirmed 877 assignment inherits existing monthly bills and yields to an explicit timeline', () => {
  const timelines = effectiveDriverTimelines([], vehicles), fixed = timelines.find(t=>t.driverKey==='张晓澄')!;
  const range = date('2026-10-01','2026-10-31');
  assert.deepEqual(validateDriverUses(fixed.uses,vehicles),fixed.uses);
  const result = driverProfit({...base,range,timelines,timeline:fixed, amounts:[
    amount('fuel','877',6754.66,range), amount('fuel','877',3580.49,range,'2'), amount('insurance','877',2038.79,range)
  ]});
  assert.deepEqual(result.periods.map(p=>p.vehicleId),[vehicle('877')]);
  assert.equal(result.fuel.amount,10335.15);
  assert.equal(result.insurance.amount,2038.79);
  const empty={...fixed,version:2,uses:[]};
  assert.deepEqual(effectiveDriverTimelines([empty],vehicles).filter(t=>t.driverKey===fixed.driverKey),[empty]);
});

test('repairs follow the completed date and assigned truck, including the David trial period', () => {
  const bill=(n:string,d:string,cost:number,id:string):VehicleAmount=>({...amount('maintenance',n,cost,date(d),id),source:'repair',repair:{dateBasis:'completed'} as RepairDetails});
  const invoices=[bill('77','2026-10-19',90,'r1'), bill('77','2026-10-20',120,'r2'),bill('3033','2026-10-20',75,'r3')];
  const result=driverProfit({...base,amounts:invoices});
  assert.equal(result.maintenance.amount,165);
  assert.equal(result.maintenance.sources.length,2);
  assert.equal(driverProfit({...base,repairStatus:{...repairStatus,available:false}}).maintenance.amount,null);
  assert.equal(driverProfit({...base,amounts:[...invoices,{...amount('maintenance','77',100,date('2026-10-19')),sourceReviewId:'42'}]}).maintenance.amount,null);
  const owner={...payroll(davidTrialRange),payeeType:'owner' as const};
  assert.equal(driverProfit({...base,amounts:[owner,...invoices]}).maintenance.amount,0);
});

test('David personal fuel and attributed insurance do not add legacy fleet expenses', () => {
  const result = driverProfit({ ...base, amounts: [amount('fuel', '77', 4321.83, date('2026-08-01', '2026-08-31')), amount('fuel', '3033', 11567.06, date('2026-10-01', '2026-10-31')), amount('insurance', '3033', 2485.63, date('2026-10-01', '2026-10-31'))] });
  assert.deepEqual(result.periods.map(p => [p.vehicleId, p.dateFrom, p.dateTo]), [
    [vehicle('2109'), '2026-08-01', '2026-08-31'], [vehicle('77'), '2026-09-01', '2026-10-19'], [vehicle('3033'), '2026-10-20', '2026-10-25'],
  ]);
  assert.equal(result.fuel.amount, 16023.88);
  assert.equal(result.insurance.amount, 3140.60);
  assert.equal(result.net, null);
});

test('extending David through October adds fuel but not unconfirmed insurance', () => {
  const result = driverProfit({ ...base, range: date('2026-08-01', '2026-10-31') });
  assert.equal(result.fuel.amount, 18940.09);
  assert.equal(result.insurance.amount, null);
  assert.equal(result.insurance.subtotal, 3140.60);
  assert.match(result.insurance.pending.join(), /10\/26/);
  const narrow = driverProfit({ ...base, range: date('2026-10-20', '2026-10-25') });
  assert.equal(narrow.insurance.amount, 497.13);
  assert.equal(narrow.fuel.amount, null);
});

test('income and payroll remain with the person across the swap, including previously linked vehicles', () => {
  const wages = payroll(date('2026-10-17', '2026-10-23'));
  const first = task('David Gao', '2026-10-19', 900);
  const second = task('David高', '2026-10-20', 900);
  const input = { ...base, range: date('2026-10-17', '2026-10-23'), tasks: [first, second, task('周亚峰', second.workDate, 400)], amounts: [wages, payroll(date('2026-10-17', '2026-10-23'), '周亚峰', '3033')], sources: [{ fileHash: 'sample', sheetNames: ['David Gao'] }] };
  const result = driverProfit(input);
  assert.equal(keyFor('○ David Gao'), davidDriverKey);
  assert.equal(keyFor('77'), null);
  assert.equal(result.income.amount, 1800);
  assert.equal(result.labor.amount, 700);
  const altered = { ...timeline, uses: [] };
  const missingVehicle = driverProfit({ ...input, timeline: altered, timelines: [altered] });
  assert.equal(missingVehicle.income.amount, 1800);
  assert.equal(missingVehicle.labor.amount, 700);
  assert.equal(missingVehicle.insurance.amount, null);
});

test('handoff apportions one vehicle shared bill by verified miles for fuel and by days for insurance', () => {
  const a = { driverKey: keyFor('张晓澄')!, version: 1, uses: [{ ...date('2026-11-01', '2026-11-10'), vehicleId: vehicle('877') }] };
  const b = { driverKey: keyFor('刘嘉耀')!, version: 1, uses: [{ ...date('2026-11-11', '2026-11-30'), vehicleId: vehicle('877') }] };
  const full = date('2026-11-01', '2026-11-30');
  const monthly = [amount('fuel', '877', 1200, full), amount('insurance', '877', 900, full), payroll(date('2026-11-01', '2026-11-10'), '张晓澄', '877')];
  const input = { ...base, timeline: a, timelines: [a, b], range: date('2026-11-01', '2026-11-10'), amounts: monthly, tasks: [task('张晓澄', '2026-11-08', 2000)], sources: [{ fileHash: 'sample', sheetNames: ['张晓澄'] }] };
  const vehicleMileage = { [vehicle('877')]: { coverage: [full], days: [{ workDate: '2026-11-08', miles: 100 },
    { workDate: '2026-11-16', miles: 300 }], gaps: [] } };
  const result = driverProfit({ ...input, vehicleMileage });
  assert.equal(result.fuel.amount, 300);
  assert.equal(result.insurance.amount, 300);
  assert.equal(result.net, 700);
  const mixed = driverProfit({ ...input, vehicleMileage, archivedWork: true });
  assert.equal(mixed.income.subtotal, 2000);
  assert.equal(mixed.income.amount, null);
  assert.equal(mixed.net, null);
  const repaired = driverProfit({...input,vehicleMileage,amounts:[...monthly,amount('maintenance','877',85,date('2026-11-09'))]});
  assert.equal(repaired.maintenance.amount,85);
  assert.equal(repaired.net,615);
  const offline = driverProfit({...input,vehicleMileage,repairStatus:{...repairStatus,available:false}});
  assert.equal(offline.maintenance.amount,null);
  assert.equal(offline.net,null);
  const incomplete = driverProfit(input);
  assert.equal(incomplete.fuel.amount, 400);
  assert.equal(incomplete.fuel.estimated, true);
  assert.equal(incomplete.net, 600);
  assert.equal(driverProfit({...input, timeline:b, range:b.uses[0]}).fuel.amount, 800);
});

test('incomplete PayOps mileage estimates only the selected truck days and clears on complete coverage',()=>{
  const range = date('2026-11-07','2026-11-13'), bill = date('2026-10-26','2026-12-11');
  const id = vehicle('16');
  const driver = {driverKey:keyFor('李屈')!,version:1,uses:[{vehicleId:id,...bill}]};
  const input = {...base,range,timeline:driver,timelines:[driver],tasks:[task('李屈',range.dateFrom,8380)],
    amounts:[amount('fuel','16',7672.57,bill),amount('insurance','16',359.85,range),payroll(range,'李屈','16',2000)],
    sources:[{fileHash:'sample',sheetNames:['李屈']}]};
  const days = [{workDate:range.dateFrom,miles:780.4},{workDate:'2026-12-05',miles:3737}];
  const estimated = driverProfit({...input,vehicleMileage:{[id]:{coverage:[date(range.dateFrom,bill.dateTo)],days,gaps:[]}}});
  assert.equal(estimated.fuel.amount,1142.72);
  assert.equal(estimated.fuel.estimated,true);
  assert.equal(estimated.fuel.note,'按天暂估');
  assert.match(estimated.fuel.sources[0].label,/按天暂估.*7 \/ 47/);
  assert.equal(estimated.net,4877.43);
  const actual = driverProfit({...input,vehicleMileage:{[id]:{coverage:[bill],days,gaps:[]}}});
  assert.equal(actual.fuel.amount,Math.round(767257*780.4/4517.4)/100);
  assert.ok(!actual.fuel.estimated);
  assert.match(actual.fuel.sources[0].label,/PayOps/);
  const vehicleMileage = {[id]:{coverage:[date(range.dateFrom,bill.dateTo)],days,gaps:[],mileageFrom:range.dateFrom}};
  const partial = driverProfit({...input,range:date('2026-11-05',range.dateTo),vehicleMileage});
  assert.equal(partial.fuel.note,'部分按天暂估');
  assert.match(partial.fuel.sources[0].label,/按天暂估 2 天.*PayOps/);
  const afterCutover = driverProfit({...input,vehicleMileage});
  assert.equal(afterCutover.fuel.estimated,undefined);
  assert.equal(afterCutover.fuel.note,undefined);
  assert.match(afterCutover.fuel.sources[0].label,/里程分摊基数/);
  const missing = driverProfit({...input,amounts:input.amounts.slice(1)});
  assert.equal(missing.fuel.amount,null);
  assert.equal(missing.net,null);
  const shared = driverProfit({...input,timelines:[driver,{...driver,driverKey:'another'}]});
  assert.equal(shared.fuel.amount,null);
  assert.equal(shared.net,null);
});

test('OAK split-payroll owner trucks have zero insurance for the driver, only during their assigned days', () => {
  const range = date('2026-11-07','2026-11-13');
  for (const [name, number] of [['Jay D','0527'],['刘志豪','0608']]) {
    const driver = {driverKey:keyFor(name)!,version:1,uses:[{vehicleId:vehicle(number),...range}]};
    const input = {...base,site:'OAK' as const,range,timeline:driver,timelines:[driver],tasks:[task(name,range.dateFrom,9720)],
      amounts:[amount('fuel',number,151.04,range),payroll(range,name,number,2510)],sources:[{fileHash:'sample',sheetNames:[name]}]};
    const result = driverProfit(input);
    assert.equal(result.insurance.amount,0);
    assert.match(result.insurance.sources[0].label,/车主车辆/);
    assert.equal(result.net,7058.96);
    const fromWork = driverProfit({...input,timeline:{...driver,uses:[]},timelines:[],weekUse:driver.uses[0]});
    assert.equal(fromWork.net,result.net);
    assert.equal(fromWork.periods[0].fromWork,true);
    assert.equal(fleetRow({name,key:driver.driverKey},fromWork,[number],true).status,'暂估');
    assert.equal(driverProfit({...input,site:'SAV'}).insurance.amount,null);
    const mixed = {...driver,uses:[{...driver.uses[0],dateTo:'2026-11-09'},
      {vehicleId:vehicle('16'),...date('2026-11-10',range.dateTo)}]};
    const handoff = {...input,timeline:mixed,timelines:[mixed]};
    const missing = driverProfit(handoff);
    assert.equal(missing.insurance.amount,null);
    assert.equal(missing.insurance.pending.length,1);
    assert.match(missing.insurance.pending[0],/16 号车/);
    assert.equal(driverProfit({...handoff,rosterType:'owner'}).insurance.amount,null);
    assert.equal(driverProfit({...handoff,rosterType:'owner',tasks:[],amounts:[]}).insurance.amount,0);
    assert.equal(driverProfit({...handoff,amounts:[...input.amounts,amount('insurance','16',70,range)]}).insurance.amount,40);
  }
});

test('fleet amounts reconcile to driver details, include estimated fuel and isolate incomplete results', () => {
  const range = date('2026-11-07','2026-11-13');
  const name = '李伟权', key = keyFor(name)!;
  const driver = {driverKey:key,version:1,uses:[{vehicleId:vehicle('905'),...range}]};
  const input = {...base,site:'OAK' as const,range,timeline:driver,timelines:[driver],tasks:[task(name,range.dateFrom,6800)],
    amounts:[amount('fuel','905',3746.74,date(range.dateFrom,'2026-11-20')),amount('insurance','905',566.93,range)],
    postedDriverId:'123', payops:{...range,id:'99',driverId:'123',name,status:'DONE' as const,changed:true,
      payeeType:'driver' as const,trucks:'905',amount:2730,base:2730,fuel:0,weekend:0,unload:0,attendance:0,extra:0}};
  const row = fleetRow({key,name},driverProfit(input),['905'],true);
  assert.equal(row.net,1629.70);
  assert.equal(row.expense,5170.30);
  assert.equal(row.status,'暂估');
  assert.equal(row.labor,2730);
  const idle = fleetRow({key:'idle',name:'Idle'},driverProfit({...input,tasks:[],payops:undefined,amounts:[]}),[],false);
  assert.equal(idle.status,'无作业');
  assert.equal(idle.expense,null);
  const loss = fleetRow({key:'loss',name:'Loss'},driverProfit({...input,site:'SAV', tasks:[task(name,range.dateFrom,5000)],
    amounts:[...input.amounts,amount('other','905',0.13,range)]}),['905'],true);
  const fleet = summarizeFleet([row,loss,idle]);
  assert.equal(fleet.totals.expense,10340.73);
  assert.equal(fleet.totals.net,1459.27);
  assert.equal(fleet.totals.other,0.13);
  assert.equal(fleet.estimatedCount,2);
  assert.equal(fleet.calculatedCount,2);
  assert.equal(fleet.pendingCount,0);
  const missing = fleetRow({key:'pending',name:'Pending'},driverProfit({...input,payops:undefined}),['905'],true);
  assert.equal(missing.net,null);
  assert.equal(missing.labor,null);
  assert.deepEqual(missing.pending,['labor']);
  const partial = summarizeFleet([row,missing,idle]);
  assert.equal(partial.totals.income,13600);
  assert.equal(partial.totals.expense,7610.6);
  assert.equal(partial.totals.labor,2730);
  assert.equal(partial.totals.net,null);
  assert.equal(partial.calculatedNet,1629.70);
  assert.equal(partial.pendingCount,1);
  assert.equal(summarizeFleet([]).totals.net,null);
  assert.equal(summarizeFleet([missing]).totals.labor,null);
  assert.equal(fleetRow({key,name},driverProfit({...input,tasks:[]}),['905'],true).status,'未入账');
});

test('rejects reversed, overlapping and unnumbered vehicle records before saving', () => {
  assert.deepEqual(validateDriverUses([...timeline.uses].reverse(), vehicles), timeline.uses);
  assert.throws(() => validateDriverUses([{ ...timeline.uses[0], dateTo: '2026-07-30' }], vehicles), /结束日期/);
  assert.throws(() => validateDriverUses([{ ...timeline.uses[0], dateTo: null }, timeline.uses[1]], vehicles), /不能重叠/);
  assert.throws(() => validateDriverUses([{ ...timeline.uses[0], vehicleId: 'missing' }], vehicles), /车号/);
  assert.equal(hasSharedUse(timeline.uses, [{ ...timeline.uses[0], dateFrom: '2026-08-31' }]), true);
  assert.equal(hasSharedUse(timeline.uses, [{ ...timeline.uses[0], dateFrom: '2026-09-01', dateTo: null }]), false);
});
