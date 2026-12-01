import type {
  DetailIdentity, DetailOutcome, DetailParent, DetailRecord, MileHR, NormalizedDetail, WorkoutDetailReader,
} from "@/types/workoutDetail";
import { coverageIssue, displayGeometry, projectComplete, recordIssue, structureIssue, validCount } from "./normalizedWorkoutDetail";

interface FixtureHeader {
  identity: DetailIdentity;
  activityScope: "single-session-outdoor-run" | "unsupported";
  complete: boolean;
  expectedRecords: number;
  /** Already validated against the same generation by the supplying fixture. */
  mileHR?: MileHR[];
}
export interface ObjectDetailFixture extends FixtureHeader {
  layout: "object";
  envelope: NormalizedDetail;
}
export interface ChunkDetailFixture extends FixtureHeader {
  layout: "chunks";
  envelope: Omit<NormalizedDetail, "records">;
  expectedParts: number;
  parts: {
    identity: DetailIdentity;
    partIndex: number;
    firstRecordOffset: number;
    records: DetailRecord[];
  }[];
}
export type DetailFixture = ObjectDetailFixture | ChunkDetailFixture;
type Snapshot = (workoutId: string) => DetailParent | undefined;

function sameIdentity(a: DetailIdentity, b: DetailParent) {
  return a.workoutId === b.workoutId && a.activeGeneration === b.activeGeneration &&
    a.publicationRevision === b.publicationRevision;
}

function current(identity: DetailIdentity, snapshot: Snapshot, signal?: AbortSignal): DetailOutcome | undefined {
  if (signal?.aborted) return { status: "cancelled" };
  let parent: DetailParent | undefined;
  try {
    parent = snapshot(identity.workoutId);
  } catch {
    return { status: "failed" };
  }
  if (!parent) return { status: "unavailable", reason: "absent" };
  if (parent.publicationStatus === "withdrawn") return { status: "unavailable", reason: "withdrawn" };
  if (parent.publicationStatus !== "published" || !sameIdentity(identity, parent)) return { status: "stale" };
}

const invalid = (reason: string): DetailOutcome => ({ status: "invalid", reason });
const budgetExceeded = (): DetailOutcome => ({ status: "partial", displayGeometry: [] });
const HARD_LIMIT = 100_000;

function decode(identity: DetailIdentity, fixture: DetailFixture, limit: number): DetailOutcome {
  if (!sameIdentity(identity, fixture.identity)) return invalid("fixture identity");
  const header = fixture.envelope;
  if (header.schemaVersion !== 1) return { status: "unsupported", reason: "schema" };
  if (![header.sessions, header.laps, header.events, header.pauseIntervals].every(Array.isArray)) return invalid("sections");
  if (fixture.activityScope !== "single-session-outdoor-run" || header.sessions.length > 1 ||
      header.sessions.some(s => s.sport !== "running")) return { status: "unsupported", reason: "activity" };
  const miles = fixture.mileHR === undefined ? [] : fixture.mileHR;
  if (!Array.isArray(miles) || !validCount(fixture.expectedRecords) || typeof fixture.complete !== "boolean") return invalid("fixture header");
  if (header.laps.length + header.events.length + header.pauseIntervals.length + miles.length > HARD_LIMIT) return budgetExceeded();
  const boundaryIssue = structureIssue(header);
  if (boundaryIssue) return invalid(boundaryIssue);

  const records: DetailRecord[] = [];
  let received = 0;
  function append(rows: DetailRecord[]) {
    // Only materialize the bounded prefix, even when a fixture holds a much larger stream.
    const take = Math.min(rows.length, limit - records.length);
    for (let i = 0; i < take; i++) records.push(rows[i]);
    received += rows.length;
  }
  if (fixture.layout === "object") {
    if (!Array.isArray(fixture.envelope.records)) return invalid("record section");
    append(fixture.envelope.records);
  } else if (fixture.layout === "chunks") {
    if (!validCount(fixture.expectedParts) || !Array.isArray(fixture.parts) ||
        fixture.parts.length !== fixture.expectedParts) return invalid("part count");
    if (fixture.parts.length > HARD_LIMIT) return budgetExceeded();
    for (const [index, part] of fixture.parts.entries()) {
      if (!sameIdentity(identity, part.identity) || part.partIndex !== index || part.firstRecordOffset !== received ||
          !Array.isArray(part.records) || part.records.length === 0) return invalid("part identity, order or range");
      append(part.records);
    }
  } else {
    return invalid("fixture layout");
  }
  if (received > fixture.expectedRecords || (fixture.complete && received !== fixture.expectedRecords)) return invalid("record count");
  const issue = recordIssue(records);
  if (issue) return invalid(issue);
  const exhausted = fixture.complete && records.length === received;
  const contradiction = coverageIssue(records, header.coverage, fixture.expectedRecords, exhausted);
  if (contradiction) return invalid(contradiction);
  if (!exhausted) return { status: "partial", displayGeometry: displayGeometry(records) };

  const mileKeys = new Set<number>();
  for (const row of miles) {
    if (!validCount(row.mile) || row.mile < 1 || mileKeys.has(row.mile) || !validCount(row.sampleCount) ||
        !Number.isFinite(row.avgBpm) || row.avgBpm <= 0) return invalid("mile HR row");
    mileKeys.add(row.mile);
  }
  const detail: NormalizedDetail = {
    schemaVersion: 1, records, sessions: header.sessions, laps: header.laps, events: header.events,
    pauseIntervals: header.pauseIntervals, coverage: header.coverage,
  };
  // Return an owned snapshot. Neither a caller nor a shorter replacement mutates previous reads.
  return structuredClone({ status: "complete", detail, projection: projectComplete(detail, miles) });
}

/** In-memory injection only. No default loader, cache, provider client or production dispatch. */
export function createFixtureDetailReader(
  snapshot: Snapshot,
  load: (identity: Readonly<DetailIdentity>, signal?: AbortSignal) => Promise<DetailFixture | undefined>,
): WorkoutDetailReader {
  return {
    async read(request, { maxRecords = 25_000, signal } = {}) {
      const identity = Object.freeze({ workoutId: request.workoutId, activeGeneration: request.activeGeneration,
        publicationRevision: request.publicationRevision });
      const finish = (result: DetailOutcome) => ({ ...result, identity });
      if (typeof identity.workoutId !== "string" || !identity.workoutId.trim() ||
          typeof identity.activeGeneration !== "string" || !identity.activeGeneration.trim() ||
          !validCount(identity.publicationRevision) || identity.publicationRevision === 0 ||
          !Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > HARD_LIMIT) return finish(invalid("identity or budget"));

      let abort: (() => void) | undefined;
      try {
        const before = current(identity, snapshot, signal);
        if (before) return finish(before);
        const cancelled = signal && new Promise<undefined>(resolve => {
          abort = () => resolve(undefined);
          signal.addEventListener("abort", abort, { once: true });
        });
        const pending = load(identity, signal);
        const fixture = await (cancelled ? Promise.race([pending, cancelled]) : pending);
        const after = current(identity, snapshot, signal);
        if (after) return finish(after);
        if (!fixture) return finish({ status: "unavailable", reason: "absent" });
        try {
          return finish(decode(identity, fixture, maxRecords));
        } catch {
          // The injected fixture can be malformed at runtime despite its TypeScript shape.
          return finish(invalid("malformed detail"));
        }
      } catch {
        return finish(current(identity, snapshot, signal) ?? { status: "failed" });
      } finally {
        if (abort) signal?.removeEventListener("abort", abort);
      }
    },
  };
}
