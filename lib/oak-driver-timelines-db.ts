import type { PoolClient } from 'pg';
import { effectiveDriverTimelines, type DriverTimeline } from './oak-driver-accounting';
import type { OakVehicle } from './oak-vehicles';
import { isSavTransport } from './transport-db';

export async function getTimelines(client: PoolClient, vehicles: OakVehicle[]): Promise<DriverTimeline[]> {
  const exists = (await client.query<{ present: boolean }>(`select to_regclass('oak_driver_vehicle_timelines') is not null as present`)).rows[0].present;
  const timelines = exists ? (await client.query<DriverTimeline>(`select driver_key as "driverKey",version,uses from oak_driver_vehicle_timelines`)).rows : [];
  return isSavTransport() ? timelines : effectiveDriverTimelines(timelines, vehicles);
}
