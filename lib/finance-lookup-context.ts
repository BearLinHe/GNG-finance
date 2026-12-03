import type { AssistantPage, ContainerLookup } from './finance-assistant';

function fields(value:unknown):Record<string,unknown> {
  return value && typeof value==='object' && !Array.isArray(value)?value as Record<string,unknown>:{};
}
function facts(page?:AssistantPage) {
  try{return fields(JSON.parse(page?.facts??'{}'));}catch{return {};}
}
export function lookupSelection(page:AssistantPage) {
  return JSON.stringify([page.module,page.title,facts(page).筛选条件??null]);
}
export function attachLookup(page:AssistantPage,last?:{selection:string;lookup:ContainerLookup}) {
  if(page.module!=='external'||!last||last.selection!==lookupSelection(page))return page;
  return {...page,facts:JSON.stringify({...facts(page),上次单柜查账:last.lookup})};
}
export function lookupFilters(args:Record<string,unknown>,page?:AssistantPage,current?:ContainerLookup) {
  const snapshot=facts(page),selected=fields(snapshot.筛选条件),previous=fields(current??snapshot.上次单柜查账);
  const base={...selected,...fields(previous.scope)};
  const filters:Record<string,unknown>={...args};
  for(const key of ['dateField','operationMode','customerName','search'])filters[key]=args[key]??base[key]??null;
  if(args.dateFrom==null && args.dateTo==null){
    filters.dateFrom=base.dateFrom??null;filters.dateTo=base.dateTo??null;
  }
  const sameScope=Object.keys(fields(previous.scope)).every(k=>filters[k]===base[k]||(!filters[k]&&!base[k]));
  const containerNumber=args.containerNumber??(sameScope?previous.containerNumber:null);
  const sameContainer=sameScope&&containerNumber===previous.containerNumber;
  const point=args.point??(sameContainer&&(!args.ref||args.ref===previous.ref)?previous.point:null);
  return {filters,containerNumber,point,ref:args.ref??(sameContainer&&point===previous.point?previous.ref:null)};
}
