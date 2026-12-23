// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import {
  ALLOWED_WORKOUT_TARGET_DATABASES,
  isAllowedWorkoutTargetDatabase,
  workoutTarget,
} from "../workoutTarget.server";
import type { Context } from "@/lib/garmin/routineContracts.server";

function makeDb(projectId: string, databaseId: string): Firestore {
  return { projectId, databaseId } as unknown as Firestore;
}

function makeProductionContext(database: string, enabled = true): Context {
  const trust = Object.freeze({
    releaseHash: "a".repeat(64),
    keysHash: "b".repeat(64),
    webOrigin: "https://training-web-rho.vercel.app",
  });
  return {
    trust,
    policy: {
      epoch: "test-epoch",
      ownerUid: "test-owner-0001",
      accountLineage: "test-lineage-0001",
      opensAt: Date.parse("2026-12-20T12:00:00Z"),
      endsAt: Date.parse("2026-12-20T12:45:00Z"),
      target: "r1-supervised-v1",
      bindingRevision: "rev-1",
      cutoverMs: Date.parse("2026-12-19T12:31:22Z"),
      namespace: "garmin-personal-workouts-v1",
      bucket: "tw-r1-qual-jf-261218-workouts",
      prefix: "r1/supervised-20261219/",
      database,
      deploymentHash: "a".repeat(64),
      grantExpiry: Date.parse("2026-12-20T12:45:00Z"),
    },
    store: {
      database,
      read: async () => {
        throw Error("read unused");
      },
      once: async () => {
        throw Error("write unused");
      },
    },
    now: () => Date.parse("2026-12-20T12:10:00Z"),
    enabled: () => enabled,
  };
}

describe("workoutTarget exact-match database allowlist", () => {
  it("contains exactly training-garmin-private and training-garmin-r1-supervised-b", () => {
    expect(ALLOWED_WORKOUT_TARGET_DATABASES).toEqual([
      "training-garmin-private",
      "training-garmin-r1-supervised-b",
    ]);
    expect(isAllowedWorkoutTargetDatabase("training-garmin-private")).toBe(true);
    expect(isAllowedWorkoutTargetDatabase("training-garmin-r1-supervised-b")).toBe(true);
  });

  it("refuses old database name, near-misses, prefixes, wildcards, default DB, and empty strings", () => {
    const refused = [
      "",
      "(default)",
      "malignant-metro",
      "training-garmin-private*",
      "training-garmin-private-2",
      "training-garmin-private ",
      " training-garmin-private",
      "TRAINING-GARMIN-PRIVATE",
      "training-garmin-r1-supervised",
      "training-garmin-r1-supervised-",
      "training-garmin-r1-supervised-b-2",
      "training-garmin-r1-supervised-b*",
      "training-garmin-r1-supervised-b ",
      " training-garmin-r1-supervised-b",
      "TRAINING-GARMIN-R1-SUPERVISED-B",
      "training-garmin-r1",
      "training-garmin-r1-supervised-b/extra",
      "r1-fixture",
      "*",
    ];
    for (const candidate of refused) {
      expect(isAllowedWorkoutTargetDatabase(candidate), `should refuse "${candidate}"`).toBe(false);
    }
  });

  it("allows workoutTarget on malignant-metro/(default) for exactly the two approved database IDs", () => {
    const prodDb = makeDb("malignant-metro", "(default)");
    const origin = "https://training-web-rho.vercel.app";

    expect(workoutTarget(prodDb, makeProductionContext("training-garmin-private"), origin)).toBe(true);
    expect(workoutTarget(prodDb, makeProductionContext("training-garmin-r1-supervised-b"), origin)).toBe(
      true,
    );
  });

  it("refuses workoutTarget for old database name, near-miss databases, wrong project, non-default DB, or disabled context", () => {
    const prodDb = makeDb("malignant-metro", "(default)");
    const origin = "https://training-web-rho.vercel.app";

    for (const badDb of [
      "(default)",
      "training-garmin-private-copy",
      "training-garmin-r1-supervised",
      "training-garmin-r1-supervised-b-copy",
      "training-garmin-r1-supervise",
      "r1-fixture",
    ]) {
      expect(workoutTarget(prodDb, makeProductionContext(badDb), origin)).toBe(false);
    }
    expect(
      workoutTarget(
        makeDb("tw-r1-qual-jf-261218", "(default)"),
        makeProductionContext("training-garmin-r1-supervised-b"),
        origin,
      ),
    ).toBe(false);
    expect(
      workoutTarget(
        makeDb("malignant-metro", "training-garmin-r1-supervised-b"),
        makeProductionContext("training-garmin-r1-supervised-b"),
        origin,
      ),
    ).toBe(false);
    expect(
      workoutTarget(prodDb, makeProductionContext("training-garmin-r1-supervised-b", false), origin),
    ).toBe(false);
    expect(
      workoutTarget(
        prodDb,
        makeProductionContext("training-garmin-r1-supervised-b"),
        "https://evil.example",
      ),
    ).toBe(false);
  });
});
