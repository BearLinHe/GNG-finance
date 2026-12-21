import { NextResponse } from 'next/server';
import { transportSite } from '@/lib/transport-db';
import { readPayops, readPayrollPage } from '@/lib/payops-db';
import { readPayopsWork } from '@/lib/payops-work-db';
import { payopsConfigured, PayopsError } from '@/lib/payops-access';
import { payopsEligible } from '@/lib/payops';
import { readDriverAccounting } from '@/lib/oak-driver-accounting-db';
import { IncomeInputError } from '@/lib/oak-income-db';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin' };

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  if (params.get('check') === '1') {
    return NextResponse.json({ configured: payopsConfigured() }, { headers });
  }
  const work = params.get('view') === 'work';
  try {
    if (work) {
      if (params.has('preview')) throw new PayopsError('每周工单不支持工资试算');
      return NextResponse.json(await readPayopsWork(params.get('period')), { headers });
    }
    const id = params.get('preview');
    if (!id && params.get('view') === 'payroll') {
      return NextResponse.json(await readPayrollPage(transportSite(), request, params.get('period')), { headers });
    }
    const data = await readPayops(transportSite(), request, params.get('period'));
    if (id) {
      const sheet = data.statements.find(record => record.id === id);
      if (!sheet || !payopsEligible(sheet)) throw new PayopsError('仅可试算司机已确认且没有后续修改的工资单', 409);
      const range = new URLSearchParams({ dateFrom: sheet.dateFrom, dateTo: sheet.dateTo });
      const { profit } = await readDriverAccounting(range, { sheet, week: data.statements });
      data.preview = { id, profit };
    }
    return NextResponse.json(data, { headers });
  } catch (error) {
    const status = error instanceof PayopsError ? error.status : error instanceof IncomeInputError ? 409 : 502;
    const message = error instanceof PayopsError || error instanceof IncomeInputError ? error.message :
      work ? '读取每周工单或收入标准失败，请检查数据源和只读权限' : '工资核算读取失败，请检查数据源和只读权限';
    const workspace = error instanceof PayopsError ? error.workspace : undefined;
    return NextResponse.json({ error: message, workspace }, { status, headers });
  }
}
