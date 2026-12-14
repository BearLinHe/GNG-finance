import { Workbook } from "exceljs";
import {nonAmazonShareLabel,type MixSite} from "./container-destination-mix";
import type { ExportFreight, ProfitExportRow } from "./container-profit-export";

export function buildProfitWorkbook(title:string, scope:string, rows:ProfitExportRow[],site:MixSite="oak") {
  if(!rows.length)throw new Error("当前筛选没有可导出的柜号");
  const book=new Workbook(),sheet=book.addWorksheet("单柜盈亏", {views:[{state:"frozen",xSplit:1,ySplit:3}]});
  sheet.mergeCells("A1:O1"); sheet.getCell("A1").value=title;
  sheet.getCell("A1").font={bold:true,size:15,color:{argb:"FF17334B"}};sheet.getRow(1).height=26;
  sheet.mergeCells("A2:O2"); sheet.getCell("A2").value=scope+" · "+rows.length+" 条柜记录 · 币种 USD";
  sheet.getCell("A2").font={size:11,color:{argb:"FF516575"}};sheet.getRow(2).height=21;
  const direct=rows.every(r=>r.directQuote);
  const header=sheet.addRow(["柜号","客户",nonAmazonShareLabel(site)+"（按板数）","业务信息","账单收入 (USD)",direct?"已登记支出 (USD)":"匹配支出 (USD)","净盈亏 (USD)",
    ...(direct?["目的仓点","送货价 (USD)","直送基础成本 (USD)","报价生效日期","核算状态","备注","国内分成 (USD)"]:
    ["卡派送仓板数","卡派送仓金额 (USD)","卡派均价 (USD/板)","自提板数","自提金额 (USD)","自提均价 (USD/板)","核算状态","备注"])]);
  header.height=26;header.eachCell(c=>{c.font={bold:true,color:{argb:"FFFFFFFF"}};c.fill={type:"pattern",pattern:"solid",fgColor:{argb:"FF255469"}};});
  const widths=[19,23,site==="sav"?36:27,42,20,20,20,17,23,23,14,20,23,14,48];
  widths.forEach((width,i)=>{sheet.getColumn(i+1).width=width;});
  if(direct){sheet.getColumn(13).width=80;sheet.getColumn(14).width=19;}
  sheet.getColumn(3).numFmt="0.0%";
  for(const i of direct?[5,6,7,9,10,14]:[5,6,7,9,10,12,13])sheet.getColumn(i).numFmt='#,##0.00;[Red](#,##0.00);0.00';
  for(const r of rows){
    const {truck:t,pickup:p}=r.freight, note:string[]=[];
    const usd=(v:number|null)=>v===null?null:v/100;
    const n=sheet.rowCount+1;
    function average(f:ExportFreight["truck"],name:string,amountCol:string,palletCol:string){
      if(f.cents===null){note.push(name+"金额待核");return null;}
      if(f.pallets===null){note.push(name+"板数不详");return null;}
      return f.pallets>0?{formula:amountCol+n+"/"+palletCol+n,result:f.cents/100/f.pallets}:null;
    }
    const base=[r.container,r.customer,r.nonAmazonPct===null?null:r.nonAmazonPct/100,r.business,r.income,r.expense,r.profit];
    if(direct && r.directQuote){
      const q=r.directQuote;
      sheet.addRow([...base,q.point,usd(q.deliveryCents),usd(q.cents),q.start,r.profit===null?"待核算":"已核算",q.note,usd(q.domesticCents??null)]);
      continue;
    }
    sheet.addRow([...base,
      t.pallets,usd(t.cents),average(t,"卡派","I","H"),p.pallets,usd(p.cents),average(p,"自提","L","K"),
      r.profit===null?"待核算":"已核算",note.join("；")]);
  }
  sheet.autoFilter="A3:"+(direct?"N":"O")+sheet.rowCount;
  return book;
}
