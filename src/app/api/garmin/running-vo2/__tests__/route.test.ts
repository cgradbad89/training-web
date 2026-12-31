// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { afterEach, expect, it, vi } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import * as gate from "@/lib/garmin/runningVo2Gate";
import * as readers from "@/lib/garmin/runningVo2Reader.server";
import { GET } from "../route";

const origin = "https://app.invalid";
const url = origin + "/api/garmin/running-vo2";
const headers = { authorization: "Bearer invented" };
const uid = "fixture";
function inject() {
  const flag = vi.spyOn(gate, "runningVo2ReadEnabled").mockReturnValue(true);
  const verifyIdToken = vi.fn(async () => ({ uid, email: TRAINING_WEB_OWNER_EMAIL as string, email_verified: true }));
  const read = vi.fn(async () => ({ revision: 0, history: { uid, events: [] } }));
  vi.spyOn(readers, "runningReader").mockReturnValue({ uid, origin, auth: async () => ({ verifyIdToken }), read });
  return { flag, verifyIdToken, read };
}
afterEach(() => { vi.restoreAllMocks(); });

it("returns a non-cacheable denial without resolving a reader, including when no authority is installed", async () => {
  const lookup = vi.spyOn(readers, "runningReader");
  const denied = await GET(new Request(url, { headers }));
  expect(denied.status).toBe(404);
  expect(denied.headers.get("cache-control")).toMatch(/private, no-store/);
  expect(lookup).not.toHaveBeenCalled();
  vi.spyOn(gate, "runningVo2ReadEnabled").mockReturnValue(true);
  expect((await GET(new Request(url, { headers }))).status).toBe(404);
});

it("rejects selectors, cross-site requests and unverified or mismatched identities before storage", async () => {
  const { verifyIdToken, read } = inject();
  for (const request of [
    new Request(url + "?uid=other", { headers }),
    new Request(url.replace("app.", "other."), { headers }),
    new Request(url, { headers, method: "POST" }),
    new Request(url, { headers: { ...headers, origin: "https://other.invalid" } }),
    new Request(url, { headers: { ...headers, "sec-fetch-site": "cross-site" } }),
    new Request(url),
  ]) expect((await GET(request)).status).toBe(403);
  expect(verifyIdToken).not.toHaveBeenCalled();
  for (const extra of [{ uid: "other" }, { email_verified: false }, { email: "other@example.invalid" }]) {
    verifyIdToken.mockResolvedValueOnce({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true, ...extra });
    expect((await GET(new Request(url, { headers }))).status).toBe(403);
  }
  expect(read).not.toHaveBeenCalled();
});

it("does not return a retired, misbound or failed snapshot", async () => {
  const { flag, read } = inject();
  const get = () => GET(new Request(url, { headers }));
  read.mockRejectedValueOnce(Error("private"));
  const failed = await get();
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({});
  read.mockResolvedValueOnce({ revision: 0, history: { uid: "other", events: [] } });
  expect((await get()).status).toBe(404);
  read.mockImplementationOnce(async () => {
    flag.mockReturnValue(false);
    return { revision: 0, history: { uid, events: [] } };
  });
  expect((await get()).status).toBe(404);
  expect(read).toHaveBeenCalledWith(uid);
});
