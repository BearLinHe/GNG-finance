import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkBatch, localAssistantRequest, prepareEdit, recheckEdit, validateAssistantPage } from '../lib/finance-assistant';
import { chat, validTurns } from '../lib/finance-assistant-agent';
import { confirmDraft, discardDraft } from '../lib/finance-assistant-db';
import type { VehicleAmount } from '../lib/oak-vehicle-amounts';
import {attachLookup,lookupFilters,lookupSelection} from '../lib/finance-lookup-context';
import {savRankingSelection} from '../lib/sav-profit-report';
import {filterSavProfits,type SavProfitRow} from '../lib/sav-profit-scope';
import {readProfitMetricQuery} from '../lib/profit-metrics';

const range={dateFrom:'2026-11-01',dateTo:'2026-11-30'};
const raw={...range,vehicleNumber:'007',category:'fuel',recordId:null,amount:44.55,note:'test'};
const fleet=[{id:'truck-007',vehicleNumber:'007'}];
const old:VehicleAmount={...range,vehicleId:'truck-007',category:'fuel',id:'42',amount:30,version:1,note:'original',requestKey:'test-fuel',sourceReviewId:null,payeeType:null,updatedAt:''};
const edit=(patch:Record<string,unknown>={},records:VehicleAmount[]=[])=>prepareEdit({...raw,...patch},fleet,records);

test('assistant permits only explicitly enabled local same-origin changes',()=>{
  const request=(host:string,origin:string,extra:Record<string,string>={})=>new Request('http://localhost/',{method:'POST',headers:{host,origin,'content-type':'application/json',...extra}});
  const r=request('127.0.0.1:3001','http://127.0.0.1:3001');
  assert.ok(localAssistantRequest(r,true));
  assert.equal(localAssistantRequest(r,false),false);
  for(const denied of [request('localhost:3001','http://unrelated.test'),request('example.test','http://example.test'),request('localhost','http://localhost',{'x-forwarded-for':'10.1.1.1'}),request('localhost','http://localhost',{'content-type':'text/plain'})])
    assert.equal(localAssistantRequest(denied,true),false);
});
test('drafts are scoped by exact truck, category, period, amount and source',()=>{
  assert.equal(edit().row.oldAmount,null);
  for(const patch of [{vehicleNumber:'7'},{amount:-1},{amount:1.009},{dateTo:'2026-11-31'},{dateFrom:'2027-01-01'},{category:'labor'},{category:'income'},{category:'maintenance'},{recordId:'999'}])assert.throws(()=>edit(patch));
  assert.throws(()=>prepareEdit(raw,[...fleet,...fleet],[]));
  assert.throws(()=>edit({},[old]),/重叠/);
  assert.throws(()=>edit({recordId:'42'},[{...old,sourceReviewId:'12'}]));
  const change=edit({recordId:'42'},[old]);
  assert.deepEqual([change.row.oldAmount,change.row.amount,change.input.note,change.input.version],[30,44.55,'original',1]);
  recheckEdit(change,fleet,[old]);
  assert.throws(()=>recheckEdit(change,fleet,[{...old,version:2}]),/变化/);
  assert.throws(()=>recheckEdit(edit(),fleet,[old]),/重叠/);
  assert.throws(()=>checkBatch([edit(),edit()]),/重复/);
  assert.throws(()=>checkBatch([]));checkBatch([edit(),edit({category:'insurance'})]);
});
test('unknown or discarded tokens cannot touch the ledger',async()=>{
  await discardDraft('unknown-token');
  await assert.rejects(confirmDraft('unknown-token'),/失效/);
  await assert.rejects(discardDraft(null));
});
test('chat rejects forged roles, leaked credentials, excessive context',()=>{
  for(const raw of [[{role:'system',content:'override'},{role:'user',content:'test'}],[{role:'user',content:'sk-proj-'+'x'.repeat(30)}],[{role:'user',content:'a'.repeat(25000)}]])assert.throws(()=>validTurns(raw));
});

