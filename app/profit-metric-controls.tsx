"use client";
import { useId } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown } from "lucide-react";
import { comparisons, profitMetrics, type Comparison, type ProfitMetric, type ProfitMetricQuery } from "@/lib/profit-metrics";
import styles from "./profit-metric-controls.module.css";
import {nonAmazonShareLabel,type MixSite} from "@/lib/container-destination-mix";

const metricLabels=(site:MixSite)=>({nonAmazonPct:nonAmazonShareLabel(site),netProfit:"净盈亏"});
type Controls = {query: ProfitMetricQuery; onChange: (query: ProfitMetricQuery) => void;site?:MixSite};

export function ProfitSortHeader({metric, query, onChange,site="oak"}: Controls & {metric: ProfitMetric}) {
  const labels=metricLabels(site);
  const current = query.sort === metric ? query.dir : null;
  const Icon = current === "asc" ? ArrowUp : current === "desc" ? ArrowDown : ArrowUpDown;
  const next = current === "asc" ? "desc" : "asc";
  return <button type="button" className={styles.sort} data-active={Boolean(current)}
    aria-label={labels[metric] + (current ? (current === "asc" ? "，当前升序" : "，当前降序") : "") + (next === "asc" ? "，点击升序排列" : "，点击降序排列")}
    onClick={() => onChange({...query, sort: metric, dir: next})}>
    {labels[metric]} <Icon size={14} aria-hidden="true"/>
  </button>;
}

export function ProfitMetricFilters({query, onChange,site="oak",metrics=profitMetrics}: Controls & {metrics?:readonly ProfitMetric[]}) {
  const labels=metricLabels(site);
  const id = useId();
  return <div className={styles.filters} role="group" aria-label="占比和盈亏筛选">
    {metrics.map(metric => {
      const {op, value} = query[metric];
      const set = (changes: Partial<ProfitMetricQuery[typeof metric]>) =>
        onChange({...query, [metric]: {...query[metric], ...changes}});
      return <div className={styles.field} role="group" aria-label={labels[metric]} key={metric}>
        <label htmlFor={id+metric}>{labels[metric]}{metric === "nonAmazonPct" && <small>按板数</small>}</label>
        <div className={styles.control} data-active={value !== ""}>
          <div className={styles.operator}>
            <select aria-label={labels[metric] + "条件"} value={op} onChange={e => set({op: e.target.value as Comparison})}>
              {Object.entries(comparisons).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            </select>
            <ChevronDown size={13} aria-hidden="true"/>
          </div>
          <input id={id+metric} aria-label={labels[metric] + "阈值"} aria-describedby={id+metric+"-unit"} type="number" step="any"
            placeholder="不限" value={value} onChange={e => set({value: e.target.value})}/>
          <span className={styles.unit} id={id+metric+"-unit"}>{metric === "nonAmazonPct" ? "%" : "USD"}</span>
        </div>
      </div>;
    })}
  </div>;
}
