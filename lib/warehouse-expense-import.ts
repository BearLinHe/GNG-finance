import ExcelJS from "exceljs";
import { restoreWorkbookCachedZeros } from "./oak-workbook-cache";
import { readFreightCharges } from "./warehouse-freight-workbook";
import { accountingPeriod, accountTotal, leafAccounts, oakRentCode, rentIncomeAccounts, validateAccountRows, validatePeriod, warehouseAccounts, type AccountAmount, type WarehousePreview } from "./warehouse-accounts";

function readReportPeriod(sheet: ExcelJS.Worksheet, header: number, reportYear?: number, reportMonth?: number) {
  const datePart = String.raw`(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})日?`;
  const range = new RegExp(`^核算期间[:：]?${datePart}(?:至|到|[-~～–—])${datePart}$`);
  for (let n = 1; n <= header; n++) {
    const row = sheet.getRow(n);
    const cells: string[] = [];
    row.eachCell(cell => {
      if (cell.value != null && (!cell.isMerged || cell.master === cell)) cells.push(cell.text.trim().replace(/\s+/g, ""));
    });
    const i = cells.findIndex(v => v.startsWith("核算期间"));
    if (i < 0) continue;
    const label = /^核算期间[:：]?$/.test(cells[i]) ? cells[i] + (cells[i+1] || "") : cells[i];
    const m = range.exec(label);
    if (!m) throw new Error("无法识别表中的核算期间，请核对起止日期");
    const startMonth = Number(m[2]), endMonth = Number(m[5]), crossesYear = Number(startMonth > endMonth);
    const endYear = m[4] ? Number(m[4]) : m[1] ? Number(m[1]) + crossesYear : reportYear;
    if (!endYear) throw new Error("核算期间缺少年份，请在表头或文件名标明账期年月");
    const startYear = m[1] ? Number(m[1]) : endYear - crossesYear;
    const iso = (year: number, month: string, day: string) => `${year}-${month.padStart(2,"0")}-${day.padStart(2,"0")}`;
    const period = { start: iso(startYear,m[2],m[3]), end: iso(endYear,m[5],m[6]) };
    validatePeriod(period);
    return period;
  }
  return reportYear && reportMonth ? accountingPeriod(reportYear, reportMonth) : null;
}

function amountOf(cell: ExcelJS.Cell) {
  const raw = cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw.trim()))
    return Number(raw.trim().replace(/[$,]/g, ""));
  throw new Error(`${cell.address} 金额为空或无效；公式请先在 Excel 中重新计算并保存`);
}

function gotionStorageIncome(workbook:ExcelJS.Workbook, otherTotal:number) {
  const normalize=(v:string)=>v.normalize("NFKC").replace(/\s+/g,"").toUpperCase();
  const sheet=workbook.worksheets.find(s=>normalize(s.name)==="仓储收入-其他");
  if(!sheet)throw new Error("缺少「仓储收入-其他」明细页，无法核对 Gotion 金额");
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
  const candidates: { sheet: ExcelJS.Worksheet; header: number; codeCol: number; amountCol: number }[] = [];
  for (const sheet of workbook.worksheets) {
    for (let n = 1; n <= Math.min(20, sheet.rowCount); n++) {
      const row = sheet.getRow(n);
      let codeCol = 0;
      const amounts: number[] = [];
      row.eachCell((cell, col) => {
        if (cell.isMerged && cell.master !== cell || cell.value == null) return;
        const label = cell.text.trim();
        if (label === "科目编码") codeCol = col;
        if (/^(?:(?:[1-9]|1[0-2])\s*月|金额(?:\s*[（(]?USD[）)]?)?)$/i.test(label)) amounts.push(col);
      });
      if (!codeCol) continue;
      if (amounts.length > 1) throw new Error(`“${sheet.name}”有多个金额列，请上传单个周期的损益表`);
      if (amounts.length) candidates.push({ sheet, header: n, codeCol, amountCol: amounts[0] });
      break;
    }
  }
  if (candidates.length !== 1) throw new Error(candidates.length ? "找到多张损益汇总表，请每次只上传一张" : "未找到包含「科目编码」和「金额」或月份列的损益表");
  const { sheet, header, codeCol, amountCol } = candidates[0];
  await restoreWorkbookCachedZeros(workbook, buffer);
  const values = new Map<string, number>();
  sheet.eachRow((row, n) => {
    if (n <= header) return;
    const codeCell = row.getCell(codeCol);
    if (codeCell.value == null || (codeCell.isMerged && codeCell.master !== codeCell)) return;
    const code = codeCell.text.trim();
    const offset=code===rentIncomeAccounts.rentIncome||code===rentIncomeAccounts.otherStorageIncome;
    if (!offset&&!/^107\.[23](?:\.|$)/.test(code)) return;
    if (!offset&&!warehouseAccounts.some(a => a.code === code)) throw new Error(`第 ${n} 行有未配置的支出科目 ${code}`);
    if (values.has(code)) throw new Error(`第 ${n} 行科目重复：${code}`);
    values.set(code, amountOf(row.getCell(amountCol)));
  });
  const rows:AccountAmount[] = leafAccounts.filter(a => values.has(a.code)).map(a => ({ code: a.code, amount: values.get(a.code)! }));
  const rent=rows.find(r=>r.code===oakRentCode);
  if(rent){
    const rentIncome=values.get(rentIncomeAccounts.rentIncome),otherStorageIncome=values.get(rentIncomeAccounts.otherStorageIncome);
    if(rentIncome===undefined||otherStorageIncome===undefined)throw new Error("仓库租金缺少当期仓租收入（107.1.3）或仓储收入-其他（107.1.4.2）；无收入请在原表明确填写 0");
    rent.rentOffsets={rentIncome,gotionStorageIncome:gotionStorageIncome(workbook,otherStorageIncome)};
  }
  validateAccountRows(rows);
  for (const { code, name, leaf } of warehouseAccounts) {
    if (leaf || !values.has(code)) continue;
    const missing = leafAccounts.find(a => a.code.startsWith(code + ".") && !values.has(a.code));
    if (missing) throw new Error(`${name}缺少末级明细 ${missing.code}，不能按合计数入账`);
    if (Math.round(values.get(code)! * 100) !== Math.round(accountTotal(code, rows) * 100))
      throw new Error(`${code} ${name}与明细金额之和不一致`);
  }
  const monthLabel = sheet.getCell(header, amountCol).text.trim();
  const title = [sheet.name, sheet.getCell("A1").text, filename].join(" ");
  const match = title.match(/(20\d{2})\s*(?:年|[-_. ])?\s*(1[0-2]|0?[1-9])\s*月/);
  if (match && monthLabel.endsWith("月") && parseInt(monthLabel) !== Number(match[2]))
    throw new Error("金额列的月份与损益表标题不一致，请核对后再导入");
  const period=readReportPeriod(sheet, header, match ? Number(match[1]) : undefined, match ? Number(match[2]) : undefined);
  return { sheet:sheet.name,rows,period,freightInput:readFreightCharges(workbook,period,rows) };
}
