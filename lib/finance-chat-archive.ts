import {readChatHistory} from './finance-chat-history';
import type {WorkspaceNavigation} from './workspace-navigation';

export type ConversationMeta={id:string;revision:number;updated:number;title:string;navigation:WorkspaceNavigation;selection?:string};
export type ConversationCursor={id:string;revision:number};
const name='gng-finance-conversations';
const summaries='summaries', transcripts='transcripts';
let connection:Promise<IDBDatabase>|undefined;
function database() {
  if(!connection)connection=new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open(name,1);
    request.onupgradeneeded=()=>{
      request.result.createObjectStore(summaries,{keyPath:'id'});
      request.result.createObjectStore(transcripts);
    };
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close();connection=undefined;};
      resolve(db);
    };
    request.onerror=()=>{connection=undefined;reject(request.error);};
  });
  return connection;
}
function request<T>(r:IDBRequest<T>){return new Promise<T>((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}
function done(tx:IDBTransaction){return new Promise<void>((ok,no)=>{tx.oncomplete=()=>ok();tx.onabort=()=>no(tx.error??new Error('保存中断'));});}
export function newConversation():ConversationCursor {return {id:crypto.randomUUID(),revision:0};}
export async function listConversations():Promise<ConversationMeta[]>{
  const db=await database();
  const list:ConversationMeta[]=await request(db.transaction(summaries).objectStore(summaries).getAll());
  return list.sort((a,b)=>b.updated-a.updated||a.id.localeCompare(b.id));
}
export async function loadConversation(id:string){
  const db=await database(),tx=db.transaction([summaries,transcripts]);
  const [meta,raw]:[ConversationMeta|undefined,string|undefined]=await Promise.all([
    request(tx.objectStore(summaries).get(id)),request(tx.objectStore(transcripts).get(id))
  ]);
  if(!meta||!raw)return null;
  return {meta,...readChatHistory(raw,true)};
}
export async function saveConversation(cursor:ConversationCursor,raw:string,navigation:WorkspaceNavigation):Promise<ConversationMeta>{
  const db=await database(),tx=db.transaction([summaries,transcripts],'readwrite'),saved=done(tx);
  const store=tx.objectStore(summaries);
  // A stale tab must not overwrite another tab's replies or undo its deletion.
  let meta:ConversationMeta;
  const lookup=store.get(cursor.id);
  lookup.onsuccess=()=>{
    const old=lookup.result as ConversationMeta|undefined;
    const fork=(old?.revision??0)!==cursor.revision;
    const {messages}=readChatHistory(raw,true);
    const first=messages.find(m=>m.role==='user')?.content??'财务对话';
    meta={id:fork?crypto.randomUUID():cursor.id,revision:fork?1:cursor.revision+1,updated:Date.now(),
      title:old?.title??(first.replace(/\s+/g,' ').trim().slice(0,80)||'财务对话'),navigation,selection:messages.at(-1)?.selection};
    store.put(meta);tx.objectStore(transcripts).put(raw,meta.id);
  };
  await saved;return meta!;
}
export async function deleteConversation(id:string) {
  const db=await database(),tx=db.transaction([summaries,transcripts],'readwrite'),removed=done(tx);
  tx.objectStore(summaries).delete(id);tx.objectStore(transcripts).delete(id);await removed;
}