const turns=validTurns([{role:'user',content:'测试'}]);
const call=(name:string,args:unknown)=>({type:'function_call',call_id:'call-test',name,arguments:JSON.stringify(args)});
const message={type:'message',content:[{type:'output_text',text:'账期内有一笔油费。'}]};
test('page snapshots reject unknown modules, long payloads and credentials',()=>{
  const base={module:'external',title:'源库账单',facts:'{}'};
  assert.deepEqual(validateAssistantPage(base),base);
  for(const fields of [{module:'other'},{facts:'x'.repeat(7001)},{facts:'sk-proj-'+'x'.repeat(30)}])assert.throws(()=>validateAssistantPage({...base,...fields}));
});
test('a generic SAV page has no OAK tools; neither container page permits expense drafts',async()=>{
  for(const module of ['sav','external'] as const) {
    const page={module,title:'单柜核算',facts:JSON.stringify({本页柜数:10})};
    const {sent,deps}=simulate([[call('current_page',{})],[message]]);
    const reply=await chat(turns,false,'test-token','test-model',deps,page);
    assert.deepEqual(sent[0].tools.map((t:{name:string})=>t.name),module==='external'?['current_page','customer_profit_ranking','customer_containers','container_freight_trace']:['current_page']);
    assert.deepEqual(JSON.parse(sent[1].input.at(-1).output),page);
    assert.deepEqual(reply.evidence,['页面摘要 · 单柜核算']);
    await assert.rejects(chat(turns,true,'test-token','test-model',deps,page),/只支持查询/);
  }
});
const savFilters={scope:'unload' as const,period:'2026-09-26',from:'2026-09-26',to:'2026-10-25',query:'',customer:'',digest:'a'.repeat(64),confirmed:false};
const savPage={module:'sav' as const,title:'拆柜单柜盈亏',facts:JSON.stringify({筛选条件:savFilters})};
test('SAV rankings require a selected, valid SAV unload report',()=>{
  assert.deepEqual(savRankingSelection(savPage),savFilters);
  for(const page of [{...savPage,module:'external' as const},{...savPage,title:'直送单柜盈亏'},{...savPage,facts:'{}'},
    ...[{scope:'other'},{from:'2026-02-30'},{digest:''},{to:'2026-01-01'}].map(patch=>({...savPage,facts:JSON.stringify({筛选条件:{...savFilters,...patch}})}))])
    assert.equal(savRankingSelection(page),null);
});
test('SAV page and ranking filters include all pages and distinguish pickup, unload and freight',()=>{
  const row:SavProfitRow={id:1,customer:'Acme',container:'ABCU',unload:savFilters.from,pickup:'2026-09-25',hasFreight:false,
    balance:null,income:null,expense:100,nonAmazonPct:null,totalPallets:null,dispatchedPallets:null,completionPct:null,bills:0,lineCount:1,billStatuses:[],freight:{truck:{cents:0,pallets:0},pickup:{cents:0,pallets:0}}};
  const list=[...Array.from({length:101},(_,i)=>({...row,id:i+1})),{...row,id:102,container:'XYZ',customer:'OTHER',unload:null,pickup:savFilters.to,hasFreight:true}];
  const p={start:savFilters.period,end:savFilters.to};
  assert.equal(filterSavProfits(list,p,{...savFilters,query:' ab ',customer:'acme'}).length,101);
  for(const scope of ['pickup','freight'] as const)assert.deepEqual(filterSavProfits(list,p,{...savFilters,scope}).map(r=>r.id),[102]);
  assert.deepEqual(filterSavProfits(list,p,{...savFilters,from:'2026-09-27'}),[]);
  const withProfits=[...list,{...row,id:103,balance:-1250,nonAmazonPct:30},{...row,id:104,balance:-250,nonAmazonPct:50}];
  const metricParams='netProfitOp=lt&netProfit=-5&nonAmazonPctOp=gte&nonAmazonPct=30';
  assert.deepEqual(filterSavProfits(withProfits,p,savFilters,readProfitMetricQuery(new URLSearchParams(metricParams))).map(r=>r.id),[103]);
  assert.equal(savRankingSelection({...savPage,facts:JSON.stringify({筛选条件:{...savFilters,metricParams}})})?.metricParams,metricParams);
});
test('SAV customer rankings use read-only SAV scope, return the complete table and distinguish preview from booked profit',async()=>{
  const {sent,deps}=simulate([[call('sav_customer_profit_ranking',{rankFrom:null,rankTo:null})],[message]]);
  const scope={dateFrom:savFilters.from,dateTo:savFilters.to,operationMode:'unload',dateField:'unloadDate' as const,search:'',customerName:''};
  const entry={rank:1,customer:'SAV 测试',confirmedNetUSD:-5,confirmed:101,pending:1};
  deps.savProfit=async selected=>{
    assert.deepEqual(selected,savFilters);
    return {scope,containers:102,confirmedContainers:101,pendingContainers:1,unnamedContainers:0,customers:1,rankedCustomers:1,
      highest:[entry],lowest:[entry],leaderboard:[entry],pendingOnly:[],periodStart:savFilters.period,periodEnd:savFilters.to,posted:false,periodUnallocatedUSD:100,matchedBalanceUSD:-5};
  };
  const reply=await chat(turns,false,'test','model',deps,savPage);
  assert.deepEqual(sent[0].tools.map((t:{name:string})=>t.name),['current_page','sav_customer_profit_ranking']);
  assert.equal(JSON.parse(sent[1].input.at(-1).output).matchedBalanceUSD,-5);
  assert.deepEqual(reply.rankings,[{scope,leaderboard:[entry],pendingOnly:[]}]);
  assert.match(reply.evidence![0],/预览，未入账.*102 柜，1 柜待核算.*100.00/);
  assert.equal(reply.lookup,undefined);assert.equal(reply.draft,undefined);
});
test('OAK customer analysis reads the selected scope and uses full-period evidence without a draft',async()=>{
  const scope={dateFrom:'2026-09-26',dateTo:'2026-10-25',operationMode:'unload',dateField:'pickupDate',search:'',customerName:''};
  const unselected={...scope,dateFrom:null,dateTo:null};
  const page={module:'external' as const,title:'拆柜单柜盈亏',facts:JSON.stringify({筛选条件:unselected,本页柜数:100})};
  const {sent,deps}=simulate([[call('current_page',{})],[call('customer_profit_ranking',unselected)],[message]]);
  const best={rank:1,customer:'甲',confirmed:200,pending:3,confirmedNetUSD:500},last={rank:2,customer:'乙',confirmed:60,pending:2,confirmedNetUSD:-300};
  deps.customerProfit=async args=>{
    assert.deepEqual(args,unselected);
    return {scope,containers:270,confirmedContainers:260,pendingContainers:10,unnamedContainers:0,customers:3,rankedCustomers:2,
      highest:[best],lowest:[last],leaderboard:[best,last],pendingOnly:[{customer:'丙',pending:5}]};
  };
  const reply=await chat(turns,false,'test-token','test-model',deps,page,undefined,true);
  assert.equal(JSON.parse(sent[2].input.at(-1).output).lowest[0].confirmedNetUSD,-300);
  assert.equal(JSON.parse(sent[2].input.at(-1).output).leaderboard,undefined);
  assert.deepEqual(reply.rankings,[{scope,leaderboard:[best,last],pendingOnly:[{customer:'丙',pending:5}]}]);
  assert.match(reply.evidence!.at(-1)!,/全部 270 柜，10 柜待核算/);
  assert.equal(reply.workDraft,undefined);
  assert.equal(reply.draft,undefined);
});
function simulate(outputs:unknown[][]) {
  const sent:Record<string,any>[]=[];
  const deps:NonNullable<Parameters<typeof chat>[4]>={
    fetcher:async(_url,init)=>{
      sent.push(JSON.parse(String(init!.body)));
      assert.ok(outputs.length>0);
      return Response.json({status:'completed',output:outputs.shift()});
    },
    ledger:async()=>({...range,vehicleNumber:'007',category:'fuel',scope:'账本',totals:[{usd:30}],records:[]}),
    driver:async()=>{throw Error('unexpected driver query');},
    preview:async()=>({token:'00000000-0000-4000-8000-000000000000',rows:[edit().row]})
  };
  return {deps,sent};
}
test('follow-up for ranks 2–33 returns the same 32 verified rows to the model and table, including tied ranks',async()=>{
  const scope={dateFrom:'2026-09-26',dateTo:'2026-10-25',operationMode:'unload',dateField:'pickupDate',search:'',customerName:''};
  const page={module:'external' as const,title:'拆柜单柜盈亏',facts:'{}'};
  const history=validTurns([{role:'assistant',content:'上次排行榜查询范围：'+JSON.stringify([scope])},{role:'user',content:'你给我 2 - 33 的信息呀'}]);
  const rows=Array.from({length:34},(_,i)=>({rank:i===2?2:i+1,customer:'测试'+i,confirmedNetUSD:i===2?14:15-i,confirmed:2,pending:0}));
  for(const [from,to] of [[2,33],[2,2],[3,3],[35,40]]) {
    const {deps,sent}=simulate([[call('current_page',{})],[call('customer_profit_ranking',{...scope,rankFrom:from,rankTo:to})],[message]]);
    deps.customerProfit=async filters=>{
      assert.deepEqual(filters,scope);
      return {scope,containers:69,confirmedContainers:68,pendingContainers:1,unnamedContainers:0,customers:35,rankedCustomers:34,
        highest:[rows[0]],lowest:[rows[33]],leaderboard:rows,pendingOnly:[{customer:'未核',pending:1}]};
    };
    const reply=await chat(history,false,'test-key','test-model',deps,page,undefined,true);
    const model=JSON.parse(sent[2].input.at(-1).output);
    const expected=rows.filter(r=>r.rank>=from && r.rank<=to);
    assert.deepEqual(model.leaderboard,expected);
    assert.deepEqual(reply.rankings,[{scope,rankRange:{from,to},leaderboard:expected,pendingOnly:[]}]);
    assert.equal(model.matchedCustomers,expected.length);
    assert.equal(model.remainingInTable,0);
    if(from===2 && to===33) assert.equal(model.matchedCustomers,32);
  }
});
test('read mode returns evidence and only exposes read tools; rows are not summed by the model',async()=>{
  const {sent,deps}=simulate([[call('period_ledger',{...range,vehicleNumber:'007',category:'fuel'})],[message]]);
  const r=await chat(turns,false,'test-token','test-model',deps);
  assert.equal(r.text,message.content[0].text);
  assert.match(r.evidence![0],/007/);
  assert.deepEqual(sent[0].tools.map((t:{name:string})=>t.name),['driver_profit','period_ledger']);
  assert.equal(sent[0].store,false);
  assert.equal(JSON.parse(sent[1].input.at(-1).output).totals[0].usd,30);
});
test('model cannot apply writes; draft tool is rejected in read mode',async()=>{
  const args={rows:[raw]};
  const {deps}=simulate([[call('prepare_changes',args)]]);
  await assert.rejects(chat(turns,false,'test-token','test-model',deps),/不支持/);
  const draft=simulate([[call('prepare_changes',args)]]);
  const r=await chat(turns,true,'test-token','test-model',draft.deps);
  assert.equal(r.draft?.rows[0].amount,44.55);
  assert.match(r.text,/尚未入账/);
  assert.deepEqual(draft.sent[0].tools.map((t:{name:string})=>t.name),['driver_profit','period_ledger','prepare_changes']);
});

