// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import * as fixtures from "./pointFixtures.ts";
import { prepareZoneRecovery, type RecoveryState } from "./zoneRecovery.ts";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const mode = "synthetic-only";
async function review(signal = new AbortController().signal) {
  const r = prepareZoneRecovery(mode)!;
  return (await r.assess(r.manifest, signal))!;
}

it("has no default grant, consumes an altered selection and never accepts a caller-selected cohort", async () => {
  expect(prepareZoneRecovery()).toBeNull();
  const r = prepareZoneRecovery(mode)!;
  const signal = new AbortController().signal;
  const scope = JSON.parse(r.manifest);
  scope.pins[1] = scope.pins[0];
  expect(await r.assess(JSON.stringify(scope), signal)).toBeNull();
  expect(await r.assess(r.manifest, signal)).toBeNull();
});

it("binds the independent pin list before reads and discards incomplete or changed input", async () => {
  const changed = fixtures.pointFixtures();
  const valid = fixtures.pointFixtures();
  const get = vi.fn(changed.reader.get);
  changed.selected[0].pin.object.generation = "777";
  vi.spyOn(fixtures, "pointFixtures").mockReturnValueOnce({ ...changed, reader: { get } })
    .mockReturnValueOnce({ ...valid, reader: { get: async (point, pin, signal) =>
      (await valid.reader.get(point, pin, signal)) + (point === "detail" ? " " : "") } });
  expect(await review()).toBeNull();
  expect(get).not.toHaveBeenCalled();
  expect(await review()).toBeNull();
});

it("assesses 22 synthetic points once, admits only full absent fields, and reconstructs a stable operation", async () => {
  const a = await review();
  expect(a.counts).toEqual({ existing: 5, proposed: 14, unavailable: 1, partial: 1, edited: 1 });
  expect(a.usage).toMatchObject({ documents: 44, objects: 22 });
  expect(a.usage.bytes).toBeLessThan(32 * 1024 * 1024);
  expect(a.proposals).toHaveLength(14);
  expect(new Set(a.proposals.map(p => p.operation)).size).toBe(14);
  expect((await review()).proposals.map(p => p.operation)).toEqual(a.proposals.map(p => p.operation));
});

it("keeps preimages private, refuses replay after reversal and rejects a forged postimage", async () => {
  const [p] = (await review()).proposals;
  const signal = new AbortController().signal;
  const state = p.preimage();
  const insert = p.compare(mode, "apply", state, signal);
  if (insert.status !== "insert") throw Error("Proposal missing");
  expect(insert.journal.value).toMatchObject({ coveredMs: 300000, method: "garmin-record-intervals/v1" });
  state.snapshot.parent.data.d27HrZones = structuredClone(insert.journal.value);
  expect(p.compare(mode, "verify", state, signal).status).toBe("conflict");
  state.journal = insert.journal;
  expect(p.compare(mode, "apply", state, signal).status).toBe("applied");
  const undo = p.compare(mode, "reverse", state, signal);
  if (undo.status !== "remove") throw Error("No reversal");
  const restored = { ...p.preimage(), journal: undo.journal };
  expect(p.compare(mode, "verify", restored, signal).status).toBe("reversed");
  expect(p.compare(mode, "reverse", restored, signal).status).toBe("reversed");
  expect(p.compare(mode, "apply", restored, signal).status).toBe("conflict");
  state.journal.operation = "other";
  expect(p.compare(mode, "reverse", state, signal).status).toBe("conflict");
  expect(p.preimage().snapshot.parent.data).not.toHaveProperty("d27HrZones");
});

it.each(["settings", "receipt", "generation", "revision", "override", "membership", "preimage", "existing",
  "withdrawal", "source", "account", "claim"] as const)("holds %s drift before a decision", async key => {
  const [p] = (await review()).proposals;
  const state: RecoveryState = p.preimage();
  const { context, receipt, parent } = state.snapshot;
  switch (key) {
    case "settings": context.settings.restingHeartRate = 55; break;
    case "receipt": receipt.version++; break;
    case "generation": receipt.data.object.generation = "19"; break;
    case "revision": parent.data.publicationRevision++; break;
    case "override": context.overrideVersion++; break;
    case "membership": context.membership = "duplicate"; break;
    case "preimage": parent.version++; break;
    case "existing": Object.assign(parent.data, { d27HrZones: null }); break;
    case "withdrawal": context.withdrawn = true; break;
    case "source": parent.data.sourceProvider = "apple"; break;
    case "account": context.account = "other"; break;
    case "claim": context.claim = "other"; break;
  }
  for (const action of ["apply", "verify", "reverse"] as const)
    expect(p.compare(mode, action, state, new AbortController().signal).status).toBe("conflict");
});

it("holds aborted, expired, clock-regressed and unauthorized operations", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const grant = new AbortController(), live = new AbortController().signal;
  const [a] = (await review(grant.signal)).proposals;
  const [b] = (await review()).proposals;
  const [c] = (await review()).proposals;
  const attempt = (p: typeof a) => p.compare(mode, "apply", p.preimage(), live).status;
  expect(a.compare("live" as typeof mode, "apply", a.preimage(), live).status).toBe("stopped");
  grant.abort();
  expect(attempt(a)).toBe("stopped");
  expect(await review(grant.signal)).toBeNull();
  vi.setSystemTime(Date.now() - 10);
  expect(attempt(b)).toBe("stopped");
  vi.setSystemTime(Date.now() + 10);
  expect(attempt(b)).toBe("stopped");
  vi.setSystemTime(Date.now() + 60000);
  expect(attempt(c)).toBe("stopped");
});
