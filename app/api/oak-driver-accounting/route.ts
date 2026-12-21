import { NextResponse } from 'next/server';
import { DriverHandoffRequired } from '@/lib/oak-driver-accounting';
import { readDriverAccounting, saveDriverTimeline } from '@/lib/oak-driver-accounting-db';
import { IncomeInputError, readIncomeBody } from '@/lib/oak-income-db';
import { transportSite } from '@/lib/transport-db';
import { PayopsError } from '@/lib/payops-access';

export const dynamic = 'force-dynamic';

function failure(error: unknown) {
  if (error instanceof DriverHandoffRequired) {
    return NextResponse.json({ error: error.message, conflicts: error.conflicts }, { status: 409, headers: { 'Cache-Control':'private, no-store' } });
  }
  if (error instanceof PayopsError) return NextResponse.json({ error: error.message }, { status: error.status });
  const invalid = error instanceof IncomeInputError;
  if (!invalid) console.error(transportSite(), 'driver accounting request failed', error instanceof Error ? error.message : error);
  return NextResponse.json({ error: invalid ? error.message : '司机盈亏读取或保存失败' }, { status: invalid ? 400 : 500 });
}

export async function GET(request: Request) {
  try {
    const data = await readDriverAccounting(new URL(request.url).searchParams, undefined, request);
    return NextResponse.json(data, { headers: { 'Cache-Control':'private, no-store', 'Cross-Origin-Resource-Policy':'same-origin' } });
  }
  catch (error) { return failure(error); }
}

export async function PUT(request: Request) {
  try { return NextResponse.json(await saveDriverTimeline(await readIncomeBody(request))); }
  catch (error) { return failure(error); }
}