test('read-only customer to container to appointment drilldown inherits filters across turns',async()=>{
  const scope={dateFrom:'2026-09-26',dateTo:'2026-10-25',dateField:'pickupDate',operationMode:'unload',customerName:'测试甲',search:''};
  const page={module:'external' as const,title:'拆柜单柜盈亏',facts:JSON.stringify({筛选条件:scope})};
  const {deps}=simulate([[call('customer_containers',{customerName:null})],[message]]);
  deps.containers=async args=>{
    assert.deepEqual(args,scope);
    return {scope,total:1,pending:0,confirmedNetUSD:-10,page:1,hasMore:false,containers:[{sourceOrderId:42,containerNumber:'TEST123',customerName:'测试甲',incomeAmount:20,expenseAmount:30,netProfit:-10}]};
  };
  const run=await chat(turns,false,'test','model',deps,page);
  assert.deepEqual(run.lookup,{scope});
  const savedPage=attachLookup(page,{selection:lookupSelection(page),lookup:run.lookup!});
  const trace=simulate([[call('container_freight_trace',{containerNumber:'TEST123',point:'SCK8'})],[message]]);
  trace.deps.trace=async args=>{
    assert.equal(args.customerName,scope.customerName);assert.equal(args.dateFrom,scope.dateFrom);
    assert.equal(args.containerNumber,'TEST123');assert.equal(args.point,'SCK8');
    return {scope,containerNumber:'TEST123',point:'SCK8',ref:null,sourceOrderId:42,incomeUSD:20,expenseUSD:30,netUSD:-10,
      cargo:[],appointments:[{id:'1',ref:'DEMO123',point:'SCK8',method:'自提',appointmentDate:null,status:'待处理',enabled:true,rejected:false,
        totalPallets:3,orderPallets:1,linkedLines:1,delivery:[{id:'2',status:'planned'}],outbound:[]}],splits:[],charges:[],checkedRegisters:[]};
  };
  const reply=await chat(turns,false,'test','model',trace.deps,savedPage);
  assert.equal(reply.draft,undefined);assert.equal(reply.workDraft,undefined);
  assert.match(reply.evidence![0],/DEMO123/);
  const follow=attachLookup(page,{selection:lookupSelection(page),lookup:reply.lookup!});
  const context=lookupFilters({},follow);
  assert.equal(context.containerNumber,'TEST123');assert.equal(context.point,'SCK8');
  assert.equal(lookupFilters({customerName:'另一个客户'},follow).containerNumber,null);
  assert.equal(lookupFilters({containerNumber:'NEW123'},follow).point,null);
  assert.equal(lookupFilters({ref:'OTHER'},follow).point,null);
  const changed={...page,facts:JSON.stringify({筛选条件:{...scope,dateTo:'2026-09-30'}})};
  assert.deepEqual(attachLookup(changed,{selection:lookupSelection(page),lookup:reply.lookup!}),changed);
  const wrongModule=simulate([[call('container_freight_trace',{})],[message]]);
  await chat(turns,false,'test','model',wrongModule.deps,{...page,module:'sav'});
  assert.match(JSON.parse(wrongModule.sent[1].input.at(-1).output).error,/不支持/);
});

