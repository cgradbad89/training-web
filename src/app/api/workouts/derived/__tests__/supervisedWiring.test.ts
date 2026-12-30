// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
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
import { derivedRoute } from "../routeComposition";

const ORIGIN = "https://training-web-rho.vercel.app";

afterEach(() => {
  vi.unstubAllEnvs();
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

  it("matches baseline disabled derived POST byte-for-byte when switch is closed even with GARMIN_GUARDED_WORKOUT_WRITES env or false flag", async () => {
    vi.stubEnv("GARMIN_GUARDED_WORKOUT_WRITES", "true");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    hoisted.resolveSupervisedWeb.mockResolvedValue(undefined);

    const makeReq = () =>
      new Request(ORIGIN + "/api/workouts/derived", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: "{}",
      });

    const baseline = await derivedRoute()(makeReq());
    const closed = await POST(makeReq());
    expect(closed.status).toBe(baseline.status);
    expect(await closed.text()).toBe(await baseline.text());
    expect(closed.headers.get("cache-control")).toBe(baseline.headers.get("cache-control"));
    expect(closed.headers.get("x-content-type-options")).toBe(
      baseline.headers.get("x-content-type-options"),
    );

    // Also when resolver returns a runtime whose GARMIN_GUARDED_WORKOUT_WRITES flag is false
    hoisted.resolveSupervisedWeb.mockResolvedValue({
      registry: {
        flags: () => ({
          GARMIN_R1_WEB: false,
          GARMIN_R1_READ: false,
          GARMIN_R1_DISPATCH: false,
          GARMIN_R1_PUBLISH: false,
          GARMIN_R1_WORKER: false,
          GARMIN_GUARDED_WORKOUT_WRITES: false,
        }),
      },
    });
    const flagClosed = await POST(makeReq());
    expect(flagClosed.status).toBe(404);
    expect(await flagClosed.json()).toEqual({});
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
            database: "training-garmin-r1-supervised-b",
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
