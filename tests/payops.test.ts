import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driverProfit, driverDirectory, type DriverTimeline } from '../lib/oak-driver-accounting';
import { payopsAmount, payopsEligible, payopsTotal, type PayopsStatement } from '../lib/payops';
import { checkPayopsAccess, departmentCodes, PayopsError } from '../lib/payops-db';
import type { VehicleAmount } from '../lib/oak-vehicle-amounts';
import type { ProfitSettlement } from '../lib/oak-period-profit';

const range = { dateFrom:'2026-12-05', dateTo:'2026-12-11' };
const vehicle = { id:'test', driverName:'Test Driver', vehicleNumber:'007', aliases:[], version:1 };
const {keyFor} = driverDirectory([vehicle], [], 'SAV');
const timeline: DriverTimeline = {driverKey:keyFor(vehicle.driverName)!, version:1, uses:[{...range,vehicleId:vehicle.id}]};
const sheet: PayopsStatement = { ...range, id:'1', driverId:'2', name:vehicle.driverName, payeeType:'driver', status:'DONE',
  changed:false,trucks:'007',base:100.01,fuel:12.02,weekend:30,unload:2,attendance:5,extra:9,amount:158.03 };
const input = { site:'SAV' as const, range,timeline,timelines:[timeline],vehicles:[vehicle],keyFor,tasks:[],amounts:[],sources:[],
  repairStatus:{configured:false,available:false,message:'',matchedVehicleIds:[],warnings:[]},payops:sheet };

test('PayOps sums all six statement amounts in cents and keeps unconfirmed or edited statements out of previews', () => {
  assert.equal(payopsAmount(sheet),158.03);
  assert.equal(payopsTotal([0.1,0.2]),0.3);
  for (const status of ['DRAFT','VERIFIED','REVIEWED'] as const) assert.equal(payopsEligible({...sheet,status}),false);
  assert.equal(payopsEligible({...sheet,changed:true}),false);
  assert.equal(driverProfit(input).labor.amount,158.03);
  for (const override of [{changed:true},{name:'Other'},{dateFrom:'2026-12-04'}]) {
    assert.equal(driverProfit({...input,payops:{...sheet,...override}}).labor.amount,null);
  }
  assert.equal(driverProfit({...input,payops:undefined}).labor.amount,null);
});

test('overlaps with confirmed settlements, manual entries and Excel never double count', () => {
  const settlement: ProfitSettlement = { id:'5',subject:sheet.name,weekStart:sheet.dateFrom,weekEnd:sheet.dateTo,payeeType:'driver',
    status:'confirmed',baseAmount:sheet.amount,adjustments:[],taskIds:[] };
  const same = driverProfit({...input,settlements:[settlement]});
  assert.equal(same.labor.amount,158.03);
  assert.equal(same.labor.sources.length,1);
  const changed = driverProfit({...input,settlements:[{...settlement,baseAmount:180}]});
  assert.equal(changed.labor.amount,null);
  assert.equal(changed.labor.subtotal,180);
  const manual: VehicleAmount = { ...range,id:'12',category:'labor',vehicleId:'test',amount:100,note:'',payeeType:'driver',
    version:1,requestKey:'test',sourceReviewId:null,updatedAt:'' };
  for (const site of ['OAK','SAV'] as const) {
    const result = driverProfit({...input,site,amounts:[manual]});
    assert.equal(result.labor.amount,null);
    assert.match(result.labor.pending.join(''),/未重复/);
  }
  const excel: VehicleAmount = {...manual, amount:sheet.amount, payroll:{
    fileName:'test.xlsx',fileHash:'sample',sheetName:sheet.name,candidate:{id:'test',label:'Test',amount:sheet.amount,cells:[]},
    warnings:[],note:'',originalAmount:sheet.amount,confirmedAmount:sheet.amount
  }};
  const result = driverProfit({...input,amounts:[excel],sources:[{fileHash:'sample',sheetNames:[sheet.name]}]});
  assert.equal(result.labor.amount,sheet.amount);
  assert.equal(result.labor.sources.length,1);
});

test('server-side PayOps authorization is fleet specific and fails closed without configuration', () => {
  const before = process.env;
  process.env = { ...before, PAYOPS_DATABASE_URL:'', PAYOPS_OAK_DEPARTMENT:'', PAYOPS_OAK_ACCESS_KEY:'x'.repeat(32),PAYOPS_SAV_ACCESS_KEY:'y'.repeat(32) };
  try {
    const oak = 'Bearer ' + 'x'.repeat(32);
    assert.throws(()=>checkPayopsAccess('OAK',oak), (e:unknown)=>e instanceof PayopsError && e.status===503);
    process.env.PAYOPS_DATABASE_URL='postgresql://localhost/test';
    assert.throws(()=>checkPayopsAccess('SAV',oak), (e:unknown)=>e instanceof PayopsError && e.status===401);
    assert.throws(()=>checkPayopsAccess('OAK',null));
    checkPayopsAccess('OAK',oak);
    assert.deepEqual(departmentCodes('SAV'),['SAV']);
    assert.deepEqual(departmentCodes('OAK'),['OAK','CA']);
    process.env.PAYOPS_OAK_DEPARTMENT='SAV';
    assert.throws(()=>departmentCodes('OAK'));
  } finally { process.env = before; }
});
