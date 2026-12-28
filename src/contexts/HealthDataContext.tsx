"use client";

import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { fetchHealthMetricsRangeWithStatus } from "@/services/healthMetrics";
import { watchHealthStored } from "@/utils/healthSyncEvents";
import { metricsInCacheRange, type CoveredRange } from "@/utils/healthMetricsCache";
import { HealthMetricsStore } from "@/utils/healthMetricsStore";

const HealthDataContext = createContext<HealthMetricsStore | null>(null);
const HealthActivityContext = createContext(false);

interface HealthDataProviderProps {
  children: React.ReactNode;
  uid: string;
  sessionEpoch: number;
  isSessionCurrent: (epoch: number) => boolean;
  healthActive: boolean;
}

export function HealthDataProvider(props: HealthDataProviderProps) {
  return <HealthDataOwner key={`${props.uid}:${props.sessionEpoch}`} {...props} />;
}

function HealthDataOwner({ children, uid, sessionEpoch, isSessionCurrent, healthActive }: HealthDataProviderProps) {
  // The shell contains no metric cache. Only mounted Health consumers subscribe
  // or request data; resident Health updates cannot recompute training pages.
  const [store] = useState(() => new HealthMetricsStore(uid, fetchHealthMetricsRangeWithStatus, () => isSessionCurrent(sessionEpoch)));
  useLayoutEffect(() => {
    store.activate(false);
    return () => store.retire();
  }, [store]);
  useLayoutEffect(() => watchHealthStored(uid, store.healthStored), [store, uid]);
  useLayoutEffect(() => { store.setActive(healthActive); }, [healthActive, store]);
  return (
    <HealthDataContext.Provider value={store}>
      <HealthActivityContext.Provider value={healthActive}>{children}</HealthActivityContext.Provider>
    </HealthDataContext.Provider>
  );
}

export function useHealthActivity() { return useContext(HealthActivityContext); }

export function useHealthData() {
  const store = useContext(HealthDataContext);
  if (!store) throw new Error("useHealthData must be used within HealthDataProvider");
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { ...snapshot, ensureRange: store.ensureRange };
}

/** Independently subscribe to a displayed period. Changing the selection
 * retires both its cache and outstanding requests, including on owner change. */
export function useHealthReportRange(uid: string | null, range: CoveredRange | null) {
  const parent = useContext(HealthDataContext);
  if (!parent) throw new Error("Health reports require HealthDataProvider");
  const start = range?.start, end = range?.end;
  const store = useMemo(() => start && end ? parent.forReport({ start, end }) : parent, [parent, start, end]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => {
    if (!uid || !start || !end) return;
    store.activate(true);
    const stop = watchHealthStored(uid, store.healthStored);
    void store.ensureRange({ start, end });
    return () => { stop(); store.retire(); };
  }, [store, uid, start, end]);
  const pending = !snapshot.cache || snapshot.pendingRanges.length > 0;
  return {
    metrics: range && !pending && !snapshot.error ? metricsInCacheRange(snapshot.cache, range) : null,
    error: !!range && !pending && !!snapshot.error,
    retry: () => { if (range && uid) void store.ensureRange(range, true); },
  };
}
