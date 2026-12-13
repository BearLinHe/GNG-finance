import ExcelJS from "exceljs";
import {accountingPeriod,validatePeriod} from "./warehouse-accounts";

export const cellValue=(c:ExcelJS.Cell)=>c.type===ExcelJS.ValueType.Formula?c.result:c.value;
export function cellText(c:ExcelJS.Cell) {
  const raw=cellValue(c);
  const v=raw&&typeof raw==="object"&&"hyperlink" in raw?raw.text:raw;
  if(v&&typeof v==="object"&&"richText" in v)return v.richText.map(x=>x.text).join("").trim();
  return String(v??"").trim();
}
export const excelKey=(s:string)=>s.normalize("NFKC").toUpperCase().replace(/\s+/g,"").replace(/[–—－]/g,"-");
export function reportHeader(sheet:ExcelJS.Worksheet){
  for(let n=1;n<=Math.min(20,sheet.rowCount);n++){
    const codes:number[]=[],amounts:number[]=[],labels:number[]=[];
    sheet.getRow(n).eachCell((cell,i)=>{
      if(cell.isMerged&&cell.master!==cell)return;
      const label=excelKey(cellText(cell));
      if(label==="科目编码")codes.push(i);
      if(["科目明细","科目名称"].includes(label))labels.push(i);
      if(/^(?:0?[1-9]月|1[0-2]月|金额(?:\(?USD\)?)?)$/.test(label))amounts.push(i);
    });
    if(!codes.length)continue;
    if(codes.length!==1)throw new Error("“"+sheet.name+"”有多个科目编码列");
    if(amounts.length>1)throw new Error("“"+sheet.name+"”有多个金额列，请上传单个周期的损益表");
    if(amounts.length)return {sheet,header:n,codeCol:codes[0],amountCol:amounts[0],labelCol:labels[0]};
  }
}
export function expenseSheet(book:ExcelJS.Workbook,names:string[]){
  const keys=names.map(excelKey),matches=book.worksheets.filter(s=>keys.includes(excelKey(s.name)));
  if(matches.length>1)throw new Error("有多张运费明细表："+matches.map(s=>s.name).join("、")+"，请仅保留一张");
  return matches[0];
}
export function freightColumns(s:ExcelJS.Worksheet,...names:string[]){
  const keys=names.map(excelKey),found:number[]=[];
  s.getRow(1).eachCell((c,i)=>{if(keys.includes(excelKey(cellText(c))))found.push(i)});
  return found;
}
export function freightDate(c:ExcelJS.Cell){
  const raw=cellValue(c);
  if(raw instanceof Date)return raw.toISOString().slice(0,10);
  const m=cellText(c).match(/^(\d{4})[./年-](\d{1,2})[./月-](\d{1,2})日?(?:$|[T ])/);
  return m?m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0"):"";
}
export function freightSequence(c:ExcelJS.Cell){
  // Excel frequently stores "6/8" as June 8, not the day of delivery.
  const v=cellValue(c);
  return v instanceof Date?(v.getUTCMonth()+1)+"/"+v.getUTCDate():excelKey(cellText(c));
}
export function moneyValue(c:ExcelJS.Cell){
  const v=cellValue(c);
  if(typeof v==="number")return v;
  const s=cellText(c);
  return /^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s)?Number(s.replace(/[$,]/g,"")):NaN;
}

export function readReportPeriod(sheet: ExcelJS.Worksheet, header: number, reportYear?: number, reportMonth?: number) {
  const datePart = String.raw`(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})日?`;
  const range = new RegExp(`^核算(?:期间|周期)[:：]?${datePart}(?:至|到|[-~～–—])${datePart}$`);
  for (let n = 1; n <= header; n++) {
    const row = sheet.getRow(n);
    const cells: string[] = [];
    row.eachCell(cell => {
      if (cell.value != null && (!cell.isMerged || cell.master === cell)) cells.push(excelKey(cellText(cell)));
    });
    const i = cells.findIndex(v => /^核算(?:期间|周期)/.test(v));
    if (i < 0) continue;
    const label = /^核算(?:期间|周期)[:：]?$/.test(cells[i]) ? cells[i] + (cells[i+1] || "") : cells[i];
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
