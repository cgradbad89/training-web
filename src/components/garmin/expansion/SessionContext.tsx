import type { SessionReview } from "@/lib/garmin/expansion/session.server";
import type { DetailIdentity } from "@/types/workoutDetail";
import { sameWorkoutDetail } from "@/utils/workoutAnalysisRevision";
import { quantity } from "./DailyContext";
import styles from "./Evidence.module.css";

function SetList({ sets }: Pick<SessionReview, "sets">) {
  if (sets?.status !== "available") return <p>{sets?.status === "conflict"
    ? "Set references or times disagree. The original session remains available."
    : "No verified set messages. Planned steps cannot establish completed sets."}</p>;
  return <>
    <h3>Recorded sets</h3>
    <dl className={styles.grid}>
      <div><dt>Work</dt><dd>{sets.workMs === undefined ? "Unavailable" : quantity(sets.workMs / 1000, "s")}</dd></div>
      <div><dt>Rest</dt><dd>{sets.restMs === undefined ? "Unavailable" : quantity(sets.restMs / 1000, "s")}</dd></div>
      <div><dt>Unassigned time</dt><dd>{quantity(sets.uncoveredMs / 1000, "s")}</dd></div>
    </dl>
    <details>
      <summary>View {sets.rows.length} recorded intervals</summary>
      <ol>{sets.rows.map(row => <li key={row.offsetMs}>
        <strong>{row.type === "rest" ? "Rest" : row.exercise ?? "Work · exercise unavailable"}</strong>
        <p>Start +{quantity(row.offsetMs / 1000, "s")} · {quantity(row.durationMs / 1000, "s")}</p>
        {row.type === "active" && <dl className={styles.grid}>
          <div><dt>Reps</dt><dd>{quantity(row.repetitions, "")}</dd></div>
          <div><dt>Recorded weight</dt><dd>{row.weightKg === undefined ? "Unavailable" : row.weightKg + " kg"}</dd></div>
        </dl>}
      </li>)}</ol>
    </details>
    <p>Times follow the session clock. Gaps remain unassigned. Exercise labels come from the device.</p>
  </>;
}

/** Synthetic display only. Re-evaluate selection and retirement before mounting it. */
export function SessionContext({ session, selected }: { session?: SessionReview; selected?: DetailIdentity }) {
  if (!session || !selected || !sameWorkoutDetail(selected, session.identity)) return null;
  const { run, calories } = session;
  const data = run?.performance;
  const zones = data?.zones;
  return <section className={styles.group} aria-label="Garmin session details">
    <div className={styles.card}>
      <h2>Garmin · {run ? "Running" : session.kind === "strength" ? "Strength" : "Pilates"}</h2>
      <p>Garmin start · <time dateTime={session.startUtc}>{session.startUtc.slice(0, 10)} {session.startUtc.slice(11, 19)} UTC</time></p>
      <p>Original recording · {quantity(session.timerSeconds, "s")} on timer · {quantity(session.elapsedSeconds, "s")} elapsed</p>
      {calories ? <>
        <h3>Workout energy</h3>
        <dl className={styles.grid}>
          <div><dt>Active</dt><dd>{calories.active} kcal</dd></div>
          <div><dt>Resting</dt><dd>{calories.resting} kcal</dd></div>
          <div><dt>Total</dt><dd>{calories.total} kcal</dd></div>
        </dl>
        <p>{calories.basis === "published" ? "Published session" : "Original file · proposed calculation"} · Active equals total minus resting.</p>
      </> : <p>Verified workout energy unavailable.</p>}
      {!run && <SetList sets={session.sets} />}
      {run && <>
        <h3>Recorded running metrics</h3>
        <dl className={styles.grid}>
          <div><dt>Average cadence</dt><dd>{quantity(run.cadenceSpm, "spm")}</dd></div>
          <div><dt>Average power</dt><dd>{quantity(run.meanWatts, "W")}</dd></div>
          <div><dt>Peak power</dt><dd>{quantity(run.peakWatts, "W")}</dd></div>
        </dl>
        <p>Of {run.records} records, cadence appears in {run.cadenceObservations ?? "an unknown number"} and power in {run.powerObservations ?? "an unknown number"}.</p>
        <p>{run.perKg ? "Local comparison · " + quantity(run.perKg.value, "W/kg") + " · measured weight in " +
          run.perKg.unit + " on " + run.perKg.date : "W/kg needs verified weight measured by the start of the run."}</p>
        {data && <>
          <h3>Garmin performance</h3>
          <dl className={styles.grid}>
            <div><dt>Aerobic Training Effect</dt><dd>{quantity(data.aerobic, "/ 5")}</dd></div>
            <div><dt>Anaerobic Training Effect</dt><dd>{quantity(data.anaerobic, "/ 5")}</dd></div>
            <div><dt>FIT training load</dt><dd>{quantity(data.exerciseLoad, "")}</dd></div>
            <div><dt>Peak cadence</dt><dd>{quantity(data.maxSpm, "spm")}</dd></div>
          </dl>
          <p>The FIT load value is a candidate for comparison with Garmin Exercise Load. Training Web load stays separate.</p>
          {zones ? <details><summary>Recorded power zones · FTP {zones.ftp} W</summary>
            <dl className={styles.grid}>{zones.durations.map((ms, i) => <div key={i}>
              <dt>{i ? "Zone " + i : "Below zone 1"} · {i ? zones.highWatts[i - 1] + 1 : 0}{i === 5 ? "+" : "–" + zones.highWatts[i]} W</dt>
              <dd>{quantity(ms / 1000, "s")}</dd></div>)}
              <div><dt>Unassigned</dt><dd>{quantity(zones.uncoveredMs / 1000, "s")}</dd></div>
            </dl></details> : <p>Verified session power zones unavailable.</p>}
        </>}
      </>}
    </div>
  </section>;
}
