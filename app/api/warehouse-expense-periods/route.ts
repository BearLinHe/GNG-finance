import { NextResponse } from "next/server";
import { listExpenseStandards, saveWarehousePeriod } from "@/lib/system-db";
import { previewWarehouseUpload, verifyFreightDraft } from "@/lib/warehouse-freight-review";
import type { FreightDraft } from "@/lib/warehouse-freight-preview";

export const dynamic = "force-dynamic";
const errorResponse = (err: unknown, status = 400) =>
  NextResponse.json({ error: err instanceof Error ? err.message : "读取仓库支出失败" }, { status });

export async function GET() {
  try {
    const standards = await listExpenseStandards({ category: "warehouse", standardKind: "monthly" });
    return NextResponse.json({ rows: standards.filter(s => s.account_code).map(s => ({
      code: s.account_code, amount: s.amount, rentOffsets:s.rentOffsets, start: s.period_start, end: s.period_end,
      freightTotalCents:s.freight_total_cents, pending:s.freight_pending, periodOnly:s.freight_period_only
    })) });
  } catch (err) { return errorResponse(err, 500); }
}

// Preview reads the source and posted balances but does not write to either.
export async function POST(request: Request) {
  try {
    const file = (await request.formData()).get("file");
    if (!file || typeof file === "string" || !/\.xlsx$/i.test(file.name)) throw new Error("请选择 .xlsx 格式的损益表");
    if (file.size > 4 * 1024 * 1024) throw new Error("文件超过 4 MB，请保留损益汇总表及三张运费明细，移除无关页后上传");
    return NextResponse.json(await previewWarehouseUpload(Buffer.from(await file.arrayBuffer()), file.name));
  } catch (err) { return errorResponse(err); }
}

export async function PUT(request: Request) {
  try {
    const body=await request.json();
    if(body.freight){
      const {draft,signature}=body.freight as {draft:FreightDraft;signature:string};
      verifyFreightDraft(draft,signature);
      await saveWarehousePeriod(draft.period,draft.rows.map(r=>({...r,previous:draft.previous[r.code]??null,previousRentOffsets:draft.previousRentOffsets})),draft.source,draft.groups);
      return NextResponse.json({saved:true});
    }
    const { period, changes, source } = body;
    await saveWarehousePeriod(period, changes, typeof source === "string" && source ? source.slice(0, 200) : "手工录入");
    return NextResponse.json({ saved: true });
  } catch (err) { return errorResponse(err); }
}
