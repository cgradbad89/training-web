"use client";

import { useEffect, useState } from "react";
import { readQualifiedWorkoutSummary } from "@/lib/garmin/readQualifiedWorkoutSummary";
import type {
  QualifiedWorkoutDetailResponse,
  QualifiedWorkoutDetailScope,
} from "@/utils/reporting/qualifiedWorkoutDetail";

/**
 * Pass null whenever the view, verified session or capability is unavailable.
 * Capture a fresh scope before re-opening or changing any binding, and keep
 * the verified session's token getter stable for the duration of that scope.
 */
export function useQualifiedWorkoutDetail(
  scope: QualifiedWorkoutDetailScope | null,
  token: () => Promise<string | undefined>,
): QualifiedWorkoutDetailResponse | null {
  const [completed, setCompleted] = useState<QualifiedWorkoutDetailResponse | null>(null);
  if (completed && completed.scope !== scope) setCompleted(null);

  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    // Let an immediate Strict Mode cleanup cancel before the adapter requests a token.
    void Promise.resolve().then(async () => {
      const summary = await readQualifiedWorkoutSummary({
        enabled: true,
        workoutId: scope.workoutId,
        signal: controller.signal,
        token,
      });
      if (!controller.signal.aborted) setCompleted({ scope, summary });
    });
    return () => controller.abort();
  }, [scope, token]);

  return scope && completed?.scope === scope ? completed : null;
}
