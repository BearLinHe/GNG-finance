import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readChatHistory,writeChatHistory,type ChatMessage} from '../lib/finance-chat-history';
import {lookupSelection,attachLookup} from '../lib/finance-lookup-context';

const scope={dateFrom:'2026-09-26',dateTo:'2026-10-25',dateField:'pickupDate',operationMode:'unload',customerName:'测试客户',search:''};
const page={module:'external' as const,title:'拆柜',facts:JSON.stringify({筛选条件:scope})};
const selection=lookupSelection(page),lookup={scope,containerNumber:'TEST123',point:'SCK8'};
const ranking={scope,leaderboard:[{rank:1,customer:'甲',confirmedNetUSD:22,confirmed:2,pending:0}],pendingOnly:[]};
const question:ChatMessage={role:'user',scope:'external',selection,content:'查当期盈亏'};
const answer:ChatMessage={role:'assistant',scope:'external',selection,content:'已核算',reply:{text:'已核算',evidence:['来源'],rankings:[ranking],lookup}};

test('reload restores the conversation, rankings and same-selection lookup, not another selection',()=>{
  const restored=readChatHistory(writeChatHistory([question,answer],{selection,lookup}));
  assert.deepEqual(restored.messages.map(m=>m.content),[question.content,answer.content]);
  assert.deepEqual(restored.messages[1].reply?.rankings,[ranking]);
  assert.deepEqual(restored.messages[1].reply?.evidence,['来源']);
  assert.deepEqual(JSON.parse(attachLookup(page,restored.lastLookup).facts).上次单柜查账,lookup);
  const other={...page,facts:'{}'};assert.equal(attachLookup(other,restored.lastLookup),other);
});
test('only the question is retained for Excel uploads; local history has no executable draft or credentials',()=>{
  const key='sk-proj-'+'x'.repeat(30);
  const raw=writeChatHistory([{...question,content:'test\nprivate-cell-data',questionOnly:'test（已附 Excel）'},
    {...answer,content:key,reply:{text:'preview',draft:{rows:[],token:'private-token'}}}])!;
  for(const value of [key,'private-cell-data','private-token'])assert.ok(!raw.includes(value));
  const m=readChatHistory(raw).messages[1];
  assert.match(m.historyNote!,/不可确认/);assert.equal(m.reply?.draft,undefined);
  const forged=JSON.parse(raw);forged.messages[1].reply.workDraft={token:'bad',rows:[]};
  assert.equal(readChatHistory(JSON.stringify(forged)).messages[1].reply?.workDraft,undefined);
});
test('empty, corrupt or unsupported histories are harmless; retain the newest 100 messages',()=>{
  for(const s of [null,'{','{}','{"version":2,"messages":[]}'])assert.deepEqual(readChatHistory(s).messages,[]);
  assert.equal(writeChatHistory([]),null);
  const history=Array.from({length:105},(_,i)=>({...question,content:String(i)}));
  const messages=readChatHistory(writeChatHistory(history)).messages;
  assert.equal(messages.length,100);assert.equal(messages[0].content,'5');assert.equal(messages.at(-1)?.content,'104');
  const corrupt=JSON.stringify({version:1,messages:[{...answer,reply:{rankings:[{scope,leaderboard:[{}]}]}}]});
  assert.deepEqual(readChatHistory(corrupt).messages[0].reply?.rankings,[]);
});
test('a persistent conversation retains its first question and complete replies beyond the old tab limits',()=>{
  const turns=Array.from({length:121},(_,i)=>({...question,content:i+':'+ 'x'.repeat(9000)}));
  const restored=readChatHistory(writeChatHistory([...turns,answer],{selection,lookup},true),true);
  assert.deepEqual(restored.messages.map(m=>m.content),[...turns,answer].map(m=>m.content));
  assert.deepEqual(restored.messages.at(-1)?.reply?.rankings,[ranking]);
  assert.deepEqual(restored.lastLookup,{selection,lookup});
});
test('persistent history keeps drafts inert and excludes raw Excel rows and credentials',()=>{
  const key='sk-proj-'+'a'.repeat(30);
  const raw=writeChatHistory([{...question,content:'带有 private-cell-data 的文件',questionOnly:'查账'},
    {...answer,content:key,reply:{text:'preview',workDraft:{rows:[],token:'one-time-token'}}}],undefined,true)!;
  for(const value of [key,'private-cell-data','one-time-token'])assert.ok(!raw.includes(value));
  const restored=readChatHistory(raw,true);
  assert.equal(restored.messages[0].content,'查账');
  assert.match(restored.messages[1].historyNote!,/不可确认/);
  assert.equal(restored.messages[1].reply?.workDraft,undefined);
});
