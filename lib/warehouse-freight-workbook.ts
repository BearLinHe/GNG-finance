import ExcelJS from "exceljs";
import type { WarehousePeriod, AccountAmount } from "./warehouse-accounts";
import { dray, truck, pickup, type Charge } from "./warehouse-freight-plan";
import { money } from "./money";

import {cellText as text,cellValue as value,expenseSheet,excelKey,freightColumns as columns,freightDate as date,freightSequence,moneyValue} from "./warehouse-excel";
function cents(c:ExcelJS.Cell){
  const n=moneyValue(c);
  if(!Number.isSafeInteger(Math.round(n*100))||n<0||Math.abs(n*100-Math.round(n*100))>0.00001)
    throw new Error(`${c.worksheet.name} ${c.address} 金额无效`);
  return Math.round(n*100);
}
function column(s:ExcelJS.Worksheet,name:string,start=1,end=Infinity,aliases:string[]=[]){
  const found=columns(s,name,...aliases).filter(i=>i>=start&&i<end);
  if(!found.length)throw new Error(`${s.name} 缺少列：${name}`);
  if(found.length>1)throw new Error(`${s.name} 列重复：${name}`);
  return found[0];
}
function combinedDray(s: ExcelJS.Worksheet, total: number) {
  const id=column(s,"Container#"), dept=column(s,"部门"), invoice=column(s,"Invoice #");
  const qty=column(s,"拆柜-提还柜数量"), count=Number(value(s.getCell(1,qty+1)));
  if(excelKey(text(s.getCell(2,qty)))!=="拆柜-提还柜单价")throw new Error("未找到拆柜提还柜单价");
  const rate=cents(s.getCell(2,qty+1));
  if(!Number.isSafeInteger(count)||count<0||count*rate!==total)throw new Error("提还柜数量 × 单价与科目金额不符");
  const charges:Charge[]=[];
  s.eachRow((r,row)=>{
    const cell=r.getCell(id);
    if(row===1||cell.master!==cell)return;
    const container=text(cell).toUpperCase(), invoiceId=text(r.getCell(invoice));
    if(!container&&!invoiceId)return;
    if(!container||excelKey(text(r.getCell(dept)))!=="OAK")throw new Error("提还柜第 "+row+" 行缺少柜号或部门不符");
    charges.push({code:dray,ref:"提还柜",leg:"提还柜",container,row,cents:rate,invoiceId,orderMode:"unload"});
  });
  if(charges.length!==count)throw new Error("提还柜读取 "+charges.length+" 笔，与财务数量 "+count+" 不符");
  return charges;
}

// The old dispatch sheet can switch from a combined ISA/time column to a
// second, structured ISA register in the middle of the same worksheet.
function legacyDeliveries(s:ExcelJS.Worksheet,period:WarehousePeriod,total:number,notes:string[]) {
  let cols:Map<string,number>|undefined;
  const lines:Charge[]=[],hidden=new Set<number>();
  s.eachRow((r,row)=>{
    const headers=new Map<string,number>();
    r.eachCell((c,i)=>{if(c.master===c)headers.set(excelKey(text(c)),i);});
    if(headers.has("目的地")&&(headers.has("ISA和预约时间")||headers.has("ISA/预约号"))){
      if(!headers.has("贺麟提供价格")&&!headers.has("价格"))throw new Error(s.name+" 第 "+row+" 行缺少价格列");
      cols=headers;return;
    }
    if(!cols)return;
    const cell=(key:string)=>{const i=cols!.get(key);return i?r.getCell(i):undefined;};
    const get=(key:string)=>{const c=cell(key);return c?text(c):"";};
    const point=get("目的地").toUpperCase(), combined=get("ISA和预约时间");
    const isa=get("ISA/预约号");
    if(!point&&!combined&&!isa)return;
    const price=cell("贺麟提供价格")??cell("价格")!;
    const refs=combined.match(/\b\d{7,15}\b/g);
    const ref=isa||(refs?.length===1?refs[0]:"");
    const when=cell("送货日期")??cell("送仓时间");
    const md=when&&text(when).match(/^(\d{1,2})月(\d{1,2})日$/);
    const day=md?[period.start,period.end].map(d=>d.slice(0,4)+"-"+md[1].padStart(2,"0")+"-"+md[2].padStart(2,"0"))
      .find(d=>d>=period.start&&d<=period.end):when&&date(when);
    const trailer=cell("TRAILER号码")??cell("TRAILER/柜号");
    const po=cell("PO"), note=get("PO"), seq=cell("趟次/卸序");
    const stop=(get("重量")+get("LOADTYPE")).match(/第([一二12])卸/);
    const sequence=seq?freightSequence(seq):stop&&/一车[两二2]卸/.test(note)?(/[一1]/.test(stop[1])?"1/2":"2/2"):
      stop||note.includes("卸")?"卸序待核":"";
    const block=trailer?.isMerged?Number(trailer.master.row):po?.isMerged&&sequence?Number(po.master.row):undefined;
    const pallets=get("板数");
    const method=get("约仓账号")==="私仓"||get("派送方式")==="私仓"?"私仓":"卡派";
    const loads=[...combined.toUpperCase().matchAll(/\b([A-Z]{4}\d{7})\s*[-:：]\s*(\d+)\s*板/g)];
    const zip=point.match(/\b([A-Z]{2})\s+(\d{5})(?:-\d{4})?\s*$/);
    const privateLoad=method==="私仓"&&!isa&&!refs&&zip&&loads.length===1
      ? {container:loads[0][1],pallets:Number(loads[0][2]),zip:zip[1]+" "+zip[2]}:undefined;
    lines.push({code:truck,row,ref,point,cents:cents(price),legacyTruck:true,day,method,privateLoad,
      reportedPallets:/^\d+$/.test(pallets)?Number(pallets):undefined,
      rejected:get("拒收情况")==="拒收",issue:!ref||!point?"缺少唯一预约号或目的仓":undefined,
      trip:sequence||block||trailer?{day:day??"",trailer:trailer?text(trailer):"",driver:get("送仓司机"),sequence,block}:undefined});
    if(r.hidden)hidden.add(row);
  });
  if(!cols)throw new Error(s.name+" 未找到送仓明细表头");
  const sum=(a:Charge[])=>a.reduce((t,x)=>t+x.cents,0);
  if(sum(lines)===total)return lines;
  const visible=lines.filter(x=>!hidden.has(x.row));
  if(!hidden.size||sum(visible)!==total)throw new Error("送仓明细与科目金额不符，含隐藏行和仅可见行均未对平");
  notes.push("送仓可见行与科目合计一致，未计隐藏行 "+[...hidden].join("、")+"，合计 "+money((sum(lines)-total)/100)+"。");
  return visible;
}

