// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { verify, identity, authority } = vi.hoisted(() => ({
  verify: vi.fn(), identity: vi.fn(), authority: vi.fn(),
}));
vi.mock("@/lib/hubOwnerAuth", () => ({ verifyHubOwner: verify }));
vi.mock("@/lib/garmin/ownerWebIdentity.server", () => ({ webIdentity: identity }));
vi.mock("@/services/workoutAuthority.server", () => ({ workoutAuthority: authority, workoutWebIdentity: {} }));

import { POST } from "../route";

const origin = "https://training-web-rho.vercel.app";
function request(action: string, initiator = origin) {
  return new Request(origin + "/api/garmin/workouts/sync", {
    method: "POST", headers: { origin: initiator, "content-type": "application/json" },
    body: JSON.stringify({ action }),
  });
}

describe("D27 Web sync authorization", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    authority.mockReturnValue({ origin, uid: "owner", auth: vi.fn() });
  });
  it("requires a verified owner before minting a worker identity", async () => {
    verify.mockResolvedValue({ ok: false, status: 401 });
    expect((await POST(request("manual"))).status).toBe(403);
    verify.mockResolvedValue({ ok: true, uid: "another-account" });
    expect((await POST(request("manual"))).status).toBe(403);
    expect(identity).not.toHaveBeenCalled();
  });
  it("rejects a request without the production origin before verifying the session", async () => {
    expect((await POST(request("manual", "https://app.invalid"))).status).toBe(403);
    expect(verify).not.toHaveBeenCalled();
    expect(identity).not.toHaveBeenCalled();
  });
  it("keeps the scheduled trigger off the Web action route", async () => {
    verify.mockResolvedValue({ ok: true, uid: "owner" });
    expect((await POST(request("scheduled"))).status).toBe(400);
    expect(identity).not.toHaveBeenCalled();
  });
});
