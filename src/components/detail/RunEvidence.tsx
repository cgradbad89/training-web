import type { HealthWorkout } from "@/types/healthWorkout";
import type { DetailProjection } from "@/types/workoutDetail";
import { runComparisonEvidence } from "@/utils/trainingQualityObservations";
import { settledGarminIdentity } from "@/utils/garminWorkout";
import { DetailMetric } from "./DetailPrimitives";
import s from "./detail.module.css";

function measured(n?: number): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

/** Only the full settled response carries session values. Never substitute
 * a lap, sample peak, cadence estimate or the absence of an older extension. */
export function RunningMetrics({ run, projection, loading, changed }: {
  run: HealthWorkout;
  projection?: DetailProjection;
  loading: boolean;
  changed: boolean;
}) {
  const supported = run.isRunLike && !!settledGarminIdentity(run);
  const summary = supported && !changed && !loading ? projection?.runningDynamics : undefined;
  const missing = !supported ? "Unsupported" : changed ? "Recording changed" :
    loading ? "Loading…" : !projection ? "Detail unavailable" :
      !summary || typeof summary !== "object" || Array.isArray(summary) ? "Unavailable" : "Not recorded";
  const { avgPowerW, maxPowerW } = summary ?? {};
  const invalidPair = measured(avgPowerW) && measured(maxPowerW) && avgPowerW > maxPowerW;
  function metric(label: string, n: number | undefined, unit: string, digits: number, invalid = false) {
    return !invalid && measured(n)
      ? <DetailMetric label={label} value={n.toFixed(digits)} unit={unit} />
      : <DetailMetric label={label} value={n === undefined ? missing : "Unavailable"} unavailable />;
  }
  return (
    <div className={s.metrics}>
      {metric("Average power", avgPowerW, "W", 0, invalidPair)}
      {metric("Max power", maxPowerW, "W", 0, invalidPair)}
      <DetailMetric
        label="Cadence"
        value={run.cadenceSPM != null ? Math.round(run.cadenceSPM) : "Unavailable"}
        unit={run.cadenceSPM != null ? "spm" : undefined}
        unavailable={run.cadenceSPM == null}
      />
      {metric("Step length", summary?.stepLengthM, "m", 2)}
      {metric("Ground contact", summary?.groundContactMs, "ms", 1)}
      {metric("Vertical oscillation", summary?.verticalOscillationCm, "cm", 1)}
      {metric("Vertical ratio", summary?.verticalRatioPct, "%", 1)}
    </div>
  );
}

export function detailDurability({ run, corrected, excluded, unavailable }: {
  run: HealthWorkout;
  corrected: boolean;
  excluded: boolean;
  unavailable: string | null;
}) {
  const blocked = unavailable ?? (excluded ? "Excluded from training history" :
    !run.isRunLike ? "Outside the running cohort" : null);
  if (blocked) return { reason: blocked, value: null };
  const { durability, unfinished } = runComparisonEvidence(run, corrected, new Date());
  const reason = unfinished ? "Run unfinished" :
    !Number.isFinite(run.distanceMiles) || run.distanceMiles <= 0 ? "Run distance unavailable" :
    !durability.candidate ? "Long-run durability requires at least 6 miles" : durability.reason;
  const value = durability.valuePct;
  if (reason || value == null) return { reason: reason ?? "HR drift unavailable", value: null };
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return { reason: null, value: sign + Math.abs(value).toFixed(1) + "%" };
}
