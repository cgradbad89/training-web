// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  resolveSupervisedWeb: vi.fn(),
  getFirestore: vi.fn(),
  verifyHubOwner: vi.fn(),
}));

vi.mock("@/lib/garmin/routineSupervisedRegistration.server", () => ({
  resolveSupervisedWeb: hoisted.resolveSupervisedWeb,
}));
vi.mock("@/lib/firebaseAdmin", () => ({
  getFirestore: hoisted.getFirestore,
}));
vi.mock("@/lib/hubOwnerAuth", () => ({
  verifyHubOwner: hoisted.verifyHubOwner,
}));

import { GET, POST } from "../route";

const ORIGIN = "https://training-web-rho.vercel.app";

afterEach(() => {
  vi.resetAllMocks();
});

describe("/api/manual-activities/guarded supervised route wiring", () => {
  it("returns byte-for-byte disabled 404 without touching Firestore or auth when switch is closed", async () => {
    hoisted.resolveSupervisedWeb.mockResolvedValue(undefined);

    const getRes = await GET(
      new Request(ORIGIN + "/api/manual-activities/guarded?workoutId=manual_" + "a".repeat(8) + "-1111-4111-8111-111111111111"),
    );
    expect(getRes.status).toBe(404);
    expect(await getRes.json()).toEqual({ review: null });

    const postRes = await POST(
      new Request(ORIGIN + "/api/manual-activities/guarded", {
        method: "POST",
        headers: { origin: ORIGIN },
      }),
    );
    expect(postRes.status).toBe(404);
    expect(await postRes.json()).toEqual({ status: "disabled" });

    expect(hoisted.getFirestore).not.toHaveBeenCalled();
    expect(hoisted.verifyHubOwner).not.toHaveBeenCalled();
  });

  it("activates guarded review when supervised switch is open for training-garmin-r1-supervised", async () => {
    const workoutId = "manual_11111111-1111-4111-8111-111111111111";
    const trust = Object.freeze({
      releaseHash: "a".repeat(64),
      keysHash: "b".repeat(64),
      webOrigin: ORIGIN,
    });
    const fakeDb = {
      projectId: "malignant-metro",
      databaseId: "(default)",
      doc: (path: string) => ({
        async get() {
          expect(path).toBe("users/test-owner-0001/healthWorkouts/" + workoutId);
          return {
            exists: true,
            updateTime: { seconds: 1797680000, nanoseconds: 123456789 },
            data: () => ({
              entrySource: "manual",
              workoutId,
              userId: "test-owner-0001",
              activityType: "running",
              startDate: new Date("2026-12-18T12:00:00Z"),
              durationSeconds: 1800,
              distanceMiles: 3.1,
              avgHeartRate: 145,
              calories: 320,
              customTitle: "Easy Run",
              notes: null,
            }),
          };
        },
      }),
    };
    hoisted.getFirestore.mockReturnValue(fakeDb);
    hoisted.verifyHubOwner.mockResolvedValue({ ok: true, uid: "test-owner-0001" });
    hoisted.resolveSupervisedWeb.mockResolvedValue({
      registry: {
        origin: ORIGIN,
        current: () => true,
        flags: () => ({
          GARMIN_R1_WEB: true,
          GARMIN_R1_READ: true,
          GARMIN_R1_DISPATCH: true,
          GARMIN_R1_PUBLISH: true,
          GARMIN_R1_WORKER: true,
          GARMIN_GUARDED_WORKOUT_WRITES: true,
        }),
        context: {
          trust,
          enabled: () => true,
          policy: {
            ownerUid: "test-owner-0001",
            database: "training-garmin-r1-supervised",
            deploymentHash: "a".repeat(64),
          },
        },
      },
      mediate: vi.fn(),
    });

    const res = await GET(
      new Request(ORIGIN + "/api/manual-activities/guarded?workoutId=" + workoutId, {
        method: "GET",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          authorization: "Bearer fake-token",
        },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { review: { workoutId: string; revision: string } };
    expect(body.review.workoutId).toBe(workoutId);
    expect(body.review.revision).toBe("2026-12-19T11:33:20.123456789Z");
  });
});
