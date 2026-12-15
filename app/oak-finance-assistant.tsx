'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ClipboardList, FileSpreadsheet, History, ListChecks, Plus, Send, Trash2, X } from 'lucide-react';
import type { AssistantPage, AssistantReply, CustomerRankingView } from '@/lib/finance-assistant';
import {chatHistoryKey,readChatHistory,writeChatHistory,type ChatMessage,type RememberedLookup} from '@/lib/finance-chat-history';
import {attachLookup,lookupSelection} from '@/lib/finance-lookup-context';
import {deleteConversation,listConversations,loadConversation,newConversation,saveConversation,type ConversationMeta,type ConversationCursor} from '@/lib/finance-chat-archive';
import {readWorkspaceNavigation} from '@/lib/workspace-navigation';
import styles from './oak-finance-assistant.module.css';

const scopes={'oak-transport':'OAK 运输部','sav-transport':'SAV 运输部',external:'OAK 单柜',sav:'SAV 单柜'};
const path='/api/finance-assistant';
const activeKey='gng-finance-chat-active-v2';
function pointer(id:string){try{window.sessionStorage.setItem(activeKey,id);}catch{/* History is still available in the list. */}}
const examples=['比较 David Gao 在 2026 年 8 月和 9 月的工资、油费和盈亏，列出待核对项。','总结 2026 年 9 月完整账期的车队油费和保险，给出分项合计。'];
const usd=(v:number)=>v.toLocaleString('en-US',{style:'currency',currency:'USD'});
const names={fuel:'油费', insurance:'保险', other:'其他费用'};
const dateLabels:Record<string,string>={pickupDate:'提柜日期',unloadDate:'拆柜日期',freight:'本期已匹配运费',orderDate:'订单日期',etaDate:'ETA',returnDeadline:'还柜期限'};
function CustomerRanking({scope,leaderboard,pendingOnly,rankRange,sav}:CustomerRankingView & {sav:boolean}) {
  return <details open className={styles.ranking}>
    <summary>{sav?'SAV 客户盈亏差额排名':'客户净盈亏排名'}{rankRange && ` · 第 ${rankRange.from}–${rankRange.to} 名`} · {leaderboard.length} 位</summary>
    <small>{scope.operationMode==='unload'?'拆柜':'直送'} · {dateLabels[scope.dateField]} · {scope.dateFrom} 至 {scope.dateTo}{scope.customerName && ' · '+scope.customerName}{scope.search && ' · '+scope.search}</small>
    {leaderboard.length>0 && <div className={styles.rankingScroll} tabIndex={0} aria-label="客户盈亏排名">
      <table aria-label={sav?'按收入减已匹配支出降序':'按已核算净盈亏降序'}><thead><tr><th>名次</th><th>客户</th><th>已核算 / 待核柜</th><th>{sav?'差额':'净盈亏'} USD</th></tr></thead>
        <tbody>{leaderboard.map(r=><tr key={r.customer}><td>{r.rank}</td><td>{r.customer}</td><td>{r.confirmed} / {r.pending}</td><td>{usd(r.confirmedNetUSD)}</td></tr>)}</tbody></table>
    </div>}
    {pendingOnly.length>0 && <small>仅有待核柜，不参与排名：{pendingOnly.map(c=>c.customer+'（'+c.pending+' 柜）').join('、')}</small>}
  </details>;
}
async function post<T,>(body:unknown):Promise<T>{
  const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json();if(!response.ok)throw new Error(data.error||'请求失败');return data;
}

async function sheetText(file:File){
  if(!/\.xlsx$/i.test(file.name)||file.size>2*1024*1024)throw new Error('请选择不超过 2 MB 的 .xlsx 文件');
  const {Workbook,ValueType}=await import('exceljs');
  const book=new Workbook();await book.xlsx.load(await file.arrayBuffer());
  const lines:string[]=[];let size=0;
  for(const sheet of book.worksheets){
    if(sheet.state!=='visible')continue;
    lines.push('工作表：'+sheet.name);
    sheet.eachRow(row=>{
      if(row.hidden)return;
      const cells:string[]=[];
      row.eachCell((cell,c)=>{
        if(sheet.getColumn(c).hidden || cell.type===ValueType.Merge || cell.value==null)return;
        if(c>100)throw new Error('列数过多，请仅保留需要分析的列');
        const v=cell.value instanceof Date?cell.value.toISOString().slice(0,10):cell.text;
        cells[c-1]=v.replace(/[\r\n\t]+/g,' ');
      });
      const line=cells.join('\t');if(!line.trim())return;
      size+=line.length;if(size>14000||lines.length>300)throw new Error('文件内容过多，请按月份或车辆拆分');
      lines.push(line);
    });
  }
  if(!size)throw new Error('未读取到可见的单元格');
  return `文件：${file.name}\n${lines.join('\n')}`;
}

