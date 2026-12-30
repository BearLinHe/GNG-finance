import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { driverProfit, driverDirectory, payopsDriverDirectory, type DriverTimeline } from '../lib/oak-driver-accounting';
import { payopsAmount, payopsEligible, payopsTotal, workWeekWages, incomeAfterWages, type PayopsStatement } from '../lib/payops';
import { weeklyDriverWork } from '../lib/payops-work';
import { identifyPayrollDevice, payrollCookie } from '../lib/payroll-device';
import { departmentCodes, readConfirmedPayroll, readPayops, readPayrollPage, readPayopsDrivers } from '../lib/payops-db';
import { checkPayrollAccess, payopsConfigured } from '../lib/payops-access';
import { readDriverWorkScope, readPayopsWork } from '../lib/payops-work-db';
import { runSavTransport, transportSite } from '../lib/transport-db';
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

test('PayOps uses current confirmed amounts, including edits, but not drafts or mismatched sheets', () => {
  assert.equal(payopsAmount(sheet),158.03);
  assert.equal(payopsTotal([0.1,0.2]),0.3);
  for (const status of ['DRAFT','VERIFIED','REVIEWED'] as const) assert.equal(payopsEligible({...sheet,status}),false);
  assert.equal(payopsEligible({...sheet,changed:true}),true);
  assert.equal(driverProfit(input).labor.amount,158.03);
  const edited = driverProfit({...input,payops:{...sheet,changed:true,base:2730,amount:2730}});
  assert.equal(edited.labor.amount,2730);
  assert.equal(edited.labor.pending.length,0);
  assert.match(edited.labor.sources[0].label,/核对后有修改/);
  assert.equal(driverProfit({...input,postedDriverId:'different'}).labor.amount,null);
  for (const override of [{name:'Other'},{dateFrom:'2026-12-04'}]) {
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

test('only current PayOps names are selectable; old vehicle aliases can still identify history', () => {
  const roster = [{driverId:'4',name:'David Gao'}, {driverId:'5',name:'0608'}];
  const oak = payopsDriverDirectory([vehicle], roster, 'OAK', new Set(['4']));
  assert.equal(oak.defaultKey, 'davidgao');
  assert.equal(payopsDriverDirectory([vehicle], roster, 'OAK', new Set(['5'])).defaultKey, 'payops:5');
  assert.equal(oak.driverIds.get('davidgao'), '4');
  assert.equal(oak.keyFor('David高'), oak.defaultKey);
  assert.deepEqual(oak.drivers, [{key:'payops:5',name:'0608'}, {key:'davidgao',name:'David Gao'}]);
  assert.equal(oak.keyFor('0608'), null);
  assert.equal(oak.keyFor('payops:5'), null);
  assert.equal(oak.keyFor(vehicle.driverName), 'testdriver');
  const empty = payopsDriverDirectory([vehicle], [], 'OAK');
  assert.deepEqual(empty.drivers, []);
  assert.equal(empty.defaultKey, '');
  const sav = payopsDriverDirectory([vehicle], [{driverId:'7',name:'Marco'}], 'SAV');
  assert.deepEqual(sav.drivers, [{key:'marco',name:'Marco'}]);
  assert.equal(sav.defaultKey, 'marco');
});

test('different PayOps people with the same name or alias do not share ledger entries', () => {
  const directory = payopsDriverDirectory([], [
    {driverId:'1',name:'Marco'}, {driverId:'2',name:'Marco'}, {driverId:'3',name:'肖雪冬'}
  ], 'OAK');
  assert.deepEqual(new Set(directory.drivers.map(d=>d.key)), new Set(['payops:1','payops:2','payops:3']));
  assert.equal(new Set(directory.drivers.map(d=>d.name)).size, 3);
  assert.ok(!directory.drivers.some(d=>d.key===directory.keyFor('Marco')));
});

test('driver roster uses the current department in read-only mode, without trips or payroll', async t => {
  const before = process.env;
  process.env = { NODE_ENV:'test', PAYOPS_DATABASE_URL:'postgresql://localhost/test' };
  const queries: string[] = [];
  let fail = false;
  t.mock.method(Pool.prototype, 'connect', async () => ({
    query: async (sql:string, args:unknown[]) => {
      queries.push(sql);
      if (sql === 'show transaction_read_only') return {rows:[{transaction_read_only:'on'}]};
      if (sql.includes('ops.departments')) {
        const id = (args[0] as string[]).includes('SAV') ? '12' : '11';
        return {rowCount:1,rows:[{id}]};
      }
      if (sql.includes('from ops.drivers')) {
        if (fail) throw new Error('private connection details');
        return {rows:[{driverId:args[0], name:args[0]==='12'?'Sav Driver':'Oak Driver'}]};
      }
      return {rows:[]};
    }, release: () => {}
  }));
  try {
    const read = () => readPayopsDrivers(transportSite());
    const [oak,sav] = await Promise.all([read(),runSavTransport(read)]);
    assert.deepEqual(oak, [{driverId:'11',name:'Oak Driver'}]);
    assert.deepEqual(sav, [{driverId:'12',name:'Sav Driver'}]);
    fail = true;
    await assert.rejects(runSavTransport(read), {status:503, message:'SAV 的 PayOps 司机名单读取失败，请重试'});
    assert.equal(queries.filter(q=>q.includes("department_id=$1 and status='ACTIVE'")).length, 3);
    assert.equal(queries.filter(q=>q.includes('pay.')).length, 0);
    assert.equal(queries.filter(q=>q==='begin isolation level repeatable read read only').length, 3);
    assert.equal(queries.filter(q=>q==='rollback').length, 3);
  } finally { process.env = before; }
});

test('driver P&L follows department work weeks and never loads an unrelated week for a custom range', async t => {
  const before = process.env;
  process.env = { NODE_ENV:'test', PAYOPS_DATABASE_URL:'postgresql://localhost/test' };
  const previous = {dateFrom:'2026-11-28',dateTo:'2026-12-04'};
  const requests: unknown[][] = [];
  t.mock.method(Pool.prototype, 'connect', async () => ({
    query: async (sql:string, args:unknown[]) => {
      if (sql === 'show transaction_read_only') return {rows:[{transaction_read_only:'on'}]};
      if (sql.includes('ops.departments')) return {rowCount:1, rows:[{id:(args[0] as string[])[0]}]};
      if (sql.includes('order by week_start desc')) return {rows:[range,previous]};
      if (sql.includes('truck_snapshot')) {
        requests.push(args);
        return {rows:[{driverId:'5'}]};
      }
      return {rows:[]};
    }, release: () => {}
  }));
  try {
    const latest = await readDriverWorkScope();
    assert.deepEqual(latest.periods[0],range);
    assert.equal(latest.legs.length,1);
    await runSavTransport(()=>readDriverWorkScope(previous));
    const custom = await readDriverWorkScope({...range,dateTo:'2026-12-10'});
    assert.deepEqual(custom.legs,[]);
    assert.deepEqual(requests,[['OAK',range.dateFrom,range.dateTo],['SAV',previous.dateFrom,previous.dateTo]]);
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
      await assert.rejects(readPayops(site, request(alias), null), {status:403});
      const work = new Request('https://' + alias + '/?view=work', {headers:{host:alias}});
      await assert.rejects(readPayops(site, work, null), {status:403});
      await assert.rejects(checkPayrollAccess(request(deployment), site), {status:403});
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

test('production payroll is limited to approved browser cookies and does not redirect to a deployment', async t => {
  const before = process.env;
  process.env = {NODE_ENV:'production', VERCEL:'1', VERCEL_ENV:'production', SYSTEM_DATABASE_URL:'postgresql://localhost/test'};
  const host = 'gng-finance.vercel.app';
  const request = (token='',site='same-origin') => new Request('https://'+host+'/api/payroll-device', {
    method:'POST',headers:{host,origin:'https://'+host,'sec-fetch-site':site,cookie:payrollCookie+'='+token}
  });
  const allowed = new Set<string>();
  const probe = t.mock.method(globalThis,'fetch',async()=>new Response());
  t.mock.method(Pool.prototype,'connect',async()=>({
    query:async(sql:string,args:string[])=>{
      if (sql.startsWith('set statement_timeout')) return {};
      assert.match(sql,/select 1 from public.finance_payroll_devices/);
      assert.match(sql,/expires_at>now\(\)/);
      return {rowCount:allowed.has(args[0])?1:0};
    },release:()=>{}
  }));
  try {
    assert.equal(identifyPayrollDevice(request('','cross-site')),null);
    const device = identifyPayrollDevice(request())!;
    assert.match(device.id,/^[0-9a-f]{32}$/);
    assert.deepEqual(identifyPayrollDevice(request(device.token)),device);
    await assert.rejects(checkPayrollAccess(request(device.token),'OAK'),{status:403});
    allowed.add(device.id);
    await checkPayrollAccess(request(device.token),'OAK');
    await checkPayrollAccess(request(device.token),'SAV');
    await assert.rejects(checkPayrollAccess(request(device.id),'OAK'),{status:403});
    await assert.rejects(checkPayrollAccess(request(device.token,'cross-site'),'OAK'),{status:403});
    await assert.rejects(checkPayrollAccess(request(identifyPayrollDevice(request())!.token),'SAV'),{status:403});
    allowed.clear();
    await assert.rejects(checkPayrollAccess(request(device.token),'OAK'),{status:403});
    assert.equal(probe.mock.callCount(),0);
  } finally {process.env=before;}
});

test('weekly work compares exact driver wages once, with no cross-week or shared-truck substitution',()=>{
  const other = {...sheet,driverId:'3',amount:0};
  const wages = workWeekWages(range,[sheet,other,{...sheet,dateTo:'2026-12-12'}]);
  assert.equal(wages.get('3')?.amount,0);
  assert.equal(wages.get(sheet.driverId)?.amount,158.03);
  assert.equal(workWeekWages(range,[sheet,sheet]).get(sheet.driverId),null);
  const [work] = weeklyDriverWork([{id:'11',driverId:sheet.driverId,name:sheet.name,date:range.dateFrom,
    truck:sheet.trucks,operation:'CNTRPU',label:'提柜',reference:'ABCU1234567',from:'PORT',to:'HW',miles:20,deferred:false}],
    'OAK',[{id:1,workLabel:'提柜',name:'提柜',amount:250,billingBasis:'segment',active:true,fromLocation:null,
      toLocation:null,validFrom:null,validTo:null}],[]);
  assert.equal(incomeAfterWages(work,wages.get(work.id)),91.97);
  assert.equal(incomeAfterWages(work,other),null);
  assert.equal(incomeAfterWages(work,undefined),null);
  assert.equal(incomeAfterWages({...work,postingExempt:'无需核算'},sheet),null);
  assert.equal(incomeAfterWages({...work,income:{...work.income,pendingCount:1}},sheet),null);
  assert.equal(work.income.amount,250);
});

test('the payroll tab reads source statements without local approval; an open alias gets only weekly counts', async t => {
  const before = process.env;
  const deployment = 'finance-test.vercel.app', alias = 'finance.example.com';
  process.env = { NODE_ENV:'production', VERCEL:'1', VERCEL_URL:deployment,
    VERCEL_PROJECT_PRODUCTION_URL:alias, PAYOPS_DATABASE_URL:'postgresql://localhost/test' };
  const request = (host:string) => new Request('https://' + host, {headers:{host}});
  t.mock.method(globalThis, 'fetch', async (url:string) => new URL(url).host === deployment
    ? Response.redirect('https://vercel.com/sso-api?test=1') : new Response());
  const weeks = [{...range, DRAFT:1, REVIEWED:0, VERIFIED:0, DONE:1}];
  const queries:string[] = [];
  const departments:string[] = [];
  let extra = 9;
  t.mock.method(Pool.prototype, 'connect', async () => ({
    query: async (sql:string, args:unknown[]) => {
      queries.push(sql);
      if (sql === 'show transaction_read_only') return {rows:[{transaction_read_only:'on'}]};
      if (sql.includes('ops.departments')) {
        const code = (args[0] as string[])[0];
        return {rowCount:1,rows:[{id:code,code}]};
      }
      if (sql.includes('pay.payroll_statements')) {
        assert.match(sql,/d\.department_id=\$1/);
        departments.push(args[0] as string);
        if (sql.includes('count(*)')) {
          assert.doesNotMatch(sql,/full_name|total_|trucks|s\.id/);
          return {rows:weeks};
        }
        if (sql.includes('select distinct')) return {rows:[range]};
        assert.deepEqual(args.slice(1),[range.dateFrom,range.dateTo]);
        return {rows:[{...sheet,extra,changed:extra!==9},{...sheet,id:'3',driverId:'4',status:'DRAFT'}]};
      }
      return {rows:[]};
    },release:()=>{}
  }));
  try {
    for (const site of ['OAK','SAV'] as const) {
      const progress = await readPayrollPage(site,request(alias),null);
      assert.deepEqual(progress, {weeks});
      assert.deepEqual(departments.splice(0),[site]);
      for (extra of [9,11]) {
        const page = await readPayrollPage(site, request(deployment),range.dateFrom);
        assert.ok('statements' in page);
        assert.equal(page.statements[0].amount,extra===9 ? 158.03 : 160.03);
        assert.deepEqual(page.statements.map(s=>s.status),['DONE','DRAFT']);
        assert.deepEqual(departments.splice(0),[site,site]);
      }
      assert.deepEqual(await readConfirmedPayroll(site,request(alias),range),[]);
      assert.deepEqual(departments,[]);
      const wages = await readConfirmedPayroll(site,request(deployment),range);
      assert.deepEqual(wages.map(w => w.driverId),[sheet.driverId]);
      assert.equal(wages[0].changed,true);
      assert.equal(driverProfit({...input,site,payops:wages[0]}).labor.amount,160.03);
      assert.deepEqual(await readConfirmedPayroll(site,request(deployment),{...range,dateTo:'2026-12-10'}),[]);
      assert.deepEqual(departments.splice(0),[site,site,site,site]);
    }
    assert.equal(queries.filter(q=>q==='begin isolation level repeatable read read only').length,10);
    assert.equal(queries.filter(q=>q==='rollback').length,10);
    assert.ok(queries.every(q=>!/(insert|update|delete|commit)\b/i.test(q)));
  } finally { process.env = before; }
});
