// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertPathOutsideGitTree,
  BASELINE_PINNED_ACTIVITY,
  captureSupervisedBaseline,
  writeBaselineFile,
  type ReadOnlyFirestoreLike,
} from "../captureSupervisedBaseline.mts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");

function makeThrowOnWriteDb(config: {
  projectId: string;
  databaseId: string;
  readTimeSec?: number;
  collections: Record<
    string,
    readonly { id: string; updateSec?: number; fields: Record<string, unknown> }[]
  >;
}): ReadOnlyFirestoreLike {
  const forbidden = () => {
    throw Error(`Write forbidden on ${config.projectId}/${config.databaseId}`);
  };
  const readTime = { seconds: config.readTimeSec ?? 1797768000, nanoseconds: 0 };
  return {
    projectId: config.projectId,
    databaseId: config.databaseId,
    // Attach write methods that MUST throw if ever called
    ...({
      doc: () => ({ set: forbidden, update: forbidden, create: forbidden, delete: forbidden }),
      batch: forbidden,
      bulkWriter: forbidden,
      recursiveDelete: forbidden,
      runTransaction: forbidden,
    } as Record<string, unknown>),
    collection(path: string) {
      const rows = config.collections[path] ?? [];
      const query = {
        add: forbidden,
        select() {
          return query;
        },
        limit(n: number) {
          return {
            ...query,
            async get() {
              return {
                readTime,
                docs: rows.slice(0, n).map((row) => ({
                  id: row.id,
                  updateTime: { seconds: row.updateSec ?? readTime.seconds, nanoseconds: 0 },
                  get: (field: string) => row.fields[field],
                })),
              };
            },
          };
        },
        async get() {
          return {
            readTime,
            docs: rows.map((row) => ({
              id: row.id,
              updateTime: { seconds: row.updateSec ?? readTime.seconds, nanoseconds: 0 },
              get: (field: string) => row.fields[field],
            })),
          };
        },
      };
      return query;
    },
  };
}

