import { NextResponse } from 'next/server';
import { IncomeInputError, readIncomeBody } from '@/lib/oak-income-db';
import { PayopsError } from '@/lib/payops-access';
import { changeWorkIncome } from '@/lib/payops-work-db';

export const dynamic = 'force-dynamic';

async function save(request: Request, confirm: boolean) {
  try {
    if (!request.headers.get('content-type')?.startsWith('application/json') ||
      request.headers.get('sec-fetch-site') === 'cross-site') throw new IncomeInputError('请求来源或格式无效');
    return NextResponse.json(await changeWorkIncome(await readIncomeBody(request), confirm));
  } catch (error) {
    const known = error instanceof PayopsError || error instanceof IncomeInputError;
    return NextResponse.json({ error: known ? error.message : '保存工单收入失败，请刷新后重试' },
      { status: error instanceof PayopsError ? error.status : known ? 400 : 500 });
  }
}

export const PUT = (request: Request) => save(request, false);
export const POST = (request: Request) => save(request, true);
