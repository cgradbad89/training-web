import { settledGarminIdentity } from "@/utils/garminWorkout";
import { hasCurrentStoredLoad, resolveDisplayLoad } from "@/utils/trainingLoad";
import { Endurance, type EndurancePlan } from "./Endurance";
import Link from "next/link";
import { Activity, Layers, TrendingUp } from "lucide-react";
import type { HealthWorkout } from "@/types/healthWorkout";
import { CompactActivityRow } from "@/components/ui/redesign/CompactActivityRow";
import { MeasurementValue } from "@/components/ui/redesign/ReportingPrimitives";
import { formatDuration, formatPace } from "@/utils/pace";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { zoneBreakdownMatchesHrModel } from "@/utils/zoneBreakdown";
import { HR_ZONE_MODEL_VERSION } from "@/utils/zones";
import { weekStart, toLocalIsoDate } from "@/utils/dates";
import { miles, shortDate, type Remember } from "./planPresentation";
import styles from "./plan.module.css";

function RunList({ runs, group, remember }: { runs: HealthWorkout[]; group: string; remember: Remember }) {
  return (
    <ul>
      {runs.map((r) => {
        const key = group + ":" + r.workoutId;
        return (
          <li key={key}>
            <Link
              className="block"
              prefetch={false}
              data-activity-return={key}
              onNavigate={() => remember(key)}
              href={"/runs/" + encodeURIComponent(r.workoutId)}
            >
              <CompactActivityRow
                title={r.displayType || "Run"}
                icon={<Activity size={16} />}
                date={r.startDate}
                source={activitySourceLabel(r)}
                primary={miles(r.distanceMiles)}
                secondary={
                  [
                    r.durationSeconds > 0 &&
                      r.distanceMiles > 0 &&
                      formatPace(r.durationSeconds / r.distanceMiles) + " /mi",
                    r.avgHeartRate && r.avgHeartRate > 0 && Math.round(r.avgHeartRate) + " bpm",
                  ]
                    .filter(Boolean)
                    .join(" · ") || "Pace and HR unavailable"
                }
              />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function distanceBands(runs: HealthWorkout[]) {
  return [
    runs.filter((r) => r.distanceMiles >= 1 && r.distanceMiles < 3),
    runs.filter((r) => r.distanceMiles >= 3 && r.distanceMiles < 6),
    runs.filter((r) => r.distanceMiles >= 6),
  ];
}

export function RunTypes({
  anchors,
  buckets,
  pace,
  hr,
  purposes,
  all,
  remember,
  children,
  range,
}: {
  anchors?: { maxHr: number; restingHr: number };
  buckets: HealthWorkout[][];
  pace: string[];
  hr: string[];
  purposes: Map<string, string>;
  all: HealthWorkout[];
  remember: Remember;
  children: React.ReactNode;
  range: string;
}) {
  const labels = ["Short", "Medium", "Long"];
  const groups = Array.from(new Set(purposes.values()));
  return (
    <section id="run-types" className={styles.card}>
      <h2>
        <Layers size={18} aria-hidden />
        Performance by Run Type
      </h2>
      <p>{range} · Weighted pace and average measured session HR. Runs under one mile are outside these bands.</p>
      {buckets.map((bucket, i) => {
        const key = "band-" + i;
        const measured = bucket.filter((r) => Number.isFinite(r.avgHeartRate) && (r.avgHeartRate ?? 0) > 0).length;
        return (
          <details key={key} data-disclosure={key} className={styles.band}>
            <summary>
              <span>
                <b>
                  {labels[i]} · {bucket.length} runs
                </b>
                <small>{["1 to <3 mi", "3 to <6 mi", "6+ mi"][i]}</small>
              </span>
              <span>
                {bucket.length ? miles(bucket.reduce((s, r) => s + r.distanceMiles, 0)) : "—"}
                <small>Distance</small>
              </span>
              <span>
                {pace[i]}
                <small>Weighted pace</small>
              </span>
              <span>
                {hr[i]}
                <small>
                  Avg HR · {measured}/{bucket.length}
                </small>
              </span>
            </summary>
            {bucket.length ? (
              <>
                <p>
                  Training Web V2 load ·{" "}
                  {qualifiedLoads(bucket, anchors)
                    .map(
                      (l) =>
                        l.method +
                        " " +
                        (l.value == null ? "—" : Number(l.value.toFixed(1))) +
                        " (" +
                        l.count +
                        "/" +
                        bucket.length +
                        ")",
                    )
                    .join(" · ")}
                </p>
                <RunList runs={bucket} group={key} remember={remember} />
              </>
            ) : (
              <p>No recorded runs in this band.</p>
            )}
          </details>
        );
      })}
      {groups.length > 0 && (
        <details data-disclosure="purposes">
          <summary>Prescribed purpose · matched runs</summary>
          {groups.map((name) => {
            const runs = all.filter((r) => purposes.get(r.workoutId) === name);
            return (
              <details key={name} data-disclosure={"purpose-" + name}>
                <summary>
                  {name} · {runs.length}
                </summary>
                <RunList runs={runs} group={"purpose-" + name} remember={remember} />
              </details>
            );
          })}
          <p>Unmatched runs and entries without a recorded purpose remain unclassified.</p>
        </details>
      )}
      {children}
    </section>
  );
}

export function Trends({
  runs,
  range,
  remember,
  longRuns,
  schedule,
}: {
  runs: HealthWorkout[];
  range: string;
  remember: Remember;
  longRuns: HealthWorkout[];
  schedule?: EndurancePlan;
}) {
  const measured = runs.filter((r) => Number.isFinite(r.distanceMiles));
  const total = measured.reduce((s, r) => s + r.distanceMiles, 0);
  const longest = measured.reduce<HealthWorkout | null>(
    (a, b) => (!a || a.distanceMiles < b.distanceMiles ? b : a),
    null,
  );
  return (
    <section className={styles.card} id="trends">
      <h2>
        <TrendingUp size={18} aria-hidden />
        Recent Trends
      </h2>
      <p>{range}</p>
      {longest ? (
        <dl className={styles.stats}>
          <div>
            <dt>Distance</dt>
            <dd>{total.toFixed(1)} mi</dd>
          </div>
          <div>
            <dt>Runs</dt>
            <dd>{runs.length}</dd>
          </div>
          <div>
            <dt>Avg run distance</dt>
            <dd>{(total / measured.length).toFixed(1)} mi</dd>
          </div>
          <div>
            <dt>Longest run</dt>
            <dd>
              <Link
                prefetch={false}
                href={"/runs/" + encodeURIComponent(longest.workoutId)}
                data-activity-return="longest"
                onNavigate={() => remember("longest")}
              >
                {miles(longest.distanceMiles)}
              </Link>
            </dd>
            <small>{shortDate(longest.startDate)}</small>
          </div>
        </dl>
      ) : (
        <p>{runs.length ? "Recorded distances unavailable." : "No recorded runs in this window."}</p>
      )}
      {measured.length !== runs.length && (
        <p>
          Distance available for {measured.length} of {runs.length} runs.
        </p>
      )}
      <Endurance recorded={longRuns} schedule={schedule} remember={remember} />
    </section>
  );
}

export type Filters = { scope: string; membership: string; unit: string };
export const defaultFilters = { scope: "Running", membership: "All training", unit: "Percent" };

export function storedWeek(records: HealthWorkout[], anchors: { maxHr: number; restingHr: number }) {
  const covered = records.filter(
    (r) =>
      !r.publicationStatus &&
      zoneBreakdownMatchesHrModel(r.zoneBreakdown, anchors) &&
      r.zoneBreakdown?.hrZones.length === 5 &&
      [1, 2, 3, 4, 5].every((zone) =>
        r.zoneBreakdown?.hrZones.some((z) => z.zone === zone && Number.isFinite(z.seconds) && z.seconds >= 0),
      ),
  );
  const zones = [1, 2, 3, 4, 5].map((zone) =>
    covered.reduce((sum, r) => sum + (r.zoneBreakdown?.hrZones.find((z) => z.zone === zone)?.seconds ?? 0), 0),
  );
  const seconds = zones.reduce((s, n) => s + n, 0);
  return { covered: covered.length, zones, seconds, loads: qualifiedLoads(records, anchors) };
}

function qualifiedLoads(records: HealthWorkout[], anchors?: { maxHr: number; restingHr: number }) {
  // Native rows retain their stored-only policy. Published rows share detail's resolver.
  const published = anchors ? records.flatMap(row => {
    if (!settledGarminIdentity(row)) return [];
    const score = resolveDisplayLoad(row, anchors.maxHr, anchors.restingHr);
    const streamed = row.trainingLoadMethod === "streamed" && hasCurrentStoredLoad(row, anchors.maxHr, anchors.restingHr);
    return score == null ? [] : [{ score, streamed }];
  }) : [];
  return (["streamed", "avg-hr-fallback"] as const).map((method) => {
    const measured = records.filter(
      (r) =>
        !r.publicationStatus &&
        r.trainingLoadMethod === method &&
        Number.isFinite(r.trainingLoadV2) &&
        r.trainingLoadV2! >= 0,
    );
    const direct = published.filter(v => v.streamed === (method === "streamed"));
    const count = measured.length + direct.length;
    return {
      method, count,
      value: count ? measured.reduce((s, r) => s + r.trainingLoadV2!, 0) + direct.reduce((s, v) => s + v.score, 0) : null,
    };
  });
}

export function Intensity({
  records,
  matched,
  maxHr,
  restingHr,
  filters,
  setFilters,
  remember,
}: {
  records: HealthWorkout[];
  matched: Set<string>;
  maxHr: number;
  restingHr: number;
  filters: Filters;
  setFilters: (v: Filters) => void;
  remember: Remember;
}) {
  const grouped = new Map<string, HealthWorkout[]>();
  for (const r of records) {
    if ((filters.scope === "Running" && !r.isRunLike) || (filters.scope === "Workouts" && r.isRunLike)) continue;
    if (
      filters.membership !== "All training" &&
      matched.has(r.workoutId) !== (filters.membership === "Matched runs")
    )
      continue;
    const key = toLocalIsoDate(weekStart(r.startDate));
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(r);
  }
  const rows = [...grouped]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => ({ key, items, ...storedWeek(items, { maxHr, restingHr }) }));
  const total = rows.reduce((sum, r) => sum + r.items.length, 0);
  const measured = rows.reduce((sum, r) => sum + r.covered, 0);
  const duration = rows.reduce((s, r) => s + r.seconds, 0);
  const control = (key: keyof Filters, label: string, options: string[]) => (
    <label>
      {label}
      <select value={filters[key]} onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
  return (
    <section id="intensity" className={styles.card}>
      <h2>
        <Activity size={18} aria-hidden />
        Training intensity &amp; load
      </h2>
      <div className={styles.controls}>
        {control("scope", "Activities", ["Running", "Workouts", "All activities"])}
        {control("membership", "Plan membership", ["All training", "Matched runs", "Additional"])}
        {control("unit", "Zone display", ["Percent", "Duration"])}
      </div>
      <p>
        Training Web · HR reserve v{HR_ZONE_MODEL_VERSION} · {restingHr}–{maxHr} bpm · {measured}/{total} with
        matching zones · {formatDuration(duration)} measured. V2 load includes Garmin average HR estimates where needed. Garmin Exercise
        Load unavailable.
      </p>
      {rows.length === 0 ? (
        <p>No activities in this selection.</p>
      ) : (
        <>
          <div className={styles.zones}>
            {[1, 2, 3, 4, 5].map((z, i) => (
              <span key={z}>
                <i data-zone={z} />Z{z}{" "}
                {duration
                  ? filters.unit === "Duration"
                    ? formatDuration(rows.reduce((sum, r) => sum + r.zones[i], 0))
                    : Number(((rows.reduce((sum, r) => sum + r.zones[i], 0) * 100) / duration).toFixed(1)) + "%"
                  : "—"}
              </span>
            ))}
          </div>
          <details data-disclosure="load">
            <summary>Weekly zones &amp; load · {rows.length} recorded weeks</summary>
            <p>Week starting · select a week for coverage and recorded runs.</p>
            {rows.map((r) => (
              <details key={r.key} data-disclosure={"intensity-" + r.key} className={styles.intensity}>
                <summary>
                  <b>{shortDate(weekStart(r.items[0].startDate))}</b>
                  <span className={styles.strip}>
                    {r.seconds
                      ? r.zones.map((n, i) => (
                          <i key={i} data-zone={i + 1} style={{ width: (n / r.seconds) * 100 + "%" }} />
                        ))
                      : "No zones"}
                  </span>
                  <span>
                    {r.covered}/{r.items.length} HR
                  </span>
                  {r.loads
                    .filter((l) =>
                      rows.some((w) => w.loads.some((item) => item.method === l.method && item.count)),
                    )
                    .map((l) => (
                      <span key={l.method}>
                        {l.method === "streamed" ? "Stream load" : "Avg HR load"} ·{" "}
                        <MeasurementValue
                          measurement={
                            l.value != null
                              ? { status: "measured", value: Number(l.value.toFixed(1)) }
                              : { status: "missing" }
                          }
                        />
                      </span>
                    ))}
                </summary>
                <div>
                  {r.seconds
                    ? r.zones
                        .map(
                          (n, i) =>
                            "Z" +
                            (i + 1) +
                            " " +
                            (filters.unit === "Percent"
                              ? Number(((n / r.seconds) * 100).toFixed(1)) + "%"
                              : formatDuration(n)),
                        )
                        .join(" · ")
                    : "No measured zone duration."}
                </div>
                <p>
                  Load coverage · {r.loads.map((l) => l.method + " " + l.count + "/" + r.items.length).join(" · ")}
                </p>
                <RunList
                  group={"intensity-" + r.key}
                  remember={remember}
                  runs={r.items.filter((item) => item.isRunLike)}
                />
              </details>
            ))}
          </details>
        </>
      )}
    </section>
  );
}
