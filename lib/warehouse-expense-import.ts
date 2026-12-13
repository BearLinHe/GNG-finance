import ExcelJS from "exceljs";
import { restoreWorkbookCachedZeros } from "./oak-workbook-cache";
import { readFreightCharges } from "./warehouse-freight-workbook";
import { accountTotal, leafAccounts, oakRentCode, rentIncomeAccounts, validateAccountRows, warehouseAccounts, type AccountAmount, type WarehousePreview } from "./warehouse-accounts";
import {readReportPeriod,excelKey,cellText,reportHeader} from "./warehouse-excel";
import { absentFromLegacy, oakLegacyCode, reconcileLegacyLtl } from "./oak-legacy-accounts";

function amountOf(cell: ExcelJS.Cell) {
  const raw = cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw.trim()))
    return Number(raw.trim().replace(/[$,]/g, ""));
  throw new Error(`${cell.address} 金额为空或无效；公式请先在 Excel 中重新计算并保存`);
}

function gotionStorageIncome(workbook:ExcelJS.Workbook, otherTotal:number, legacy:boolean) {
  const normalize=(v:string)=>v.normalize("NFKC").replace(/\s+/g,"").toUpperCase();
  const name=legacy?"仓储收入":"仓储收入-其他";
  const sheet=workbook.worksheets.find(s=>normalize(s.name)===name);
  if(!sheet)throw new Error("缺少「"+name+"」明细页，无法核对 Gotion 金额");
  type Block={row:number;dept:number;customer:number;invoice:number;amount:number;receipts:boolean;pricing:boolean};
  const blocks:Block[]=[];
  sheet.eachRow((r,row)=>{
    const cells=new Map<string,number>();
    r.eachCell((c,col)=>{if(!c.isMerged)cells.set(normalize(c.text),col);});
    const dept=cells.get("部门"),customer=cells.get("客户"),invoice=cells.get("INVOICE#"),amount=cells.get("INVC金额")??cells.get("INVOICE金额");
    if(dept&&customer&&invoice&&amount)blocks.push({row,dept,customer,invoice,amount,
      receipts:cells.has("支票金额"),pricing:cells.has("送仓地点")||cells.has("底价金额")});
  });
  // The same sheet also contains delivery pricing tables. Only read the invoice register.
  const registers=blocks.filter(b=>b.receipts||(!blocks.some(x=>x.receipts)&&!b.pricing));
  if(!registers.length)throw new Error("无法识别「仓储收入-其他」的客户开票明细");
  let cents=0,oakInvoices=0;
  const invoices=new Set<string>();
  for(const b of registers){
    const end=blocks[blocks.indexOf(b)+1]?.row??sheet.rowCount+1;
    for(let i=b.row+1;i<end;i++){
      const r=sheet.getRow(i),dept=normalize(r.getCell(b.dept).text),customer=normalize(r.getCell(b.customer).text);
      const invoice=normalize(r.getCell(b.invoice).text);
      if(customer==="GOTION"&&!dept)throw new Error(`仓储收入-其他第 ${i} 行 Gotion 缺少部门`);
      if(dept!=="OAK")continue;
      if(!customer&&invoice)throw new Error(`仓储收入-其他第 ${i} 行缺少客户`);
      if(invoice&&customer)oakInvoices++;
      if(customer!=="GOTION")continue;
      if(!invoice||invoices.has(invoice))throw new Error(`仓储收入-其他第 ${i} 行 Gotion 账单号为空或重复`);
      invoices.add(invoice);
      const amount=amountOf(r.getCell(b.amount));
      if(Math.round(amount*100)/100!==amount)throw new Error(`Gotion 账单 ${invoice} 金额超过两位小数`);
      cents+=Math.round(amount*100);
    }
  }
  if(!oakInvoices&&otherTotal!==0)throw new Error("仓储收入-其他有金额但缺少 OAK 开票明细，无法确认 Gotion 抵扣");
  return cents/100;
}

