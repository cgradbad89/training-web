import { createHash } from "node:crypto";
import { metrics, type Stage, type StageEvidence } from "./gaps.ts";

export const fixtureCount = 22;
export const owner = "synthetic-owner";
export const account = "synthetic-account";

export function digest(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

// These are invented stage observations, not data pulled from the application.
// For plan, history and shoes they represent separately attested context in the
// simulation. They are not additional fields on D27 publications.
function observations(n: number, stage: Stage): StageEvidence {
  const full = { observed: 1, expected: 1 };
  const missing = { observed: 0, expected: 1 };
  const partial = { observed: 2, expected: 3 };
  const row = Object.fromEntries(metrics.map(metric => [metric, full])) as StageEvidence;
  // No approved per-run VO2 source in this fixture.
  if (stage === "acquisition") {
    row.vo2 = "unsupported";
    if (n === 1) row.hrStream = missing;
    if (n === 2) row.energy = "unverified";
  }
  if (stage === "retention") {
    if (n === 3) row.hrStream = partial;
    if (n === 4) row.dynamics = { observed: 3, expected: 6 };
    if (n === 5) row.energy = missing;
  }
  if (stage === "publication") {
    if (n === 6) row.hrZones = missing;
    if (n === 7) row.energy = missing;
    if (n === 8 || n === 9) row.shoes = missing;
    if (n === 10) row.shoes = "explicit-none";
  }
  if (stage === "reader") {
    if (n === 11) row.dynamics = missing;
    if (n === 12) row.mileSplits = partial;
    if (n === 13) row.history = "stale";
    if (n === 14) row.history = partial;
  }
  if (stage === "qualification") {
    if (n === 15) row.hrZones = "stale";
    if (n === 16) row.hrZones = "withheld";
    if (n === 17) row.plan = "excluded";
    if (n === 18) row.mileSplits = "unsupported";
  }
  if (stage === "presentation") {
    if (n === 19) row.mileSplits = missing;
    if (n === 20) row.plan = missing;
  }
  if (n === 21) row.energy = { ...full, measuredZero: true };
  return row;
}

function fixture(n: number) {
  const source = {
    owner, account, provider: "synthetic-garmin", workoutId: "fixture-run-" + n,
    sourceId: "fixture-activity-" + n, sourceRevision: "fixture-revision-" + n,
    claim: "fixture-claim-" + n,
    publicationRevision: n + 1, objectKey: "fixture-object-" + n,
    storageGeneration: String(1000 + n), receiptId: "fixture-receipt-" + n,
  };
  const detail = JSON.stringify({ source, retention: observations(n, "retention") });
  const target = {
    ...source, activeGeneration: digest(detail), objectBytes: Buffer.byteLength(detail),
    parentVersion: 100 + n, receiptVersion: 200 + n, contextVersion: 300 + n,
  };
  const parent = JSON.stringify({
    target, status: "published", membership: "unique", publication: observations(n, "publication"),
  });
  const receipt = JSON.stringify({ target, outcome: "published", acquisition: observations(n, "acquisition") });
  const context = {
    target, reader: observations(n, "reader"), qualification: observations(n, "qualification"),
    presentation: observations(n, "presentation"),
  };
  return { target, parent, receipt, detail, context };
}

export type Target = ReturnType<typeof fixture>["target"];
export type Point = "parent" | "receipt" | "detail";

/** Closed, in-memory point adapter. There is no configurable backend, callback,
 * path, enumeration, transaction, retry, or general transport capability. */
export function syntheticCase() {
  const records = Array.from({ length: fixtureCount }, (_, i) => fixture(i + 1));
  const byId = new Map(records.map(record => [record.target.workoutId, record]));
  const reader = Object.freeze({
    async get(point: Point, target: Target) {
      const record = byId.get(target.workoutId);
      if (!record || JSON.stringify(record.target) !== JSON.stringify(target)) throw Error("Outside fixture");
      switch (point) {
        case "parent": return record.parent;
        case "receipt": return record.receipt;
        case "detail": return record.detail;
        default: throw Error("Denied");
      }
    },
  });
  return {
    reader,
    targets: records.map(({ target, parent, receipt, context }) => ({
      target: { ...target }, parentHash: digest(parent), receiptHash: digest(receipt),
      contextHash: digest(JSON.stringify(context)),
    })),
    // Simulated downstream checkpoints are already in memory and have no IO.
    contexts: records.map(record => record.context),
  };
}
