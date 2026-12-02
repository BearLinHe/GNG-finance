import { NextResponse } from "next/server";
import { deleteExpenseStandard, saveExpenseStandard } from "@/lib/system-db";
import { periodExpenseInput } from "@/lib/period-expense-input";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: { id: string } }) {
  try {
    const id = Number(context.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("支出记录无效");
    return NextResponse.json({ standard: await saveExpenseStandard({ ...periodExpenseInput(await request.json()), id }) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "修改失败" }, { status: 400 });
  }
}

export async function DELETE(_request: Request, context: { params: { id: string } }) {
  try {
    const id = await deleteExpenseStandard(Number(context.params.id));
    if (!id) throw new Error("支出记录不存在");
    return NextResponse.json({ id });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "删除失败" }, { status: 400 });
  }
}
