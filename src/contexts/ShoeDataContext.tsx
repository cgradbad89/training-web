"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useAppData } from "@/contexts/AppDataContext";
import { persistNewShoeAssignments, subscribeShoes, type ShoeAssignmentData } from "@/services/shoes";
import type { RunningShoe, RuleShoeAssignments } from "@/types/shoe";
import { planShoeAssignments, resolvePersistedShoeAssignments } from "@/utils/shoeAutoAssign";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";

const emptyAutomatic: RuleShoeAssignments = {};
const emptyAssignments = {};
const emptyShoes: RunningShoe[] = [];
const ShoeDataContext = createContext({
  retry: () => {},
  shoes: emptyShoes,
  automatic: emptyAutomatic,
  manual: emptyAssignments as Record<string, string | null>,
  assignments: emptyAssignments as Record<string, string | null>,
  loading: false,
  error: null as string | null,
  /** A source that failed before its first value. Its empty fallback is not data. */
  shoesFailed: false,
  assignmentsFailed: false,
});

export function ShoeDataProvider({ uid, active, sessionEpoch, isSessionCurrent, children }: {
  uid: string;
  active: boolean;
  sessionEpoch?: number;
  isSessionCurrent?: (epoch: number) => boolean;
  children: React.ReactNode;
}) {
  const isCurrent = useCallback(
    () => sessionEpoch == null || (isSessionCurrent?.(sessionEpoch) ?? true),
    [sessionEpoch, isSessionCurrent],
  );
  const { workouts, overrides, workoutsResolution, overridesResolution } = useAppData();
  const [shoes, setShoes] = useState<RunningShoe[] | null>(null);
  const [data, setData] = useState<ShoeAssignmentData | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [writeAttempt, setWriteAttempt] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    let current = true;
    const unsubscribe = subscribeShoes(
      uid,
      (value) => { if (current && isCurrent()) setShoes(value); },
      (value) => { if (current && isCurrent()) setData(value); },
      (error) => {
        if (!current || !isCurrent()) return;
        console.error("[Shoes] Unable to load assignments", error);
        setLoadError("Shoe assignments could not be loaded. Refresh to try again.");
      },
    );
    return () => { current = false; unsubscribe(); };
  }, [uid, active, isCurrent, readAttempt]);

  const shouldProcess = useMemo(() => {
    if (!active || loadError || !shoes || !data ||
        workoutsResolution !== "success" || overridesResolution !== "success") return false;
    const options = { overrides, removedAt: data.automatic.removedAt };
    const { additions } = planShoeAssignments(
      selectEffectiveWorkouts(workouts, overrides),
      shoes, data.manual, data.automatic.assignments ?? emptyAutomatic, options,
    );
    return Object.keys(additions).length > 0;
  }, [active, loadError, shoes, data, workouts, overrides, workoutsResolution, overridesResolution]);

  useEffect(() => {
    if (!shouldProcess || !shoes) return;

    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const process = async () => {
      if (!current || !isCurrent()) return;
      try {
        await persistNewShoeAssignments(
          uid, shoes.map((shoe) => shoe.id), { workouts, overrides }, () => current && isCurrent(),
        );
        if (current) setWriteError(null);
      } catch (error) {
        if (!current) return;
        console.error("[Shoes] Unable to save automatic assignments", error);
        setWriteError("Automatic shoe assignments could not be saved. The app will retry.");
        retry = setTimeout(process, 30_000);
      }
    };
    void process();
    return () => { current = false; clearTimeout(retry); };
  }, [uid, isCurrent, shouldProcess, shoes, workouts, overrides, writeAttempt]);

  const retry = useCallback(() => {
    if (!active || !isCurrent()) return;
    if (loadError) {
      setShoes(null);
      setData(null);
      setLoadError(null);
      setReadAttempt(value => value + 1);
    } else if (writeError) {
      setWriteError(null);
      setWriteAttempt(value => value + 1);
    }
  }, [active, isCurrent, loadError, writeError]);

  const automatic = data?.automatic.assignments ?? emptyAutomatic;
  const assignments = useMemo(
    () => resolvePersistedShoeAssignments(automatic, data?.manual ?? emptyAssignments),
    [automatic, data],
  );
  const loading = (!shoes || !data) && !loadError;
  const error = loadError ?? (shouldProcess ? writeError : null);
  const shoesFailed = !!loadError && !shoes;
  const assignmentsFailed = !!loadError && !data;
  const value = useMemo(() => ({
    retry, shoes: shoes ?? emptyShoes, automatic, assignments,
    manual: data?.manual ?? emptyAssignments, loading, error, shoesFailed, assignmentsFailed,
  }), [retry, shoes, automatic, assignments, data, loading, error, shoesFailed, assignmentsFailed]);
  return <ShoeDataContext.Provider value={value}>{children}</ShoeDataContext.Provider>;
}

export function useShoeData() {
  return useContext(ShoeDataContext);
}
