// Read expense sheets only. Without --stage this never writes to a database.
const fs=require("node:fs"),path=require("node:path"),ts=require("typescript"),ExcelJS=require("exceljs");
require.extensions[".ts"]=(m,p)=>m._compile(ts.transpileModule(fs.readFileSync(p,"utf8"),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}
}).outputText,p);
require("@next/env").loadEnvConfig(process.cwd());
const {readSavWarehouseBook}=require("../lib/sav-warehouse-book");
const {matchSavBook,stageSavLedgers,readSavBills,readSavLedgers}=require("../lib/sav-warehouse-db");
const {savExpenseLines}=require("../lib/sav-warehouse-ledger");
async function run(){
  const args=process.argv.slice(2),files=args.filter(a=>!a.startsWith("--"));
  if(!files.length)throw Error("请指定 SAV 损益表 .xlsx");
  const replace=args.includes("--stage")&&args.includes("--replace-preview")?
    new Map((await readSavLedgers()).filter(r=>!r.confirmed).map(r=>[r.ledger.start,r.digest])):undefined;
  const ledgers=[];
  for(const file of files){
    const book=new ExcelJS.Workbook();await book.xlsx.readFile(file);
    const b=readSavWarehouseBook(book);
    console.log(b.start,b.end,"支出", (b.cost+b.expense)/100,"运费清单",b.charges.length);
    if(!args.includes("--parse-only"))ledgers.push(await matchSavBook(b,path.basename(file)));
  }
  if(!ledgers.length)return;
  const folder=path.join(process.cwd(),"outputs","sav-warehouse");fs.mkdirSync(folder,{recursive:true});
  const csv=(name,rows)=>fs.writeFileSync(path.join(folder,name),"\uFEFF"+rows.map(r=>r.map(c=>'"'+String(c??"").replaceAll('"','""')+'"').join(",")).join("\r\n"));
  for(const l of ledgers){
    const ids=Object.entries(l.freight).flatMap(([,g])=>Object.keys(g.byOrder).map(Number));
    const members=l.members.map(m=>m.id), bills=await readSavBills(members);
    const pending=Object.entries(l.freight).flatMap(([key,g])=>g.pending.map(x=>[{"107.2.1.1":"提还柜","107.2.1.2":"送仓","107.2.2.1":"自提"}[key],x.row,x.ref,x.container,x.point,x.cents/100,x.reason]));
    console.log(l.start,"拆柜数",members.length,"关联运费柜数",new Set(ids).size,"公共支出",l.shared.reduce((s,x)=>s+x.cents,0)/100,"待核",pending.length,"金额",pending.reduce((s,x)=>s+Math.round(x[5]*100),0)/100);
    csv(l.end+"-待核.csv",[["项目","原行","预约或操作","柜号","目的地","USD","原因"],...pending]);
    csv(l.end+"-拆柜.csv",[["柜号","拆柜日期","源账单收入","已匹配仓库支出（含跨期运费）","收入减已匹配支出"],...l.members.map(m=>{
      const inv=bills.filter(b=>b.id===m.id), income=inv.length&&inv.every(b=>b.cents!=null&&b.currency==="USD")?inv.reduce((s,b)=>s+b.cents,0):null;
      const expense=savExpenseLines(ledgers,m.id).reduce((s,x)=>s+x.cents,0);
      return [m.container,m.unload,income===null?"待核对":income/100,expense/100,income===null?"待核对":(income-expense)/100];
    })]);
  }
  if(args.includes("--stage")){await stageSavLedgers(ledgers,replace);console.log("已保存预览，尚未确认入账");}
}
run().then(()=>process.exit(0)).catch(e=>{console.error(e.message);process.exit(1);});
