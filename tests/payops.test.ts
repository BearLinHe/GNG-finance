import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { driverProfit, driverDirectory, type DriverTimeline } from '../lib/oak-driver-accounting';
import { payopsAmount, payopsEligible, payopsTotal, type PayopsStatement } from '../lib/payops';
import { departmentCodes, readPayops } from '../lib/payops-db';
import { checkPayrollAccess, payopsConfigured, PayopsError } from '../lib/payops-access';
import { readPayopsWork } from '../lib/payops-work-db';
import { runSavTransport } from '../lib/transport-db';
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

test('local payroll needs only a server connection and keeps OAK and SAV separate', async () => {
  const before = process.env;
  process.env = { NODE_ENV:'development', PAYOPS_DATABASE_URL:' ' };
  const request = new Request('http://localhost/api/oak-payops', {headers:{host:'localhost'}});
  try {
    assert.equal(payopsConfigured(), false);
    await assert.rejects(readPayops('OAK',request,null), {status:503, message:/只读数据库连接/});
    await assert.rejects(readPayopsWork(null), {status:503, message:/只读数据库连接/});
    process.env.PAYOPS_DATABASE_URL='postgresql://localhost/test';
    assert.equal(payopsConfigured(), true);
    await checkPayrollAccess(request,'OAK');
    await checkPayrollAccess(request,'SAV');
    assert.deepEqual(departmentCodes('SAV'),['SAV']);
    assert.deepEqual(departmentCodes('OAK'),['OAK','CA']);
    process.env.PAYOPS_OAK_DEPARTMENT='SAV';
    assert.throws(()=>departmentCodes('OAK'));
  } finally { process.env = before; }
});

test('weekly work reads only trips for the selected department, without a Vercel handoff', async t => {
  const before = process.env;
  process.env = { NODE_ENV:'production', VERCEL:'1', PAYOPS_DATABASE_URL:'postgresql://localhost/test' };
  const probe = t.mock.method(globalThis, 'fetch', async () => new Response());
  const departments: string[][] = [];
  const queries: string[] = [];
  t.mock.method(Pool.prototype, 'connect', async () => ({
    query: async (sql:string, args:unknown[]) => {
      queries.push(sql);
      if (sql === 'show transaction_read_only') return {rows:[{transaction_read_only:'on'}]};
      if (sql.includes('ops.departments')) {
        departments.push(args[0] as string[]);
        return {rowCount:1, rows:[{id:'1'}]};
      }
      return {rows:[]};
    },
    release: () => {}
  }));
  try {
    await assert.rejects(readPayopsWork('invalid'), {status:400});
    const empty = {periods:[],period:null,drivers:[],hasStandards:false};
    assert.deepEqual(await readPayopsWork(null), empty);
    assert.deepEqual(await runSavTransport(()=>readPayopsWork(null)), empty);
    assert.deepEqual(departments, [['OAK','CA'],['SAV']]);
    assert.equal(queries.filter(q=>q.includes('pay.trips')).length, 2);
    assert.equal(queries.filter(q=>q.includes('payroll_statements')).length, 0);
    assert.equal(queries.filter(q=>q==='begin isolation level repeatable read read only').length, 2);
    assert.equal(queries.filter(q=>q==='rollback').length, 2);
    assert.equal(probe.mock.callCount(), 0);
  } finally { process.env = before; }
});

test('payroll always requires protected access, even if the request claims to be for work', async t => {
  const before = process.env;
  const deployment = 'finance-test.vercel.app';
  const alias = 'finance.example.com';
  process.env = { NODE_ENV:'production', PAYOPS_DATABASE_URL:'postgresql://localhost/test',
    VERCEL:'1', VERCEL_URL:deployment, VERCEL_PROJECT_PRODUCTION_URL:alias };
  const request = (host:string) => new Request('https://' + host, {headers:{host, cookie:'private=test'}});
  const calls: string[] = [];
  let protectedSite = false;
  t.mock.method(globalThis, 'fetch', async (url:string, options:RequestInit) => {
    calls.push(url);
    assert.equal(options.method, 'HEAD');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers, undefined);
    return protectedSite ? Response.redirect('https://vercel.com/sso-api?test=1') : new Response();
  });
  try {
    for (const site of ['OAK','SAV'] as const) {
      protectedSite = false;
      await assert.rejects(readPayops(site, request(alias), null), (e:unknown) => e instanceof PayopsError &&
        e.status === 403 && e.workspace === `https://${deployment}/?module=${site.toLowerCase()}-transport&oakView=labor&payops=1`);
      const work = new Request('https://' + alias + '/?view=work', {headers:{host:alias}});
      await assert.rejects(readPayops(site, work, null), (e:unknown) => e instanceof PayopsError &&
        e.status === 403 && e.workspace === `https://${deployment}/?module=${site.toLowerCase()}-transport&oakView=labor&payops=1`);
      await assert.rejects(checkPayrollAccess(request(deployment), site), {status:403, workspace:undefined});
      protectedSite = true;
      await checkPayrollAccess(request(deployment), site);
      const path = site === 'OAK' ? 'oak-payops' : 'sav-transport/payops';
      assert.equal(calls.at(-1), `https://${deployment}/api/${path}?check=1`);
    }
    const count = calls.length;
    await assert.rejects(checkPayrollAccess(request('other.example.com'), 'SAV'), {status:403});
    assert.equal(calls.length, count);
  } finally { process.env = before; }
});
