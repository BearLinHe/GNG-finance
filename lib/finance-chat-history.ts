import type {AssistantPage, AssistantReply, AssistantTurn, ContainerLookup, CustomerRankingView} from './finance-assistant';

export type ChatMessage = AssistantTurn & {
  scope:AssistantPage['module'];selection?:string;reply?:AssistantReply;saved?:string[];cancelled?:boolean;
  questionOnly?:string;historyNote?:string;
};
export type RememberedLookup = {selection:string;lookup:ContainerLookup};
export const chatHistoryKey='gng-finance-chat-v1';
const maxMessages=100, maxChars=1_000_000;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const str=(v:unknown):v is string=>typeof v==='string';
const number=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
function scope(v:unknown):v is CustomerRankingView['scope'] {
  return record(v)&&['dateFrom','dateTo','dateField','operationMode','search','customerName'].every(k=>str(v[k]));
}
function validLookup(v:unknown):v is ContainerLookup {
  return record(v)&&scope(v.scope)&&['point','ref','containerNumber'].every(k=>v[k]==null||str(v[k]));
}
function ranking(v:unknown):v is CustomerRankingView {
  return record(v)&&scope(v.scope)&&(!v.rankRange||record(v.rankRange)&&number(v.rankRange.from)&&number(v.rankRange.to))&&
    Array.isArray(v.leaderboard)&&v.leaderboard.every(r=>record(r)&&str(r.customer)&&['rank','confirmedNetUSD','confirmed','pending'].every(k=>number(r[k])))&&
    Array.isArray(v.pendingOnly)&&v.pendingOnly.every(r=>record(r)&&str(r.customer)&&number(r.pending));
}
function readMessage(v:unknown):ChatMessage[] {
  if(!record(v)||(v.role!=='user'&&v.role!=='assistant')||!str(v.content)||
    (v.scope!=='external'&&v.scope!=='sav'&&v.scope!=='oak-transport'))return [];
  const reply:AssistantReply={text:v.content};
  // Only reconstruct display data. Saved browser data can never produce an actionable draft.
  if(v.role==='assistant'&&record(v.reply)){
    if(Array.isArray(v.reply.evidence))reply.evidence=v.reply.evidence.filter(str);
    if(Array.isArray(v.reply.rankings))reply.rankings=v.reply.rankings.filter(ranking);
  }
  return [{role:v.role,scope:v.scope,content:v.content,selection:str(v.selection)?v.selection:undefined,
    historyNote:str(v.historyNote)?v.historyNote:undefined,...(v.role==='assistant'?{reply}:{})}];
}
export function readChatHistory(raw:string|null,archive=false):{messages:ChatMessage[];lastLookup?:RememberedLookup} {
  if(raw&&(archive||raw.length<=maxChars))try{
    const data:unknown=JSON.parse(raw);
    if(record(data)&&data.version===1&&Array.isArray(data.messages)){
      const last=data.lastLookup;
      return {messages:(archive?data.messages:data.messages.slice(-maxMessages)).flatMap(readMessage),
        lastLookup:record(last)&&str(last.selection)&&validLookup(last.lookup)?{selection:last.selection,lookup:last.lookup}:undefined};
    }
  }catch{/* Unreadable or old snapshots should not prevent chatting. */}
  return {messages:[]};
}
export function writeChatHistory(messages:ChatMessage[],lastLookup?:RememberedLookup,archive=false):string|null {
  if(!messages.length)return null;
  const entries=(archive?messages:messages.slice(-maxMessages)).map(m=>{
    const preview=m.reply?.draft||m.reply?.workDraft;
    const note=preview&&!m.saved?(m.cancelled?'该预览已取消。':'历史预览不可确认。如仍需改账，请先核对账本，再重新生成预览。'):m.historyNote;
    return {scope:m.scope,role:m.role,selection:m.selection,content:m.questionOnly??m.content,historyNote:note,
      reply:m.reply?{evidence:m.reply.evidence,rankings:m.reply.rankings}:undefined};
  });
  const encode=()=>JSON.stringify({version:1,messages:entries,lastLookup},(_key,v)=>typeof v==='string'
    ?v.replace(/sk-(?:proj-)?[A-Za-z0-9_-]{20,}|postgres(?:ql)?:\/\/[^\s"<>]+:[^\s"<>]+@[^\s"<>]+/gi,'[已隐藏凭据]'):v);
  // Drop oldest entries first. Never cut a table in half and present it as complete.
  let data=encode();
  if(archive)return data;
  while(data.length>maxChars && entries.length>1){entries.shift();data=encode();}
  if(data.length>maxChars){entries[0].reply=undefined;entries[0].historyNote='本次明细表较大，刷新后仅保留文字回复。';data=encode();}
  return data;
}
