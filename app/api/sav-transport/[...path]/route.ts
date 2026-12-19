import { NextResponse } from 'next/server';
import { runSavTransport } from '@/lib/transport-db';
import { IncomeInputError, readIncomeBody } from '@/lib/oak-income-db';
import { registerSavVehicle } from '@/lib/sav-transport-fleet';
import { PayopsError } from '@/lib/payops-access';
import * as drivers from '../../oak-driver-accounting/route';
import * as activities from '../../oak-driver-activities/route';
import * as imports from '../../oak-driver-imports/route';
import * as batch from '../../oak-driver-imports/[id]/route';
import * as locations from '../../oak-driver-locations/route';
import * as income from '../../oak-vehicle-income/route';
import * as amounts from '../../oak-vehicle-amounts/route';
import * as payroll from '../../oak-payroll-imports/route';
import * as payops from '../../oak-payops/route';
import * as work from '../../oak-payops-work/route';
import * as payrollActivity from '../../oak-payroll-activity/route';
import * as incomeImports from '../../oak-income-imports/route';
import * as rules from '../../oak-income-rules/route';
import * as rule from '../../oak-income-rules/[id]/route';
import * as review from '../../oak-task-income/[id]/route';
import * as jobs from '../../oak-transport-jobs/[id]/route';
import * as settlements from '../../oak-settlements/route';
import * as settlement from '../../oak-settlements/[id]/route';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function addVehicle(request: Request) {
  try {
    return NextResponse.json(await registerSavVehicle(await readIncomeBody(request)));
  } catch (error) {
    if (error instanceof PayopsError) return NextResponse.json({ error: error.message }, { status: error.status });
    const invalid = error instanceof IncomeInputError;
    return NextResponse.json({error: invalid ? error.message : '登记车辆失败'}, {status: invalid ? 400 : 500});
  }
}

type Handler = (request: Request, context: {params:{id:string}}) => Promise<Response>;
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
// Only expose transport handlers; never forward arbitrary API paths or fall back to OAK.
const routes = new Map<string, Partial<Record<Method, Handler>>>([
  ['driver-accounting', drivers], ['vehicles', { POST: addVehicle }],
  ['driver-activities', activities], ['driver-imports', imports], ['driver-imports/:id', batch],
  ['driver-locations', locations], ['vehicle-income', income], ['vehicle-amounts', amounts],
  ['payroll-imports', payroll], ['payroll-activity', payrollActivity], ['income-imports', incomeImports],
  ['payops', payops], ['payops-work', work],
  ['income-rules', rules], ['income-rules/:id', rule], ['task-income/:id', review],
  ['transport-jobs/:id', jobs], ['settlements', settlements], ['settlements/:id', settlement],
]);

async function handle(request: Request, {params:{path}}: {params:{path:string[]}}) {
  const [resource,id] = path;
  const handlers = path.length === 1 ? routes.get(resource)
    : path.length === 2 && /^[1-9]\d{0,14}$/.test(id) ? routes.get(resource + '/:id') : undefined;
  if (!handlers) return NextResponse.json({error:'无效的运输部路径'}, {status:404});
  const handler = handlers[request.method as Method];
  if (!handler) return NextResponse.json({error:'不支持此操作'}, {status:405});
  return runSavTransport(() => handler(request,{params:{id}}));
}

export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
