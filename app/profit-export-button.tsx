"use client";
import { useState } from "react";
import { Download } from "lucide-react";
import type { ProfitExportRow } from "@/lib/container-profit-export";
import type { MixSite } from "@/lib/container-destination-mix";

export default function ProfitExportButton({disabled, title, scope, filename, read, site="oak"}:{
  disabled?:string; title:string; scope:string; filename:string; read:()=>Promise<ProfitExportRow[]>;site?:MixSite;
}){
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  async function download(){
    setBusy(true);setError("");
    try{
      const [{buildProfitWorkbook},rows]=await Promise.all([import("@/lib/profit-export-workbook"),read()]);
      const bytes=await buildProfitWorkbook(title,scope,rows,site).xlsx.writeBuffer();
      const url=URL.createObjectURL(new Blob([bytes],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
      const a=document.createElement("a");a.href=url;a.download=filename+".xlsx";document.body.appendChild(a);a.click();a.remove();
      window.setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch(err){setError(err instanceof Error?err.message:"导出失败，请重试");}finally{setBusy(false);}
  }
  return <div className="profit-export-action">{error&&<span role="alert" className="negative">{error}</span>}
    <button type="button" className="button ghost" disabled={!!disabled||busy} title={disabled||"导出当前筛选的全部柜号"}
      onClick={download}><Download size={15}/>{busy?"正在导出…":"导出 Excel"}</button></div>;
}
