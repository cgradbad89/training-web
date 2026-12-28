// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { makeZip, syntheticFit } from "./fitFixtures";

// Exercise the actual worker's ZIP, FIT and source-specific profile checks
// without installing the optional local SDK in CI.
async function preflight(kind: string | undefined, sport: number, subtype: number, profile: number) {
  const bytes = makeZip(syntheticFit({ profile, sport, subtype }));
  const postMessage = vi.fn();
  vi.doMock("node:worker_threads", () => ({
    workerData: { bytes, source: { manual: false, routine: { kind } } },
    parentPort: { postMessage, close: vi.fn() },
  }));
  vi.doMock("../fitSdkDecoder.mjs", () => ({
    decodeFit: (_fit: Buffer, intake: { fitProfileVersion: number }) => ({ admitted: intake.fitProfileVersion }),
  }));
  await import("../fitIntakeWorker.mjs");
  expect(postMessage).toHaveBeenCalledOnce();
  return postMessage.mock.calls[0][0];
}

afterEach(() => {
  vi.doUnmock("node:worker_threads");
  vi.doUnmock("../fitSdkDecoder.mjs");
  vi.resetModules();
});

it.each([
  ["pilates", 4, 44], ["strength", 10, 20], ["hiit", 62, 0], ["cycling", 2, 0], ["treadmill_run", 1, 1],
] as const)("admits the run-only FIT profile 21.210 for %s", async (kind, sport, subtype) => {
  expect(await preflight(kind, sport, subtype, 21210)).toEqual({ admitted: 21210 });
});

it("retains the legacy outdoor profile guard", async () => {
  expect(await preflight(undefined, 1, 0, 21210)).toEqual({ status: "rejected", code: "unsupported-fit" });
});

it("keeps the pinned SDK ceiling for added kinds", async () => {
  expect(await preflight("pilates", 4, 44, 21223)).toEqual({ status: "rejected", code: "unsupported-fit" });
});
