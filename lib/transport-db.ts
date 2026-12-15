import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
import { ensureSystemSchema, withSystemClient } from './system-db';
import { appendTransportSchema } from './transport-schema';

// Only the SAV route can set this scope. A query parameter or a form field
// cannot change ledgers, and nested reads (e.g. settlement previews) inherit it.
const savScope = new AsyncLocalStorage<true>();
export const runSavTransport = <T>(fn: () => T) => savScope.run(true, fn);
export const isSavTransport = () => savScope.getStore() === true;
export const transportSite = () => isSavTransport() ? 'SAV' as const : 'OAK' as const;
export const transportTimeZone = () => isSavTransport() ? 'America/New_York' : 'America/Los_Angeles';

let savReady: Promise<void> | undefined;
const useSav = 'set local search_path = sav_transport, pg_catalog';

async function initSav() {
  const statements: string[] = [];
  appendTransportSchema(sql => statements.push(sql));
  await withSystemClient(async client => {
    try {
      await client.query(`begin;
        select pg_advisory_xact_lock(19431, 1080);
        create schema if not exists sav_transport;
        ${useSav};
        ${statements.join(';\n')};
        create table if not exists oak_driver_vehicle_timelines (
          driver_key text primary key, version integer not null, uses jsonb not null
        );
        commit`);
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  });
}

type Mode = 'begin' | 'begin isolation level repeatable read' | 'begin isolation level repeatable read read only';

// SET LOCAL is transaction-scoped, including on a pooled connection. Deliberately
// omit public: a missing SAV table must fail rather than read or write OAK rows.
export async function withTransportClient<T>(fn: (client: PoolClient) => Promise<T>, mode?: Mode, options?: { initOak: boolean }) {
  const sav = isSavTransport();
  if (sav) await (savReady ??= initSav().catch(error => { savReady = undefined; throw error; }));
  else if (options?.initOak !== false) await ensureSystemSchema();
  if (!sav && !mode) return withSystemClient(fn);
  return withSystemClient(async client => {
    try {
      await client.query(sav ? `${mode ?? 'begin'}; ${useSav}` : mode!);
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  });
}