export default function FinanceAssistant({module,readPage,onResume}:{module:AssistantPage['module'];readPage:()=>AssistantPage;onResume:(m:ConversationMeta)=>void}){
  const transport=module==='oak-transport';
  const [mode,setMode]=useState<'read'|'draft'>('read'),[ready,setReady]=useState<boolean|null>(null);
  const [messages,setMessages]=useState<ChatMessage[]>([]),[prompt,setPrompt]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [historyReady,setHistoryReady]=useState(false),[storageFailed,setStorageFailed]=useState(false);
  const [archiveView,setArchiveView]=useState(false),[threads,setThreads]=useState<ConversationMeta[]>([]),[title,setTitle]=useState('新对话'),[historyQuery,setHistoryQuery]=useState('');
  const cursor=useRef<ConversationCursor>({id:'',revision:0}),latest=useRef<ChatMessage[]>([]);
  const navigation=useRef<ConversationMeta['navigation']>(),legacyPending=useRef(false);
  const pendingSave=useRef(Promise.resolve(true));
  const [attachment,setAttachment]=useState('');const fileInput=useRef<HTMLInputElement>(null),end=useRef<HTMLDivElement>(null);
  const lastLookup=useRef<RememberedLookup>();
  function install(restored:Awaited<ReturnType<typeof loadConversation>>){
    cursor.current=restored?{id:restored.meta.id,revision:restored.meta.revision}:newConversation();
    navigation.current=restored?.meta.navigation;
    latest.current=restored?.messages??[];lastLookup.current=restored?.lastLookup;
    setMessages(latest.current);setTitle(restored?.meta.title??'新对话');
    setPrompt('');setAttachment('');setMode('read');setError('');setArchiveView(false);
    pointer(restored?.meta.id??'new');
  }
  useEffect(()=>{
    let live=true;
    void (async()=>{
      cursor.current=newConversation();
      let raw:string|null=null,active:string|null=null;
      try{
        try{raw=sessionStorage.getItem(chatHistoryKey);active=sessionStorage.getItem(activeKey);}catch{/* Optional tab pointer. */}
        // Wait for a live mount before migrating, including in React Strict Mode.
        const list=await listConversations();if(!live)return;
        const legacy=readChatHistory(raw);
        if(legacy.messages.length){
          latest.current=legacy.messages;lastLookup.current=legacy.lastLookup;setMessages(legacy.messages);
          const meta=await saveConversation(cursor.current,writeChatHistory(legacy.messages,legacy.lastLookup,true)!,readWorkspaceNavigation(location.search));
          if(!live)return;
          cursor.current={id:meta.id,revision:meta.revision};setTitle(meta.title);pointer(meta.id);sessionStorage.removeItem(chatHistoryKey);
        }else{
          const restored=active&&active!=='new'?await loadConversation(active):null;
          if(!live)return;
          if(restored)install(restored);
          else if(active!=='new'&&list.length){setThreads(list);setArchiveView(true);}
        }
      }catch{if(live){setStorageFailed(true);if(raw){const old=readChatHistory(raw);latest.current=old.messages;setMessages(old.messages);lastLookup.current=old.lastLookup;
        if(old.messages.length){legacyPending.current=true;pendingSave.current=Promise.resolve(false);}
      }}}
      finally{if(live)setHistoryReady(true);}
    })();
    return ()=>{live=false;};
  },[]);
  function persist(ms:ChatMessage[]){
    const raw=writeChatHistory(ms,lastLookup.current,true),slot=cursor.current,nav=navigation.current??readWorkspaceNavigation(location.search);
    if(!raw)return Promise.resolve(true);
    pendingSave.current=pendingSave.current.then(async()=>{
      const meta=await saveConversation(slot,raw,nav);
      Object.assign(slot,{id:meta.id,revision:meta.revision});
      if(cursor.current===slot){setTitle(meta.title);setStorageFailed(false);pointer(meta.id);}
      if(legacyPending.current){try{sessionStorage.removeItem(chatHistoryKey);legacyPending.current=false;}catch{/* Keep the original if storage is unavailable. */}}
      return true;
    }).catch(()=>{setStorageFailed(true);return false;});
    return pendingSave.current;
  }
  function updateMessages(change:(ms:ChatMessage[])=>ChatMessage[]){
    const next=change(latest.current);latest.current=next;setMessages(next);return persist(next);
  }
  async function manage(action:()=>Promise<void>){
    if(!historyReady||busy)return;
    setBusy(true);setError('');
    try{
      if(!(await pendingSave.current)&&!(await persist(latest.current)))throw new Error('当前对话未保存，无法切换。请检查浏览器存储后重试。');
      await action();
    }catch(e){report(e);}finally{setBusy(false);}
  }
  const showThreads=()=>manage(async()=>{setThreads(await listConversations());setHistoryQuery('');setArchiveView(true);});
  const chooseThread=(id:string)=>manage(async()=>{
    const saved=await loadConversation(id);if(!saved){setThreads(await listConversations());throw new Error('此对话已被删除');}
    onResume(saved.meta);install(saved);
  });
  const removeThread=(item:ConversationMeta)=>manage(async()=>{
    if(!window.confirm('删除这条历史对话？此操作不能撤销，不会修改账务记录。'))return;
    await deleteConversation(item.id);if(cursor.current.id===item.id)install(null);
    setThreads(await listConversations());setArchiveView(true);
  });
  useEffect(()=>{const controller=new AbortController();fetch(path,{signal:controller.signal,cache:'no-store'}).then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d.error);setReady(d.configured);}).catch(e=>{if(!controller.signal.aborted){setReady(false);setError(e.message);}});return ()=>controller.abort();},[]);
  function report(e:unknown){setError(e instanceof Error?e.message:'请求失败');}
  useEffect(()=>{const history=end.current?.parentElement;if(history)history.scrollTop=history.scrollHeight;},[messages,archiveView]);
  useEffect(()=>setMode('read'),[module]);
  async function send(sample=false){
    if(!historyReady||busy||(!sample&&(!ready||!prompt.trim())))return;
    const content=sample?'查看 David 的本地试算':prompt.trim()+(attachment?'\n\n'+attachment:'');
    const selected=readPage(), selection=lookupSelection(selected);
    navigation.current=readWorkspaceNavigation(location.search);
    const past=messages.filter(m=>m.scope===module && (transport||m.selection===selection)).slice(-8).map(({role,content,reply})=>({
      role,content:role==='assistant' && reply?.rankings?.length
        ? content+'\n上次排行榜查询范围：'+JSON.stringify(reply.rankings.map(({scope,rankRange})=>({...scope,rankRange})))
        : content
    }));
    while(past.length && past.reduce((n,m)=>n+m.content.length,content.length)>23500)past.shift();
    setBusy(true);setError('');
    try{
      if(lastLookup.current?.selection!==selection)lastLookup.current=undefined;
      const question:ChatMessage={role:'user',scope:module,selection,content,
        questionOnly:!sample&&attachment?prompt.trim()+'（已附 Excel，附件原文未保留）':undefined};
      void updateMessages(current=>[...current,question]);
      const reply=await post<AssistantReply>(sample?{action:'sample'}:{action:'chat',mode:transport&&mode==='draft'?'draft':'assistant',page:attachLookup(selected,lastLookup.current),messages:[...past,{role:'user',content}]});
      if(reply.lookup)lastLookup.current={selection,lookup:reply.lookup};
      await updateMessages(current=>[...current.map(m=>m.scope===module&&(m.reply?.draft||m.reply?.workDraft)&&!m.saved?{...m,cancelled:true}:m),{role:'assistant',scope:module,selection,content:reply.text,reply}]);
      if(!sample){setPrompt('');setAttachment('');}
    }catch(e){report(e);}finally{setBusy(false);}
  }
  async function discard(i:number){
    const reply=messages[i]?.reply,token=(reply?.workDraft||reply?.draft)?.token;if(!token||busy)return;
    setBusy(true);setError('');
    try{await post({action:reply?.workDraft?'discard-work':'discard',token});await updateMessages(ms=>ms.map((m,n)=>i===n?{...m,cancelled:true}:m));}
    catch(e){report(e);}finally{setBusy(false);}
  }
  async function confirm(i:number){
    const reply=messages[i]?.reply,token=(reply?.workDraft||reply?.draft)?.token;if(!token||busy)return;
    setBusy(true);setError('');
    try{const result=await post<{ids:string[]}>({action:reply?.workDraft?'confirm-work':'confirm',token});
      if(reply?.workDraft)window.dispatchEvent(new Event('oak-work-income-saved'));
      await updateMessages(ms=>ms.map((m,n)=>i===n?{...m,saved:result.ids,content:reply?.workDraft?`已保存 ${result.ids.length} 段工单收入核对。`:`已确认入账，明细编号：${result.ids.join('、')}`}:m));}
    catch(e){report(e);}finally{setBusy(false);}
  }
  const matches=threads.filter(t=>t.title.toLowerCase().includes(historyQuery.trim().toLowerCase()));
  return <section className={styles.workspace} aria-label="财务助手">
    {storageFailed&&<p className={styles.notice} role="status">浏览器未能读取或保存对话历史。关闭网页前请检查浏览器存储设置。</p>}
    {ready===false&&<p className={styles.notice}>未连接 AI。请检查服务端 OPENAI_API_KEY。</p>}
    <div className={styles.threadBar}>
      {archiveView?<button className="icon-button" title="返回对话" aria-label="返回对话" disabled={busy} onClick={()=>setArchiveView(false)}><ArrowLeft size={16}/></button>:
        <button className="button ghost" title="历史记录" disabled={!historyReady||busy} onClick={()=>void showThreads()}><History size={15}/>历史记录</button>}
      <strong title={archiveView?'历史记录':title}>{archiveView?'历史记录':title}</strong>
      <button type="button" className="icon-button" title="新对话" aria-label="新对话" disabled={!historyReady||busy} onClick={()=>void manage(async()=>install(null))}><Plus size={16}/></button>
    </div>
    {archiveView?<div className={styles.threadList} aria-label="已保存的对话">
      {threads.length>0&&<input type="search" aria-label="搜索对话标题" placeholder="搜索对话标题" value={historyQuery} onChange={e=>setHistoryQuery(e.target.value)}/>}
      <small>仅保存在此浏览器</small>
      {!matches.length&&<p>{threads.length?'没有匹配的对话':'暂无历史对话'}</p>}
      {matches.map(t=><div key={t.id} className={styles.threadRow}>
        <button disabled={busy} title={t.title} onClick={()=>void chooseThread(t.id)}>
          <strong>{t.title}</strong><small>{scopes[t.navigation.module]} · {new Date(t.updated).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})}</small>
        </button>
        <button className="icon-button" aria-label={'删除对话：'+t.title} title="删除对话" disabled={busy} onClick={()=>void removeThread(t)}><Trash2 size={15}/></button>
      </div>)}
    </div>:<>
    <div className={styles.history} aria-live="polite">
      {historyReady&&!messages.length&&<div className={styles.start}><ClipboardList size={22}/><h3>{transport?'核算查询':'单柜核算查询'}</h3>
        <div><button className="button ghost" disabled={busy} onClick={()=>{setMode('read');setPrompt('请总结当前页面的核算数据，并说明统计范围。');}}>总结当前页</button>
        {transport&&<button className="button ghost" disabled={busy} onClick={()=>void send(true)}><History size={15}/>David 周期试算</button>}
        <button className="button ghost" disabled={busy} onClick={()=>{setMode('read');setPrompt('查一下刘嘉耀 2026 年 9 月 15 日的工单，列出待核对的收入。');}}>按司机核对工单</button>
        {transport&&examples.map((s,i)=><button key={s} className="button ghost" disabled={busy} onClick={()=>{setMode('read');setPrompt(s);}}>{i?'车队费用汇总':'比较司机盈亏'}</button>)}</div></div>}
      {messages.map((m,i)=><article key={i} className={styles.turn}><b>{m.role==='user'?'你':'财务助手'} · {scopes[m.scope]}</b><p>{m.content}</p>
        {m.historyNote&&<small>{m.historyNote}</small>}
        {m.reply?.rankings?.map((ranking,n)=><CustomerRanking key={n} {...ranking} sav={m.scope==='sav'}/>)}
        {m.reply?.evidence?.map((s,n)=><small key={n}>{s}</small>)}
        {m.reply?.workDraft&&<><ol className={styles.workPreview} aria-label="OAK 工单收入变更预览">{m.reply.workDraft.rows.map(r=><li key={r.id}>
          <strong>{r.work} · {r.reference}</strong><span>{r.driver} · {r.date} · #{r.id}</span><span>{r.route}</span>
          <b>{r.before===null?'待核对':usd(r.before)} → {r.after===null?'待核对':usd(r.after)}</b>
          <small>{r.automatic?'随主作业重新计价 · ':''}{r.basis}</small>{r.anchor&&<small>主作业：{r.anchor}</small>}{r.note&&<small>备注：{r.note}</small>}
        </li>)}</ol>{!m.saved&&!m.cancelled?<div className={styles.controls}>
          <button className="button primary" disabled={busy||m.scope!==module} onClick={()=>void confirm(i)}><Check size={15}/>确认整批核对</button>
          <button className="button ghost" disabled={busy} onClick={()=>void discard(i)}>放弃</button></div>:<small>{m.saved?'已保存':'预览已取消'}</small>}</>}
        {m.reply?.draft&&<><div className={styles.scroll}><table><caption>变更预览 · {m.reply.draft.rows.length} 笔</caption><thead><tr>{['操作','车号','项目','周期','原金额','新金额','备注'].map(s=><th key={s}>{s}</th>)}</tr></thead><tbody>{m.reply.draft.rows.map((r,n)=><tr key={n}><td>{r.recordId?'修改 #'+r.recordId:'新增'}</td><td>{r.vehicleNumber}</td><td>{names[r.category]}</td><td>{r.dateFrom} 至 {r.dateTo}</td><td>{r.oldAmount===null?'无':usd(r.oldAmount)}</td><td>{usd(r.amount)}</td><td>{r.note||'无'}</td></tr>)}</tbody></table></div>
          {!m.saved && !m.cancelled?<div className={styles.controls}><button type="button" className="button primary" disabled={busy||!transport} onClick={()=>void confirm(i)}><Check size={15}/>确认入账</button><button className="button ghost" disabled={busy} onClick={()=>void discard(i)}>放弃草稿</button></div>:<small>{m.saved?'已保存':'草稿未入账'}</small>}</>}
      </article>)}
      {busy&&<small role="status">处理中…</small>}<div ref={end}/>
    </div>
    <form className={styles.composer} onSubmit={e=>{e.preventDefault();void send();}}>
      <div className={styles.controls}>{transport?<><button type="button" className="button ghost" aria-pressed={mode==='read'} disabled={busy} onClick={()=>setMode('read')}><ClipboardList size={15}/>查询 / 核对</button><button type="button" className="button ghost" aria-pressed={mode==='draft'} disabled={busy} onClick={()=>setMode('draft')}><ListChecks size={15}/>拟改账</button></>:<small>单柜查询 · OAK 工单核对</small>}
      </div>
      <textarea aria-label="给财务助手的消息" maxLength={7000} value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder={!transport||mode==='read'?'询问账目，或告诉我哪位司机、哪天的工单要怎么核对':'输入车号、费用周期和金额'}/>
      {attachment&&<details><summary>{attachment.split('\n')[0]} · 发送前预览</summary><pre>{attachment}</pre></details>}
      <footer><div className={styles.controls}><input type="file" hidden ref={fileInput} accept=".xlsx" onChange={async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;setBusy(true);setError('');setAttachment('');try{setAttachment(await sheetText(file));}catch(err){setError((err as Error).message);}finally{setBusy(false);}}}/><button type="button" className="icon-button" title="附加 Excel" disabled={busy} onClick={()=>fileInput.current?.click()}><FileSpreadsheet size={17}/></button>{attachment&&<button type="button" className="icon-button" title="移除附件" disabled={busy} onClick={()=>setAttachment('')}><X size={15}/></button>}<small>发送至 OpenAI</small></div><button className="button primary" disabled={!ready||busy||!prompt.trim()}><Send size={15}/>发送</button></footer>
    </form></>}
    {error&&<p role="alert" className="error">{error}</p>}
  </section>;
}
