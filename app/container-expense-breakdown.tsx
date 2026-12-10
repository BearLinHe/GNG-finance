import { ChevronRight } from "lucide-react";
import { groupContainerExpenses, type ExpenseDisplayLine } from "@/lib/container-expense-groups";
import { money } from "@/lib/money";
import styles from "./container-expense-breakdown.module.css";

function Total({ cents, pending }: { cents: number | null; pending: number }) {
  return <span className={styles.total}>
    {pending > 0 && <small>{pending} 笔待核对</small>}
    {cents !== null && <strong>{money(cents / 100)}</strong>}
  </span>;
}

export default function ContainerExpenseBreakdown({ lines }: { lines: ExpenseDisplayLine[] }) {
  if (!lines.length) return <div className="inspector-empty">暂无本柜支出明细</div>;
  return <div className={styles.breakdown} aria-label="本柜支出分类">
    {groupContainerExpenses(lines).map(group => <section key={group.label} aria-label={group.label}>
      <div className={styles.heading}><h5>{group.label}</h5><Total {...group}/></div>
      {group.items.map(item => <details key={item.label} className={styles.item}>
        <summary>
          <ChevronRight size={15} aria-hidden="true"/>
          <span className={styles.label}>{item.label}<small>{item.count} 笔</small></span>
          <Total {...item}/>
        </summary>
        <div className={styles.rows}>
          <div className="matched-expense-columns" aria-hidden="true"><span>费用项目</span><span>计入依据</span><span>计入金额</span></div>
          {item.rows.map(line => <div key={line.key} className={"matched-expense-row" + (line.cents === null ? " unmatched" : "")}>
            <strong className="matched-expense-name">{line.label}</strong>
            <span className="matched-expense-basis">{line.basis}</span>
            <div className="matched-expense-amount">
              {line.cents !== null && line.unitAmount !== undefined && line.quantity !== undefined &&
                <small>{money(line.unitAmount)} × {line.quantity}</small>}
              <strong>{line.cents === null ? "待核对" : money(line.cents / 100)}</strong>
            </div>
          </div>)}
        </div>
      </details>)}
    </section>)}
  </div>;
}
