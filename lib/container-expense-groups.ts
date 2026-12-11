import type { MatchedExpenseLine } from "./profit-calculation";

const sections=[
  {label:"运输配送",items:["直送基础成本","提还柜","卡派送仓","Amazon 自提","LTL 零担","其他派送费","其他运输支出"]},
  {label:"仓库作业",items:["人工与工资税","卡板与包装耗材","卸货费"]},
  {label:"仓库运营",items:["场地与设备","能源与日常运营","其他仓库支出","拆柜周期公共支出"]},
  {label:"国内支出",items:["国内利润分成","其他国内支出"]}
] as const;
type Item=typeof sections[number]["items"][number];
export type ExpenseDisplayLine={key:string;label:string;basis:string;cents:number|null;accountCode?:string|null;
  category:MatchedExpenseLine["category"];unitAmount?:number;quantity?:number;pendingLabel?:string};

// Imported freight snapshots keep the pallet split in one labeled segment of the basis.
export function expensePalletBreakdown(line: Pick<ExpenseDisplayLine, "basis" | "cents">) {
  const segments = line.basis.split(/\s*·\s*/);
  const pattern = /^(?:按)?(?:本柜)?排车板数(?:分摊|占比)?\s*[:：]?\s*(\d+)\s*[/／]\s*(\d+)$/;
  const index = segments.findIndex(segment => pattern.test(segment.trim()));
  if (index < 0) return null;
  const [, ownText, totalText] = segments[index].trim().match(pattern)!;
  const container = Number(ownText), total = Number(totalText);
  if (!Number.isSafeInteger(total) || total <= 0 || container > total) return null;
  return {
    container, total,
    averageUsd: line.cents !== null && container > 0 ? line.cents / 100 / container : null,
    basis: segments.filter((_, i) => i !== index).join(" · ")
  };
}

export function oakExpenseDisplayLine(l:MatchedExpenseLine):ExpenseDisplayLine {
  return {key:l.key,label:l.standardName,basis:[l.condition,l.warehousePoint].filter(Boolean).join(" · "),
    cents:l.matched?Math.round(l.amount*100):null,category:l.category,accountCode:l.accountCode,unitAmount:l.unitAmount,quantity:l.quantity};
}
function itemFor(l:ExpenseDisplayLine):Item {
  if(l.category==="domestic")return l.key.startsWith("domestic-container-")||l.key==="domestic-share-pending"?"国内利润分成":"其他国内支出";
  const parts=l.accountCode?.split(".");
  if(parts&&(parts[0]==="107"||parts[0]==="108")){
    const [,section,parent,leaf]=parts;
    if(section==="2"){
      if(parent==="1"&&leaf==="1")return "提还柜";
      if(parent==="1"&&leaf==="2")return "卡派送仓";
      if(parent==="2"&&leaf==="1")return "Amazon 自提";
      if(parent==="3")return "LTL 零担";
      if(parent==="4"||parent==="5")return "人工与工资税";
      if(parent==="6"||parent==="7")return "卡板与包装耗材";
    }
    if(section==="3"){
      if(["3","4","5","8"].includes(parent))return "场地与设备";
      if(parent==="9")return "其他派送费";
      if(["1","2","6","7","10","11","12"].includes(parent))return "能源与日常运营";
    }
  }
  if(l.key==="direct-container-base")return "直送基础成本";
  if(l.key==="reviewed-fee-unloading")return "卸货费";
  if(["reviewed-fee-redelivery","reviewed-fee-delivery"].includes(l.key))return "其他派送费";
  if(l.key==="shared-period-missing"||l.key==="base-costs-pending")return "拆柜周期公共支出";
  return l.category==="transport"?"其他运输支出":"其他仓库支出";
}
function tally(lines:ExpenseDisplayLine[]){
  const matched=lines.filter(l=>l.cents!==null);
  return {cents:matched.length?matched.reduce((s,l)=>s+l.cents!,0):null,pending:lines.length-matched.length,count:lines.length};
}
export function groupContainerExpenses(lines:ExpenseDisplayLine[]){
  const buckets=new Map<Item,ExpenseDisplayLine[]>();
  for(const l of lines){const item=itemFor(l),group=buckets.get(item)??[];group.push(l);buckets.set(item,group);}
  return sections.flatMap(section=>{
    const items=section.items.flatMap(label=>{
      const rows=buckets.get(label);return rows?[{label,rows,...tally(rows)}]:[];
    });
    return items.length?[{label:section.label,items,...tally(items.flatMap(i=>i.rows))}]:[];
  });
}
