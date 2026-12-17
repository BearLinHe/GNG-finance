"use client";
import { useId } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown } from "lucide-react";
import { comparisons, completionStates, profitMetrics, type Comparison, type ProfitMetric, type ProfitMetricQuery } from "@/lib/profit-metrics";
import styles from "./profit-metric-controls.module.css";
import {nonAmazonShareLabel,type MixSite,type DestinationMetrics} from "@/lib/container-destination-mix";

const metricLabels=(site:MixSite)=>({nonAmazonPct:nonAmazonShareLabel(site),completionPct:"完成度",netProfit:"净盈亏"});
const completionTitle = "仓点总板数 ÷ 已派送板数";
type Controls = {query: ProfitMetricQuery; onChange: (query: ProfitMetricQuery) => void;site?:MixSite};

export function ProfitSortHeader({metric, query, onChange,site="oak"}: Controls & {metric: ProfitMetric}) {
  const labels=metricLabels(site);
  const current = query.sort === metric ? query.dir : null;
  const Icon = current === "asc" ? ArrowUp : current === "desc" ? ArrowDown : ArrowUpDown;
  const next = current === "asc" ? "desc" : "asc";
  return <button type="button" className={styles.sort} data-active={Boolean(current)}
    title={metric === "completionPct" ? completionTitle : undefined}
    aria-label={labels[metric] + (current ? (current === "asc" ? "，当前升序" : "，当前降序") : "") + (next === "asc" ? "，点击升序排列" : "，点击降序排列")}
    onClick={() => onChange({...query, sort: metric, dir: next})}>
    {labels[metric]} <Icon size={14} aria-hidden="true"/>
  </button>;
}

export function CompletionCell({row}: {row:Partial<DestinationMetrics>}) {
  const {completionPct, dispatchedPallets, totalPallets} = row;
  if (totalPallets == null || dispatchedPallets == null) return <span className="muted" title="仓点板数不完整">—</span>;
  return <div className={styles.completion} title={completionTitle}>
    <strong data-complete={dispatchedPallets === totalPallets}>{completionPct == null ? "未派送" : completionPct.toFixed(1)+"%"}</strong>
    <small>共 {totalPallets} 板 · 已派 {dispatchedPallets}</small>
  </div>;
}

export function completionColumn<T extends DestinationMetrics>(query:ProfitMetricQuery, onChange:Controls["onChange"]):ColumnDef<T> {
  return {id:"completionPct", header:()=><ProfitSortHeader metric="completionPct" query={query} onChange={onChange}/>,
    cell:({row})=><CompletionCell row={row.original}/>};
}

export function ProfitMetricFilters({query, onChange,site="oak",metrics=profitMetrics}: Controls & {metrics?:readonly ProfitMetric[]}) {
  const labels=metricLabels(site);
  const id = useId();
  return <div className={styles.filters} role="group" aria-label="占比、完成度和盈亏筛选">
    {metrics.map(metric => {
      const {op, value} = query[metric];
      const stateOnly = metric === "completionPct" && Object.hasOwn(completionStates, value);
      const set = (changes: Partial<ProfitMetricQuery[typeof metric]>) =>
        onChange({...query, [metric]: {...query[metric], ...changes}});
      return <div className={styles.field} role="group" aria-label={labels[metric]} key={metric}>
        <label htmlFor={id+metric}>{labels[metric]}{metric === "nonAmazonPct" && <small>按板数</small>}</label>
        <div className={styles.control} data-active={value !== ""}>
          <div className={styles.operator} data-state={stateOnly}>
            <select id={stateOnly?id+metric:undefined} aria-label={labels[metric] + "条件"} value={stateOnly ? value : op} onChange={e => {
              const choice = e.target.value;
              if (Object.hasOwn(completionStates, choice)) set({value: choice});
              else set({op: choice as Comparison, value: stateOnly ? "" : value});
            }}>
              {Object.entries(comparisons).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
              {metric==="completionPct" && Object.entries(completionStates).map(([key,text])=><option key={key} value={key}>{text}</option>)}
            </select>
            <ChevronDown size={13} aria-hidden="true"/>
          </div>
          {!stateOnly && <><input id={id+metric} aria-label={labels[metric] + "阈值"} aria-describedby={id+metric+"-unit"} type="number" step="any"
            placeholder="不限" value={value} onChange={e => set({value: e.target.value})}/>
          <span className={styles.unit} id={id+metric+"-unit"}>{metric === "netProfit" ? "USD" : "%"}</span></>}
        </div>
      </div>;
    })}
  </div>;
}
