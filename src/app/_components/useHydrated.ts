'use client';
import { useSyncExternalStore } from 'react';
const subscribe = () => () => undefined;
const ready = () => true;
const server = () => false;
/** Submit handlers must exist before a form can be used. */
export function useHydrated() {
  return useSyncExternalStore(subscribe, ready, server);
}
