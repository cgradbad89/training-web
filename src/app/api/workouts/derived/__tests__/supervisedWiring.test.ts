// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  resolveSupervisedWeb: vi.fn(),
  getFirestore: vi.fn(),
}));

vi.mock("@/lib/garmin/routineSupervisedRegistration.server", () => ({
  resolveSupervisedWeb: hoisted.resolveSupervisedWeb,
}));
vi.mock("@/lib/firebaseAdmin", () => ({
  getFirestore: hoisted.getFirestore,
}));

import { POST } from "../route";

const ORIGIN = "https://training-web-rho.vercel.app";

afterEach(() => {
  vi.resetAllMocks();
});

describe("/api/workouts/derived supervised route wiring", () => {
  it("returns disabled 404 without touching Firestore when supervised switch is closed", async () => {
    hoisted.resolveSupervisedWeb.mockResolvedValue(undefined);

    const res = await POST(
      new Request(ORIGIN + "/api/workouts/derived", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({});
    expect(hoisted.getFirestore).not.toHaveBeenCalled();
  });

  it("activates guarded derived route when supervised switch is open and rejects wrong origin with 403", async () => {
    const trust = Object.freeze({
      releaseHash: "a".repeat(64),
      keysHash: "b".repeat(64),
      webOrigin: ORIGIN,
    });
    hoisted.getFirestore.mockReturnValue({
      projectId: "malignant-metro",
      databaseId: "(default)",
    });
    hoisted.resolveSupervisedWeb.mockResolvedValue({
      registry: {
        origin: ORIGIN,
        current: () => true,
        auth: async () => ({
          verifyIdToken: async () => ({
            uid: "test-owner-0001",
            email: "folstromjohn@gmail.com",
            email_verified: true,
          }),
        }),
        read: vi.fn(),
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
    });

    const badOrigin = await POST(
      new Request(ORIGIN + "/api/workouts/derived", {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );
    expect(badOrigin.status).toBe(403);
    expect(hoisted.getFirestore).toHaveBeenCalledTimes(1);
  });
});