export async function parseWarehouseWorkbook(buffer: Buffer, filename: string): Promise<WarehousePreview & {freightInput:ReturnType<typeof readFreightCharges>}> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer, { ignoreNodes: ["drawing", "picture", "extLst"] });
  const candidates = workbook.worksheets.flatMap(s=>reportHeader(s)??[]);
  if (candidates.length !== 1) throw new Error(candidates.length ? "找到多张损益汇总表，请每次只上传一张" : "未找到包含「科目编码」和「金额」或月份列的损益表");
  const { sheet, header, codeCol, labelCol, amountCol } = candidates[0];
  const titles=[sheet.name,cellText(sheet.getCell("A1"))].map(excelKey);
  if(titles.some(v=>v.includes("SAV仓库损益表")))
    throw new Error("这是 SAV 仓库损益表，请在 SAV 仓库支出中导入");
  await restoreWorkbookCachedZeros(workbook, buffer);
  const values = new Map<string, number>();
  const cells = new Map<string, ExcelJS.Cell>();
  const seen = new Set<string>(), notes:string[]=[];
  let chart: string | undefined;
  sheet.eachRow((row, n) => {
    if (n <= header) return;
    const codeCell = row.getCell(codeCol);
    if (codeCell.value == null || (codeCell.isMerged && codeCell.master !== codeCell)) return;
    const original = excelKey(cellText(codeCell));
    const offset=["106.1.3","106.1.4",rentIncomeAccounts.rentIncome,rentIncomeAccounts.otherStorageIncome].includes(original);
    if (!offset&&!/^10[67]\.[23](?:\.|$)/.test(original)) return;
    chart ??= original.slice(0,3);
    if (!original.startsWith(chart+".")) throw new Error("OAK 损益表同时包含 106 和 107 科目，请核对版本");
    if (seen.has(original)) throw new Error(`第 ${n} 行科目重复：${original}`);
    seen.add(original);
    const cell=row.getCell(amountCol);
    let code=original;
    if(chart==="106"){
      if(!labelCol||!titles.some(v=>v.includes("OAK仓库损益表")))throw new Error("旧版 106 科目需要 OAK 仓库损益表标题及科目明细列");
      const mapped=oakLegacyCode(original,cellText(row.getCell(labelCol)),amountOf(cell));
      if(!mapped)return;
      code=mapped;
    }
    if (!offset&&!warehouseAccounts.some(a => a.code === code)) throw new Error(`第 ${n} 行有未配置的支出科目 ${code}`);
    if (values.has(code)) throw new Error(`第 ${n} 行科目重复：${code}`);
    cells.set(code,cell);
    values.set(code, amountOf(cell));
  });
  const legacy=chart==="106";
  const rows:AccountAmount[] = leafAccounts.filter(a => values.has(a.code)).map(a => ({ code: a.code, amount: values.get(a.code)! }));
  if(legacy){
    notes.push("旧版 OAK 106 科目已按名称和编码对应到 107 科目。");
    reconcileLegacyLtl(cells,values,rows,notes);
  }
  const rent=rows.find(r=>r.code===oakRentCode);
  if(rent){
    const rentIncome=values.get(rentIncomeAccounts.rentIncome),otherStorageIncome=values.get(rentIncomeAccounts.otherStorageIncome);
    if(rentIncome===undefined||otherStorageIncome===undefined)throw new Error("仓库租金缺少当期仓租收入（107.1.3）或仓储收入-其他（107.1.4.2）；无收入请在原表明确填写 0");
    rent.rentOffsets={rentIncome,gotionStorageIncome:gotionStorageIncome(workbook,otherStorageIncome,legacy)};
  }
  validateAccountRows(rows);
  for (const { code, name, leaf } of warehouseAccounts) {
    if (leaf || !values.has(code)) continue;
    const missing = leafAccounts.find(a => a.code.startsWith(code + ".") && !values.has(a.code) && !(legacy&&absentFromLegacy.has(a.code)));
    if (missing) throw new Error(`${name}缺少末级明细 ${missing.code}，不能按合计数入账`);
    if (Math.round(values.get(code)! * 100) !== Math.round(accountTotal(code, rows) * 100))
      throw new Error(`${code} ${name}与明细金额之和不一致`);
  }
  const monthLabel = excelKey(cellText(sheet.getCell(header, amountCol)));
  const title = [sheet.name, cellText(sheet.getCell("A1")), filename].join(" ").normalize("NFKC");
  const match = title.match(/(20\d{2})\s*(?:年|[-_. ])?\s*(1[0-2]|0?[1-9])\s*月/);
  if (match && monthLabel.endsWith("月") && parseInt(monthLabel) !== Number(match[2]))
    throw new Error("金额列的月份与损益表标题不一致，请核对后再导入");
  const period=readReportPeriod(sheet, header, match ? Number(match[1]) : undefined, match ? Number(match[2]) : undefined);
  const freightInput=readFreightCharges(workbook,period,rows,notes);
  return { sheet:sheet.name,rows,period,freightInput,...(notes.length?{notes}:{}) };
}
