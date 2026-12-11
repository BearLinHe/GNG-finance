import ExcelJS from "exceljs";
import type { WarehousePeriod, AccountAmount } from "./warehouse-accounts";
import { dray, truck, pickup, type Charge } from "./warehouse-freight-plan";

const value=(c:ExcelJS.Cell)=>c.type===ExcelJS.ValueType.Formula?c.result:c.value;
const text=(c:ExcelJS.Cell)=>String(value(c)??"").trim();
const date=(c:ExcelJS.Cell)=>value(c) instanceof Date?(value(c) as Date).toISOString().slice(0,10):text(c).slice(0,10);
function cents(c:ExcelJS.Cell){
  const v=value(c), n=Number(v);
  if(v==null||!String(v).trim()||!Number.isSafeInteger(Math.round(n*100))||n<0||Math.abs(n*100-Math.round(n*100))>0.00001)
    throw new Error(`${c.worksheet.name} ${c.address} 金额无效`);
  return Math.round(n*100);
}
function columns(s:ExcelJS.Worksheet,name:string){
  const found:number[]=[];s.getRow(1).eachCell((c,i)=>{if(text(c)===name)found.push(i);});
  return found;
}
function column(s:ExcelJS.Worksheet,name:string,start=1,end=Infinity){
  const found=columns(s,name).filter(i=>i>=start&&i<end);
  if(!found.length)throw new Error(`${s.name} 缺少列：${name}`);
  if(found.length>1)throw new Error(`${s.name} 列重复：${name}`);
  return found[0];
}
export function readFreightCharges(book:ExcelJS.Workbook, period:WarehousePeriod|null, rows:AccountAmount[]) {
  const names={[dray]:["OAK车队运输服务费-提还柜","OAK码头车队运输费-提还柜"],[truck]:["OAK车队运输服务费-送目标仓","OAK车队运输费-送目标仓点"],[pickup]:["亚马逊自提"]};
  if(!Object.values(names).flat().some(name=>book.getWorksheet(name)))return null;
  if(!period)throw new Error("运费分柜需要损益表标明核算期间");
  const charges:Charge[]=[], totals:Record<string,number>={};
  for(const [code,aliases] of Object.entries(names)){
    const sheets=book.worksheets.filter(s=>aliases.includes(s.name));
    if(sheets.length>1)throw new Error(`科目 ${code} 有多张运费明细表：${sheets.map(s=>s.name).join("、")}，请仅保留一张`);
    const row=rows.find(r=>r.code===code),s=sheets[0];
    if(!s&&(!row||row.amount===0))continue;
    if(!s)throw new Error(`科目 ${code} 缺少运费明细表：${aliases.join(" 或 ")}`);
    if(!row)throw new Error(`损益汇总表缺少「${s.name}」对应的科目 ${code}`);
    totals[code]=Math.round(row.amount*100);
    if(code===dray){
      const blocks=columns(s,"柜号");
      if(blocks.length!==2)throw new Error(`${s.name} 应有提柜、还柜两个柜号区块`);
      for(const [i,leg] of ["提柜","还柜"].entries()){
        const id=blocks[i],end=blocks[i+1],when=column(s,leg+"日期",id,end),mbl=column(s,"MBL",id,end),order=column(s,"订单日期",id,end);
        const countCol=column(s,leg+"数量"),count=Number(value(s.getCell(1,countCol+1)));
        if(text(s.getCell(2,countCol))!==leg+"单价")throw new Error(`未找到${leg}单价`);
        const rate=cents(s.getCell(2,countCol+1));let read=0;
        s.eachRow((r,n)=>{
          const container=text(r.getCell(id)).toUpperCase();if(n===1||!container)return;
          const day=date(r.getCell(when));
          charges.push({code,leg,row:n,ref:leg+" "+day,day,container,mbl:text(r.getCell(mbl)),orderDay:date(r.getCell(order)),cents:rate,
            issue:/^\d{4}-\d\d-\d\d$/.test(day)&&day>=period.start&&day<=period.end?undefined:"提还柜日期不在本账期"});read++;
        });
        if(read!==count)throw new Error(`${leg}读取 ${read} 笔，与财务数量 ${count} 不符`);
      }
    }else{
      const self=code===pickup, id=column(s,self?"Shipment ID":"ISA/预约号"),amount=column(s,self?"Amount paid":"价格"),
        pointCol=column(s,self?"Shipment delivery location":"目的地");
      const headers=s.getRow(1).values as ExcelJS.CellValue[];
      const extra=(r:ExcelJS.Row,label:string)=>{const idx=headers.indexOf(label);return idx>0?text(r.getCell(idx)):undefined;};
      s.eachRow((r,n)=>{
        if(n===1)return;
        const ref=text(r.getCell(id)),point=text(r.getCell(pointCol)).toUpperCase();
        if(!ref&&!point)return; // blank rows and footer totals are not individual charges
        const currency=extra(r,"Amount paid unit");
        if(self&&currency&&currency.toUpperCase()!=="USD")throw new Error(`${s.name} 第 ${n} 行币种不是 USD`);
        charges.push({code,row:n,ref,point,cents:cents(r.getCell(amount)),issue:!ref||!point?"缺少预约号或目的仓":undefined,
          invoiceId:extra(r,"Invoice ID"),paidAt:extra(r,"Date paid"),rejected:extra(r,"拒收")==="是"});
      });
    }
  }
  return {charges,totals};
}
