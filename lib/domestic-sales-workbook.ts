import JSZip from "jszip";
import { SaxesParser } from "saxes";
import {keyText,salesMode,type SalesRow,type SalesFee} from "./domestic-profit";

// Read only the chosen worksheet. The annual workbook is larger than the hosting upload limit.
async function part(zip:JSZip,path:string,limit=16*1024*1024) {
  const file=zip.file(path);if(!file)throw new Error("Excel 缺少工作表数据");
  // JSZip exposes ZipObject.internalStream, but omits it from its bundled object type.
  const stream=(file as JSZip.JSZipObject&{internalStream(t:"uint8array"):JSZip.JSZipStreamHelper<Uint8Array>}).internalStream("uint8array"),decoder=new TextDecoder();
  return new Promise<string>((resolve,reject)=>{
    const chunks:string[]=[];let bytes=0;
    stream.on("data",chunk=>{
      bytes+=chunk.length;if(bytes>limit){stream.pause();reject(new Error("工作表过大，请拆分后上传"));return;}
      chunks.push(decoder.decode(chunk,{stream:true}));
    }).on("error",reject).on("end",()=>resolve(chunks.join("")+decoder.decode())).resume();
  });
}
const local=(name:string)=>name.split(":").pop()!;
function scan(xml:string,open:(n:string,a:Record<string,string>)=>void,close?:(n:string)=>void,text?:(s:string)=>void) {
  const p=new SaxesParser();p.on("opentag",t=>open(local(t.name),t.attributes));
  if(close)p.on("closetag",t=>close(local(t.name)));if(text)p.on("text",text);p.write(xml).close();
}
function inCents(v:string|undefined){
  const s=v?.trim().replace(/^\$/,"");
  if(!s||!/^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(s))return null;
  const n=Number(s.replace(/,/g,"")), cents=Math.sign(n)*Math.round((Math.abs(n)+Number.EPSILON)*100);
  return Number.isSafeInteger(cents)&&Math.abs(cents)<=99999999999?cents:null;
}
export async function openSalesWorkbook(bytes:ArrayBuffer|Uint8Array, kind:"domestic"|"directCost"="domestic") {
  if(bytes.byteLength>24*1024*1024)throw new Error("请选择小于 24 MB 的 .xlsx 销售表");
  const zip=await JSZip.loadAsync(bytes),rels=new Map<string,string>(),tabs=new Map<string,string>();
  scan(await part(zip,"xl/_rels/workbook.xml.rels",512000),(n,a)=>{if(n==="Relationship"&&a.TargetMode!=="External")rels.set(a.Id,a.Target);});
  scan(await part(zip,"xl/workbook.xml",512000),(n,a)=>{
    if(n!=="sheet"||/hidden/i.test(a.state??"")||!salesMode(a.name)||/SAV|汇总/i.test(a.name))return;
    if(kind==="directCost"&&salesMode(a.name)!=="direct_delivery")return;
    const target=rels.get(a["r:id"])??"",path=target.startsWith("/")?target.slice(1):"xl/"+target;
    if(/^xl\/worksheets\/[\w.-]+\.xml$/.test(path))tabs.set(a.name,path);
  });
  if(!tabs.size)throw new Error("未找到 OAK 拆柜或直送工作表");
  const strings:string[]=[];let item="",inside=false;
  if(zip.file("xl/sharedStrings.xml"))scan(await part(zip,"xl/sharedStrings.xml"),n=>{if(n==="si")item="";if(n==="t")inside=true;},
    n=>{if(n==="t")inside=false;if(n==="si")strings.push(item);},s=>{if(inside)item+=s;});
  return {sheets:[...tabs.keys()],async read(sheet:string):Promise<SalesRow[]>{
    const path=tabs.get(sheet);if(!path)throw new Error("无效工作表");
    let row=0,col="",type="",v="",capture=false,cells:Record<string,string>={};
    let header:{container:string;invoice:string;amount:string;bill:string;dept:string;destination:string;delivery:string;deliveryNote:string;other:string;otherNote:string}|undefined;
    const rows:SalesRow[]=[];
    scan(await part(zip,path),(n,a)=>{
      if(n==="row"){row=Number(a.r);cells={};}
      if(n==="c"){col=a.r?.replace(/[0-9]/g,"")??"";type=a.t??"n";v="";}
      if(n==="v"||n==="t")capture=true;
    },n=>{
      if(n==="v"||n==="t")capture=false;
      if(n==="c"&&v!=="")cells[col]=type==="s"?(strings[Number(v)]??""):v;
      if(n!=="row")return;
      if(!header){
        const find=(names:string[])=>Object.keys(cells).find(k=>names.includes(cells[k].trim().toLowerCase().replace(/\s/g,"")))??"";
        const container=find(["container#","柜号"]),invoice=find(["invoice#","账单号"]),amount=find(kind==="directCost"?["公司成本","公司成本价","仓点成本价","仓点成本"]:["国内利润","给国内利润"]),bill=find(["invc金额","invoice金额","账单金额"]);
        const dept=find(["仓库","部门"])||(cells.A?.trim()==="客户"?"A":"");
        if(container&&amount&&(dept||/OAK/i.test(sheet)))header={container,invoice,amount,bill,dept,destination:find(["目的地","仓点"]),
          delivery:find(["派送费"]),deliveryNote:find(["派送备注","派送费明细"]),other:find(["其他费用"]),otherNote:find(["其他费用备注","其他费用名"])};
        return;
      }
      const department=keyText(cells[header.dept]??"");
      if(header.dept&&department!=="OAK")return;
      const container=keyText(cells[header.container]??""),invoice=keyText(cells[header.invoice]??"");
      const cents=inCents(cells[header.amount]);
      if(!container&&!invoice&&(cents===0||!cells[header.amount]||Object.values(cells).some(s=>/^(?:总计|小计|合计)[:：]?$/.test(s.trim()))))return;
      const reportedFees:SalesFee[]=[];
      if(kind==="directCost"){
        const delivery=inCents(cells[header.delivery]),other=inCents(cells[header.other]);
        if(delivery!==null&&delivery>0)reportedFees.push({kind:cells[header.deliveryNote]?.includes("二次派送")?"redelivery":"delivery",cents:delivery});
        if(other!==null&&other>0&&cells[header.otherNote]?.trim()==="卸货费")reportedFees.push({kind:"unloading",cents:other});
      }
      rows.push({department:"OAK",row,container,invoice,cents,billCents:inCents(cells[header.bill]),
        ...(kind==="directCost"?{destination:(cells[header.destination]??"").trim(),reportedFees}: {})});
      if(rows.length>10000)throw new Error("请选择不超过一万条账单的单张工作表");
    },s=>{if(capture)v+=s;});
    if(!header)throw new Error("工作表缺少 OAK 归属、柜号或"+(kind==="directCost"?"公司成本／仓点成本价":"国内利润")+"列");
    if(!rows.length)throw new Error("这张工作表没有可核对的 OAK 销售明细");
    return rows;
  }};
}
