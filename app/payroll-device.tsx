'use client';

import { useState } from 'react';
import { LockKeyhole, RefreshCw } from 'lucide-react';
import { json } from './oak-income-controls';
import styles from './transport-payops.module.css';

export default function PayrollDevice({refresh}: {refresh:()=>void}) {
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function identify() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/payroll-device', {method:'POST', cache:'no-store', redirect:'error'});
      const device = await json<{id:string}>(response);
      setId(device.id);
      refresh();
    } catch {
      setError('无法读取浏览器编号，请重试');
    } finally { setBusy(false); }
  }
  return <div className={styles.device}>
    {error && <span role="alert">{error}</span>}
    {id ? <>
      <span>待财务授权 · 浏览器编号 <code>{id}</code></span>
      <button className={styles.action} onClick={refresh}><RefreshCw size={14}/>重新查看</button>
    </> : <button className={styles.action} disabled={busy} onClick={()=>void identify()}>
      <LockKeyhole size={14}/>查看工资金额</button>}
  </div>;
}