describe("captureSupervisedBaseline (strictly read-only & redacted)", () => {
  it("reads malignant-metro strictly read-only, verifies zero overlap, and redacts sensitive fields", async () => {
    const legacyDb = makeThrowOnWriteDb({
      projectId: "malignant-metro",
      databaseId: "(default)",
      collections: {
        "users/test-owner-0001/healthWorkouts": [
          {
            id: "w-before-1",
            fields: {
              startDate: { seconds: Math.floor(Date.parse("2026-12-18T12:00:00Z") / 1000), nanoseconds: 0 },
              endDate: { seconds: Math.floor(Date.parse("2026-12-18T12:45:00Z") / 1000), nanoseconds: 0 },
              distanceMiles: 5.25,
              durationSeconds: 2700,
              activityType: "running",
              entrySource: "healthkit",
              // Sensitive fields that MUST NEVER appear in baseline output:
              avgHeartRate: 158,
              notes: "SUPER_SECRET_PRIVATE_NOTE",
              customTitle: "PRIVATE_TITLE_DO_NOT_LEAK",
              routePoints: [{ lat: 40.7128, lon: -74.006 }],
            },
          },
          {
            id: "w-after-1",
            fields: {
              startDate: { seconds: Math.floor(Date.parse("2026-12-19T15:00:00Z") / 1000), nanoseconds: 0 },
              endDate: { seconds: Math.floor(Date.parse("2026-12-19T15:30:00Z") / 1000), nanoseconds: 0 },
              distanceMiles: 0,
              durationSeconds: 1800,
              activityType: "strength",
              entrySource: "manual",
            },
          },
        ],
        "users/test-owner-0001/plans": [{ id: "plan-1", fields: {} }],
        "users/test-owner-0001/workoutOverrides": [{ id: "ov-1", fields: {} }],
      },
    });
    const privateDb = makeThrowOnWriteDb({
      projectId: "malignant-metro",
      databaseId: "training-garmin-private",
      collections: {},
    });

    const summary = await captureSupervisedBaseline({
      ownerUid: "test-owner-0001",
      legacyDb,
      privateDb,
      now: () => Date.parse("2026-12-20T11:55:00Z"),
    });

    expect(summary.v).toBe("gar-r1-03-baseline-1");
    expect(summary.defaultDatabase.workoutCount).toBe(2);
    expect(summary.defaultDatabase.runCount).toBe(1);
    expect(summary.defaultDatabase.overlapCount).toBe(0);
    expect(summary.defaultDatabase.totalDistanceMiles).toBe(5.25);
    expect(summary.defaultDatabase.planCount).toBe(1);
    expect(summary.defaultDatabase.overrideCount).toBe(1);
    expect(summary.privateDatabase.clean).toBe(true);
    expect(summary.retirementDigest).toMatch(/^[a-f0-9]{64}$/);

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("SUPER_SECRET_PRIVATE_NOTE");
    expect(serialized).not.toContain("PRIVATE_TITLE_DO_NOT_LEAK");
    expect(serialized).not.toContain("40.7128");
    expect(serialized).not.toContain("158");
    expect(serialized).not.toContain("test-owner-0001"); // only hashed ownerUidHash is stored
  });

  it("throws immediately when any legacy workout overlaps pinned activity 25443734995 or exceeds 3,200 docs", async () => {
    const overlappingDb = makeThrowOnWriteDb({
      projectId: "malignant-metro",
      databaseId: "(default)",
      collections: {
        "users/test-owner-0001/healthWorkouts": [
          {
            id: "w-overlap",
            fields: {
              startDate: { seconds: Math.floor(BASELINE_PINNED_ACTIVITY.startMs / 1000) + 60, nanoseconds: 0 },
              endDate: { seconds: Math.floor(BASELINE_PINNED_ACTIVITY.endMs / 1000) - 60, nanoseconds: 0 },
            },
          },
        ],
      },
    });
    const privateDb = makeThrowOnWriteDb({
      projectId: "malignant-metro",
      databaseId: "training-garmin-private",
      collections: {},
    });

    await expect(
      captureSupervisedBaseline({ ownerUid: "test-owner-0001", legacyDb: overlappingDb, privateDb }),
    ).rejects.toThrow("Overlap detected");

    const hugeRows = Array.from({ length: 3201 }, (_, i) => ({
      id: `w-${i}`,
      fields: {
        startDate: { seconds: 1700000000 + i * 7200, nanoseconds: 0 },
        endDate: { seconds: 1700000000 + i * 7200 + 1800, nanoseconds: 0 },
      },
    }));
    const truncatedDb = makeThrowOnWriteDb({
      projectId: "malignant-metro",
      databaseId: "(default)",
      collections: { "users/test-owner-0001/healthWorkouts": hugeRows },
    });
    await expect(
      captureSupervisedBaseline({ ownerUid: "test-owner-0001", legacyDb: truncatedDb, privateDb }),
    ).rejects.toThrow("Routine sync held");
  });

  it("marks privateDatabase.clean false when training-garmin-private has rows, and refuses writing inside git or /tmp", async () => {
    const legacyDb = makeThrowOnWriteDb({
      projectId: "malignant-metro",
      databaseId: "(default)",
      collections: { "users/test-owner-0001/healthWorkouts": [] },
    });
    const dirtyPrivateDb = makeThrowOnWriteDb({
      projectId: "malignant-metro",
      databaseId: "training-garmin-private",
      collections: {
        "garminPrivate/test-owner-0001/workouts": [{ id: "pilot-1", fields: {} }],
      },
    });
    const summary = await captureSupervisedBaseline({
      ownerUid: "test-owner-0001",
      legacyDb,
      privateDb: dirtyPrivateDb,
    });
    expect(summary.privateDatabase.clean).toBe(false);
    expect(summary.privateDatabase.counts.pilotWorkouts).toBe(1);

    // Refuse inside git worktree and /tmp by default
    expect(() => assertPathOutsideGitTree(join(REPO_ROOT, "baseline.json"))).toThrow(
      "inside a git worktree",
    );
    expect(() => assertPathOutsideGitTree("/tmp/baseline.json")).toThrow("inside /tmp");

    // Writes mode 0600 when allowed temp dir is passed for tests
    const dir = mkdtempSync(join(tmpdir(), "gar-r1-baseline-test-"));
    try {
      const outPath = writeBaselineFile(join(dir, "baseline.json"), summary, { allowTempDir: true });
      expect(statSync(outPath).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(outPath, "utf8")).retirementDigest).toBe(summary.retirementDigest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