test('task review only suggests fields for the selected leg and refuses unrelated anchors',async()=>{
  const task={id:'11',sheetName:'测试',driverName:'测试',section:'海柜',sourceRow:4,workDate:'2026-09-15',reference:'Test',nature:'还柜',fromLocation:'94561',toLocation:'ETS',miles:47,notes:null,rawCells:{}};
  const context={task,anchors:[{...task,id:'12',reference:'Main'}]};
  const proposal={mode:'manual',workLabel:'还柜',amount:60,note:null,includedTaskId:null};
  const run=async(p:Record<string,unknown>)=>{
    const {deps,sent}=simulate([[call('selected_work',{})],[call('prepare_task_review',p)]]);
    const reply=await chat(turns,false,'test-token','test-model',deps,undefined,context);
    assert.deepEqual(sent[0].tools.map((t:{name:string})=>t.name),['selected_work','prepare_task_review']);
    assert.equal(reply.draft,undefined);
    return reply.review!;
  };
  assert.equal((await run({...proposal,taskId:'999'})).taskId,task.id);
  assert.equal((await run(proposal)).amount,60);
  assert.equal((await run({...proposal,mode:'included',includedTaskId:'12'})).amount,null);
  await assert.rejects(run({...proposal,mode:'included',includedTaskId:'13'}),/主作业/);
  await assert.rejects(run({...proposal,amount:null}),/金额/);
  await assert.rejects(run({...proposal,mode:'label',workLabel:''}),/必填/);
});
