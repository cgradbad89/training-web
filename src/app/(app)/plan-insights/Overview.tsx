import { nominalRaceDistanceMeters } from "@/utils/racePerformance";
import Link from "next/link";
import type { Race } from "@/types/race";
import type { PlanEstimates } from "@/components/insights/RacePerformancePanel";
import { daysUntil, parseLocalDate } from "@/utils/dates";
import { formatRacePace, formatRaceTime } from "@/utils/riegelFit";
import { formatPace } from "@/utils/pace";
import { miles, type Remember } from "./planPresentation";
import styles from "./plan.module.css";

function approx(minutes: number | null | undefined) {
  return minutes == null ? "—" : "~" + Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0");
}
function comparison(value: number, goal: number) {
  const delta = Math.round(value - goal);
  return delta === 0 ? "At goal" : formatRaceTime(Math.abs(delta)) + (delta < 0 ? " under goal" : " over goal");
}
function parseResultToSeconds(result: string) {
  const parts = result.trim().split(":").map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((s, n) => s * 60 + n, 0);
}
export function Overview({
  race,
  label,
  distance,
  goal,
  models,
  legacy,
  remember,
  recording,
}: {
  race: Race;
  label: string;
  distance: number | null;
  goal: number | null;
  models?: PlanEstimates;
  legacy?: { seconds: number; confidence: string; count: number; r2: number } | null;
  remember: Remember;
  recording?: string;
}) {
  const days = daysUntil(race.raceDate);
  const date = parseLocalDate(race.raceDate).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const result = race.actualRunDurationSeconds ?? (race.result ? parseResultToSeconds(race.result) : null);
  const pace =
    race.actualRunAvgPace && race.actualRunAvgPace > 0
      ? race.actualRunAvgPace
      : result && (race.actualRunDistanceMiles || distance)
        ? result / (race.actualRunDistanceMiles || distance!)
        : null;
  const sameDistance = distance && (!race.actualRunId || race.actualRunDistanceMiles === distance);
  const current = models?.current,
    hybrid = models?.hybrid,
    forecast = models?.forecast;
  const half = Math.abs((nominalRaceDistanceMeters(race) ?? 0) - 21097.5) < 25;
  const support = hybrid && (
    <>
      Hybrid {hybrid.version.endsWith("1.1") ? "v1.1" : "v1"} · {approx(hybrid.minutes)} · {hybrid.status}
      {hybrid.confidence && " · " + hybrid.confidence + " confidence"}
    </>
  );
  const finish = forecast?.status === "provisional" ? forecast.minutes : null;
  const target = distance && distance > 0 ? (models?.goal ?? goal) : null;
  const difference =
    finish != null && target && race.raceDistance === "halfMarathon" ? Math.round(finish - target / 60) : null;
  const legacyDetails =
    legacy && distance && distance > 0 ? (
      <small>
        {formatRacePace(legacy.seconds, distance)} · {target ? comparison(legacy.seconds, target) : "No goal"} ·{" "}
        {legacy.confidence} fit · {legacy.count} efforts · R² {legacy.r2.toFixed(2)}
      </small>
    ) : null;
  return (
    <>
      <div className={styles.line}>
        <h2>
          <Link
            prefetch={false}
            data-activity-return="race"
            onNavigate={() => remember("race")}
            href={"/races#race-" + encodeURIComponent(race.id)}
          >
            {race.name} ↗
          </Link>
        </h2>
        <span className={styles.tag}>
          {race.isActive ? "Goal race · " : ""}
          {days === 0 ? "Race today" : Math.abs(days) + (days < 0 ? " days ago" : " days away")}
        </span>
      </div>
      <p>
        {date} · {label}
        {distance && distance > 0 ? " · " + miles(distance) : ""}
        {race.location && " · " + race.location}
      </p>
      <dl className={styles.stats + " " + styles.raceStats}>
        <div>
          <dt>Goal finish</dt>
          <dd>{target ? formatRaceTime(target) : "Not set"}</dd>
          <dd>
            <small>
              {race.targetPaceSecondsPerMile && race.targetPaceSecondsPerMile > 0
                ? formatPace(race.targetPaceSecondsPerMile) + " /mi"
                : "No target pace"}
            </small>
          </dd>
        </div>
        {days <= 0 ? (
          <>
            <div>
              <dt>{race.actualRunId ? "Recorded result" : "Saved result"}</dt>
              <dd>{result != null ? formatRaceTime(result) : "—"}</dd>
              <dd><small>{pace ? formatPace(pace) + " /mi" : "Pace unavailable"}</small></dd>
              {recording && (
                <dd>
                  <Link
                    href={"/runs/" + encodeURIComponent(recording)}
                    prefetch={false}
                    data-activity-return="result"
                    onNavigate={() => remember("result")}
                  >
                    View run
                  </Link>
                </dd>
              )}
            </div>
            {target && sameDistance && result != null && (
              <div>
                <dt>Result vs goal</dt>
                <dd>{comparison(result, target)}</dd>
              </div>
            )}
          </>
        ) : models ? (
          half ? (
            <>
              <div>
                <dt>Current estimate</dt>
                <dd>{approx(current?.finishMinutes)}</dd>
                <dd><small>Official v2 · Experimental</small></dd>
                <dd>
                  <small>
                    {current?.finishMinutes == null
                      ? current
                        ? "Insufficient evidence"
                        : "Evidence unavailable"
                      : [
                          current.paceSecondsPerMile && formatPace(current.paceSecondsPerMile) + " /mi",
                          current.evidenceQuality === "limited_provisional" && "Provisional",
                          current.evidenceQuality === "limited_confirmed" && "Limited evidence",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                  </small>
                </dd>
              </div>
              <div className={styles.forecast}>
                <dt>Race-day forecast{forecast && " · " + (forecast.version.endsWith("v2") ? "v2" : "v1")}</dt>
                <dd>{finish == null ? "Withheld" : approx(finish)}</dd>
                <dd>
                  <small>
                    {finish == null
                      ? (forecast?.withheldCause?.replaceAll("_", " ") ?? "See prediction evidence")
                      : "Provisional" +
                        (difference == null
                          ? ""
                          : difference === 0
                            ? " · near goal"
                            : " · ~" +
                              Math.abs(difference) +
                              " min " +
                              (difference > 0 ? "over" : "under") +
                              " goal")}
                  </small>
                </dd>
                {finish != null && <dd><small>For {date}</small></dd>}
              </div>
            </>
          ) : (
            <div>
              <dt>Current estimate · {label}</dt>
              <dd>Unavailable</dd>
              <dd><small>No matching estimate for this distance.</small></dd>
            </div>
          )
        ) : legacy ? (
          <div>
            <dt>Legacy Riegel · current fit</dt>
            <dd>{formatRaceTime(legacy.seconds)}</dd>
            {legacyDetails && <dd>{legacyDetails}</dd>}
          </div>
        ) : (
          <div>
            <dt>Legacy prediction</dt>
            <dd>Unavailable</dd>
            <dd><small>Requires complete history and 4+ qualifying recent runs.</small></dd>
          </div>
        )}
      </dl>
      {days <= 0 && <p>No historical forecast supplied. The report ends on race day.</p>}

      {models && (support || !half || days <= 0) && (
        <details key={race.id} data-disclosure="other-estimates" className={styles.other}>
          <summary>
            {half && days > 0 ? "Other estimates · Hybrid" : "Independent estimates · Half marathon only"}
          </summary>
          {(!half || days <= 0) && (
            <p>
              Current estimate · Official v2 · Experimental · {approx(current?.finishMinutes)}
              {current?.finishMinutes == null && " · Insufficient evidence"}
            </p>
          )}
          {support && <p>{support} · experimental</p>}
          <small>
            Half-marathon capability as of {models.calculated}. See Estimate Details for supporting evidence.
          </small>
        </details>
      )}
      {!models && (
        <p>
          Experimental half-marathon estimates are off. Legacy fits use recorded efforts as of{" "}
          {new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.
        </p>
      )}
      {days <= 0 &&
        !models &&
        (legacy ? (
          <p>
            Recomputed legacy Riegel fit · {formatRaceTime(legacy.seconds)}
            {sameDistance &&
              result != null &&
              (Math.round(legacy.seconds - result) === 0
                ? " · Result matches fit"
                : " · Result " +
                  formatRaceTime(Math.abs(legacy.seconds - result)) +
                  (result < legacy.seconds ? " faster" : " slower") +
                  " than fit")}
            {legacyDetails}
          </p>
        ) : (
          <p>Legacy fit unavailable. Requires complete history and 4+ qualifying runs through race day.</p>
        ))}
    </>
  );
}