const legacyTruckSheet="OAK码头车队运输费-送目标仓点";
export function readFreightCharges(book:ExcelJS.Workbook, period:WarehousePeriod|null, rows:AccountAmount[],notes:string[]=[]) {
  const names={[dray]:["OAK车队运输服务费-提还柜","OAK码头车队运输费-提还柜"],[truck]:["OAK车队运输服务费-送目标仓","OAK车队运输服务费-送目标仓点","OAK车队运输费-送目标仓点",legacyTruckSheet],[pickup]:["亚马逊自提","Amazon自提"]};
  if(!Object.values(names).some(aliases=>expenseSheet(book,aliases)))return null;
  if(!period)throw new Error("运费分柜需要损益表标明核算期间");
  const charges:Charge[]=[], totals:Record<string,number>={};
  for(const [code,aliases] of Object.entries(names)){
    const row=rows.find(r=>r.code===code),s=expenseSheet(book,aliases);
    if(!s&&(!row||row.amount===0))continue;
    if(!s)throw new Error(`科目 ${code} 缺少运费明细表：${aliases.join(" 或 ")}`);
    if(!row)throw new Error(`损益汇总表缺少「${s.name}」对应的科目 ${code}`);
    totals[code]=Math.round(row.amount*100);
    if(code===dray&&columns(s,"拆柜-提还柜数量").length){
      charges.push(...combinedDray(s,totals[code]));
    }else if(code===truck&&excelKey(s.name)===legacyTruckSheet&&!columns(s,"价格").length){
      charges.push(...legacyDeliveries(s,period,totals[code],notes));
    }else if(code===dray){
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
      const self=code===pickup, id=self?column(s,"Shipment ID"):column(s,"ISA/预约号",1,Infinity,["ISA","预约号码","预约号"]),amount=column(s,self?"Amount paid":"价格"),
        pointCol=column(s,self?"Shipment delivery location":"目的地");
      const extra=(r:ExcelJS.Row,label:string)=>{const idx=columns(s,label)[0];return idx?text(r.getCell(idx)):undefined;};
      const seq=columns(s,"趟次/卸序","卸货顺序")[0],day=columns(s,"送仓时间","送货日期")[0];
      s.eachRow((r,n)=>{
        if(n===1)return;
        const alternate=self?extra(r,"Shipment Ref ID"):undefined;
        const ref=text(r.getCell(id))||alternate||"",point=text(r.getCell(pointCol)).toUpperCase();
        if(!ref&&!point)return; // blank rows and footer totals are not individual charges
        const currency=extra(r,"Amount paid unit");
        if(self&&currency&&currency.toUpperCase()!=="USD")throw new Error(`${s.name} 第 ${n} 行币种不是 USD`);
        const pallets=extra(r,"板数");
        charges.push({code,row:n,ref,point,cents:cents(r.getCell(amount)),issue:!ref||!point?"缺少预约号或目的仓":undefined,
          reportedPallets:pallets&&/^\d+$/.test(pallets)?Number(pallets):undefined,
          alternate,method:!self&&extra(r,"派送方式")==="私仓"?"私仓":undefined,
          trip:!self&&seq?{day:day?date(r.getCell(day)):"",trailer:extra(r,"Trailer/柜号")||extra(r,"Trailer")||"",
            driver:extra(r,"送仓司机")||"",sequence:freightSequence(r.getCell(seq))}:undefined,
          invoiceId:extra(r,"Invoice ID"),paidAt:extra(r,"Date paid"),rejected:extra(r,"拒收")==="是"});
      });
    }
  }
  return {charges,totals};
}
