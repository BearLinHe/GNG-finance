'use client';

import { createContext, useContext } from 'react';

export const TransportSite = createContext<'OAK' | 'SAV'>('OAK');

const settings = {
  OAK: { site: 'OAK', api: '/api/oak-', timeZone: 'America/Los_Angeles' },
  SAV: { site: 'SAV', api: '/api/sav-transport/', timeZone: 'America/New_York' }
} as const;

export function useTransport() {
  return settings[useContext(TransportSite)];
}
