// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedTraining265 } from "../hosted";
import { isolatedTraining265Request } from "../isolated";

const ownerOrigin = "https://training-web.example";
const apiOrigin = "https://training-265.example";

describe("isolated Training 265 routes", () => {
  beforeEach(() => vi.stubEnv("TRAINING_265_OWNER_ORIGIN", ownerOrigin));
  afterEach(() => vi.unstubAllEnvs());

  it("returns a sanitized paused summary and exposes only the four designated routes", async () => {
    vi.stubEnv("TRAINING_265_HOSTED_ENABLED", "false");
    const result = await isolatedTraining265Request(new Request(`${apiOrigin}/api/training-265/summary`));
    expect(result.status).toBe(503);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.get("access-control-allow-origin")).toBeNull();
    expect(await result.json()).toMatchObject({
      planStatus: "unavailable", weeklyPlannedMeters: null, today: null, nextRun: null, race: null,
    });
    const unrelated = await isolatedTraining265Request(new Request(`${apiOrigin}/api/hub/summary`));
    expect(unrelated.status).toBe(404);
  });

  it("allows the exact browser origin and rejects other origins or unauthorised preflight headers", async () => {
    const url = `${apiOrigin}/api/training-265/installations`;
    const headers = {
      Origin: ownerOrigin, "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, content-type",
    };
    const preflight = await isolatedTraining265Request(new Request(url, { method: "OPTIONS", headers }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(ownerOrigin);
    expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
    for (const rejected of [
      { ...headers, Origin: "https://training-web.example.evil.test" },
      { ...headers, "Access-Control-Request-Headers": "authorization, x-extra" },
    ]) {
      const result = await isolatedTraining265Request(new Request(url, { method: "OPTIONS", headers: rejected }));
      expect(result.status).toBe(403);
      expect(result.headers.get("access-control-allow-origin")).toBeNull();
    }
    const permitted = await isolatedTraining265Request(new Request(url, { headers: { Origin: ownerOrigin } }));
    expect(permitted.status).toBe(503);
    expect(permitted.headers.get("access-control-allow-origin")).toBe(ownerOrigin);
    const forbidden = await isolatedTraining265Request(new Request(url));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("cannot configure a hosted registry in Training Web's Firebase project", () => {
    expect(hostedTraining265({
      NODE_ENV: "production", VERCEL_ENV: "production", TRAINING_265_HOSTED_ENABLED: "true",
      TRAINING_265_REGISTRY_PROJECT_ID: "owner-training-web", TRAINING_265_TRAINING_PROJECT_ID: "owner-training-web",
      TRAINING_265_OWNER_ORIGIN: ownerOrigin,
    })).toBeUndefined();
  });
});
