import { describe, expect, it } from "vitest";
import { selectRoutineDiscoveryCandidate as select } from "../routineDiscoverySelection.server";

const NOW = Date.parse("2026-12-13T15:11:00Z");
const pin = { ownerUid: "owner_test", accountLineage: "account_test", epoch: "epoch_test",
  requestBasis: "a".repeat(64), fromMs: NOW - 3_600_000, throughMs: NOW, pageCap: 2, candidateCap: 4 };
const row = { activityId: "9223372036854775807", startTimeGMT: "2026-12-13 15:10:42",
  typeKey: "running", identityDisposition: "clear" };
const result = (candidates: unknown[], patch = {}) => {
  const { ownerUid, accountLineage, epoch, requestBasis, fromMs, throughMs } = pin;
  return { ownerUid, accountLineage, epoch, requestBasis, fromMs, throughMs, receiptCount: 2, terminal: true, candidates, ...patch };
};
describe("routine discovery selection (detached)", () => {
  it("selects exactly one new ordinary-run candidate and preserves the int64 string", () => {
    expect(select(pin, result([row, { ...row, activityId: "2", identityDisposition: "claimed" },
      { ...row, activityId: "3", typeKey: "strength_training" }]), NOW)).toEqual({
      state: "candidate", candidate: { id: row.activityId, startMs: NOW - 18_000 },
    });
  });
  it("distinguishes terminal empty coverage from pending or capped coverage", () => {
    expect(select(pin, result([]), NOW).state).toBe("empty");
    for (const patch of [{ terminal: false }, { receiptCount: 0 }, { receiptCount: 3 }]) {
      expect(select(pin, result([], patch), NOW).state).toBe("review");
    }
  });
  it.each(["possible-healthkit", "unknown", "made-up"])("never silently imports a %s candidate", identityDisposition => {
    expect(select(pin, result([{ ...row, identityDisposition }]), NOW).state).toBe("review");
  });
  it("does not pick among multiple clear results or repeated/conflicting aliases", () => {
    for (const second of [{ ...row, activityId: "2" }, row, { ...row, startTimeGMT: "2026-12-13 15:10:43" }]) {
      expect(select(pin, result([row, second]), NOW).state).toBe("review");
    }
  });
  it("refuses stale, unrelated, malformed and out-of-window evidence rather than silently dropping it", () => {
    for (const patch of [{ ownerUid: "other" }, { accountLineage: "other" }, { epoch: "old" },
      { requestBasis: "b".repeat(64) }, { fromMs: NOW - 10 }, { throughMs: NOW - 10 }]) {
      expect(select(pin, result([row], patch), NOW).state).toBe("review");
    }
    expect(select(pin, result([row]), NOW + 60_001).state).toBe("review");
    for (const candidate of [{ ...row, activityId: 9007199254740992 }, { ...row, startTimeGMT: "2026-12-13 15:11:01" },
      { ...row, startTimeGMT: "2026-12-13 15:10:42Z" }, { ...row, startTimeGMT: "2026-02-30 15:10:42" }]) {
      expect(select(pin, result([candidate]), NOW).state).toBe("review");
    }
  });
  it("rejects non-string scope even when malformed evidence carries the same type", () => {
    for (const patch of [{ ownerUid: true }, { accountLineage: 123 }, { epoch: 45 },
      { requestBasis: ["a".repeat(64)] }]) {
      expect(select({ ...pin, ...patch } as typeof pin, result([row], patch), NOW).state).toBe("review");
    }
  });
  it("never lets a provider-only unsupported or previously claimed list create a selectable activity", () => {
    expect(select(pin, result([{ ...row, typeKey: "walking" },
      { ...row, activityId: "2", identityDisposition: "claimed" }]), NOW).state).toBe("empty");
  });
});
