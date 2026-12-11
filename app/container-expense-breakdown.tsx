import { ChevronRight } from "lucide-react";
import { expensePalletBreakdown, groupContainerExpenses, type ExpenseDisplayLine } from "@/lib/container-expense-groups";
import { money } from "@/lib/money";
import styles from "./container-expense-breakdown.module.css";

function Total({ cents, pending }: { cents: number | null; pending: number }) {
  return <span className={styles.total}>
    {pending > 0 && <small>{pending} 笔待核对</small>}
    {cents !== null && <strong>{money(cents / 100)}</strong>}
  </span>;
}

function ExpenseRows({ rows }: { rows: ExpenseDisplayLine[] }) {
  const details = rows.map(line => ({ line, pallets: expensePalletBreakdown(line) }));
  const showPallets = details.some(row => row.pallets !== null);
  return <div className={styles.rows}>
    <table className={styles.table}>
      <thead><tr>
        <th scope="col">费用项目</th><th scope="col">计入依据</th>
        {showPallets && <>
          <th scope="col" className={styles.numeric}>排车板数<small>本柜 / 总板数</small></th>
          <th scope="col" className={styles.numeric}>单板均价</th>
        </>}
        <th scope="col" className={styles.numeric}>计入金额</th>
      </tr></thead>
      <tbody>{details.map(({ line, pallets }) => <tr key={line.key} className={line.cents === null ? styles.unmatched : undefined}>
        <th scope="row">{line.label}</th>
        <td className={styles.basis}>{(pallets?.basis ?? line.basis) || "—"}</td>
        {showPallets && <>
          <td className={styles.numeric}>{pallets ? pallets.container + "/" + pallets.total : "—"}</td>
          <td className={styles.numeric}>{pallets?.averageUsd != null ? money(pallets.averageUsd) : "—"}</td>
        </>}
        <td className={styles.numeric}>
          {line.cents !== null && line.unitAmount !== undefined && line.quantity !== undefined &&
            <small>{money(line.unitAmount)} × {line.quantity}</small>}
          <strong className={styles.amount}>{line.cents === null ? line.pendingLabel||"待核对" : money(line.cents / 100)}</strong>
        </td>
      </tr>)}</tbody>
    </table>
  </div>;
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
          {item.rows.length===1&&item.cents===null&&item.rows[0].pendingLabel
            ? <span className={styles.total}>{item.rows[0].pendingLabel}</span> : <Total {...item}/>}
        </summary>
        <ExpenseRows rows={item.rows}/>
      </details>)}
    </section>)}
  </div>;
}
