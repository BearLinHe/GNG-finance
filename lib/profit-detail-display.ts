export const sourceInvoiceStatusLabels: Record<string, string> = {
  draft: "草稿",
  issued: "已开票",
  audited: "已审核",
  approved: "已审核",
  paid: "已支付",
  void: "作废"
};

export const sourceInvoiceTypeLabels: Record<string, string> = {
  unload: "拆柜",
  direct_delivery: "直送",
  storage: "仓储",
  penalty: "负数账单"
};

export const receivableStatusLabels: Record<string, string> = {
  open: "未结清",
  partial: "部分核销",
  closed: "已结清"
};

export function formatDate(value: string | null) {
  if (!value) return "-";
  const datePart = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (datePart) {
    return `${datePart[2]}/${datePart[3]}`;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);
  return date.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", timeZone: "UTC" });
}
