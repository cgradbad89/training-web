// @vitest-environment node
import { Timestamp } from "@google-cloud/firestore";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { historicalRow } from "../../src/services/ownerWorkoutParent.server";
import { createPrivateFile } from "./d29Backup.mts";
import { prepareRecovery, verifyRecovery } from "./d29Recovery.mts";
import { consumeTargetedStep, easternWindows, targetContent } from "./d29TargetedApproval.mts";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const now = Date.parse("2027-01-08T12:00:00Z"), hour = 3600_000;
const run = "eeeeeeee-2222-4333-8444-111111111111", thread = "synthetic-thread";
const id = "A1111111-2222-4333-8444-555555555555", code = "c".repeat(40);
const ownerUid = "fixture", ownerAccount = "owner@example.invalid";
const shared = "a".repeat(64), predicted = "b".repeat(64), protectedDigest = "f".repeat(64);
const json = (value: unknown) => JSON.stringify(value) + "\n";

function fixture(options: { consent?: boolean; message?: string; age?: number } = {}) {
  vi.useFakeTimers().setSystemTime(now - (options.age ?? 0));
  vi.stubEnv("CODEX_THREAD_ID", thread);
  const home = realpathSync(mkdtempSync(join(tmpdir(), "targeted-fixture-")));
  dirs.push(home);
  vi.stubEnv("HOME", home);
  const dir = join(home, "training-web-audits", "GAR-HISTORY-TARGETED-01", "execution");
  const day = "2026-12-12", startMs = Date.parse(day + "T14:00:00Z"), endMs = startMs + 600_000;
  const parent = { source: "healthkit", sourceName: "Connect", workoutId: id, activityType: "running",
    isRunLike: true, displayType: "Run", durationSeconds: 600, startDate: Timestamp.fromMillis(startMs),
    endDate: Timestamp.fromMillis(endMs), syncedAt: Timestamp.fromMillis(endMs) };
  const inventoryRow = historicalRow(ownerUid, id, parent, 1);
  const selection = { version: 2, revisions: { ["users/fixture/healthWorkouts/" + id]: "200:0" },
    runs: [{ workoutId: id, parent, inventoryRow, startMs, endMs, receipts: [], subdocs: [],
      manualShoe: { present: false, shoeId: null }, automaticShoe: null, planEntries: [],
      dismissedPairs: [], linkedTo: null, override: null }] };
  const evidence = { ownerUid, ownerAccount, fromDate: day, throughDate: day, onlyDate: day };
  const primary = prepareRecovery(join(dir, "first"), evidence, selection);
  const confirmation = "--confirm-remove=" + verifyRecovery(primary, evidence, selection, vi.fn());
  const secondary = join(dir, "second", "fixture.json");
  for (const suffix of ["", ".verified"]) createPrivateFile(secondary + suffix, readFileSync(primary + suffix, "utf8"));
  vi.setSystemTime(now);
  const groups = [12, 3, 4, 5, 6, 7, 8, 9, 14, 15, 19].map((d, index) => {
    const fromDate = "2026-12-" + String(d).padStart(2, "0");
    const opens = now - hour + index * 3 * hour;
    return { opens, closes: opens + 2 * hour, fromDate, throughDate: index === 9 ? "2026-12-16" : fromDate,
      content: index ? shared : targetContent(selection),
      originals: index === 0 ? [id] : Array.from({ length: index >= 8 ? 0 : index === 1 ? 4 : 5 }, (_, i) => index + "-copy-" + i),
      sources: Array.from({ length: index < 8 ? 1 : [2, 3, 1][index - 8] }, (_, i) => index + "-source-" + i) };
  });
  const bytes = json({ schema: "GAR-HISTORY-TARGETED-01/v1", run, thread, code, ownerUid, ownerAccount,
    issued: now - 3 * hour, initialShared: shared, protectedDigest, groups, plan: { synthetic: true } });
  createPrivateFile(join(dir, "manifest.json"), bytes);
  const manifest = createHash("sha256").update(bytes).digest("hex");
  if (options.consent !== false) {
    // Deliberately fictional run and identities. No accepted message is produced by the guard.
    const message = options.message ?? "I approve GAR-HISTORY-TARGETED-01 run " + run + ", manifest SHA-256 " + manifest +
      ", for GAR-HISTORY-FINAL in malignant-metro production during " + easternWindows(groups) +
      ". I accept the listed losses, source uncertainty, limits and conditional recovery. " +
      "I authorize removal of only the 35 listed Apple copies in eight groups, the eight Garmin replacements, " +
      "six import-only activities, the listed maintenance and sync effects, fresh per-group backup verification, " +
      "linking and reconciliation. Start with December 12 and continue automatically only after it passes. " +
      "Garmin sharing to Apple Health remains off.";
    createPrivateFile(join(dir, "decision-2.json"), json({ received: now - 2 * hour, message }));
  }
  const live: Parameters<typeof consumeTargetedStep>[1] = { run, manifest, code, ownerUid, ownerAccount,
    ...groups[0], index: 0, action: "remove", shared, protectedDigest, predicted, observed: now,
    idle: true, capacity: true, sharingOff: true, proof: { primary, secondary, confirmation } };
  const arm = { ...live, action: "arm" as const, shared: predicted, proof: undefined };
  const reconcile = (changes = {}) => createPrivateFile(join(dir, "0-remove.result"), json({
    sha: manifest, key: "0-remove", before: shared, predicted, after: predicted, outcome: "pass",
    evidence: protectedDigest, ...changes }));
  return { dir, live, arm, reconcile, groups };
}

it("holds Decision 1 even with two independently decoded fresh proofs", () => {
  const { dir, live } = fixture({ consent: false });
  expect(() => consumeTargetedStep(dir, live)).toThrow();
});
it("refuses a paraphrase or an instruction to prepare", () => {
  const { dir, live } = fixture({ message: "Prepare only" });
  expect(() => consumeTargetedStep(dir, live)).toThrow();
});
it.each([
  ["run", { run: "other" }], ["digest", { manifest: shared }], ["checkout", { code: "0".repeat(40) }],
  ["owner", { ownerUid: "other" }], ["source", { sources: ["extra"] }], ["original", { originals: [] }],
  ["protected sibling", { protectedDigest: shared }], ["contents", { content: shared }],
  ["shared revision", { shared: predicted }], ["no capacity", { capacity: false }], ["busy", { idle: false }],
  ["stale observation", { observed: now - 60_000 }], ["missing proof", { proof: undefined }],
] as const)("holds a mismatched %s", (_, change) => {
  const { dir, live } = fixture();
  expect(() => consumeTargetedStep(dir, Object.assign({}, live, change))).toThrow();
});
it("requires the designated thread and an open window", () => {
  const { dir, live } = fixture();
  vi.stubEnv("CODEX_THREAD_ID", "other");
  expect(() => consumeTargetedStep(dir, live)).toThrow();
  vi.stubEnv("CODEX_THREAD_ID", thread);
  vi.setSystemTime(now + hour);
  expect(() => consumeTargetedStep(dir, { ...live, observed: Date.now() })).toThrow();
});
it("keeps the original strict 15-minute proof expiry", () => {
  const { dir, live } = fixture({ age: 900_000 });
  expect(() => consumeTargetedStep(dir, live)).toThrow();
});
it("holds revocation before any step", () => {
  const { dir, live } = fixture();
  createPrivateFile(join(dir, "STOP"), "revoked");
  expect(() => consumeTargetedStep(dir, live)).toThrow();
});
it("allows the bound proof only once and stops on lost acknowledgement", () => {
  const { dir, live, arm } = fixture();
  consumeTargetedStep(dir, live);
  expect(() => consumeTargetedStep(dir, live)).toThrow();
  expect(() => consumeTargetedStep(dir, arm)).toThrow();
});
it("requires the predicted shared revision and an independent matching outcome", () => {
  const { dir, live, arm, reconcile } = fixture();
  consumeTargetedStep(dir, live);
  reconcile();
  expect(() => consumeTargetedStep(dir, { ...arm, shared })).toThrow();
  consumeTargetedStep(dir, arm);
});
it("rejects changing the prediction after the fact", () => {
  const { dir, live, arm, reconcile } = fixture();
  consumeTargetedStep(dir, live);
  reconcile({ predicted: shared, after: shared });
  expect(() => consumeTargetedStep(dir, { ...arm, shared })).toThrow();
});
it("blocks a failed pilot from releasing the next date", () => {
  const { dir, live, arm, reconcile, groups } = fixture();
  consumeTargetedStep(dir, live);
  reconcile();
  consumeTargetedStep(dir, arm);
  const done = (action: string, outcome: string) => createPrivateFile(join(dir, "0-" + action + ".result"),
    json({ sha: live.manifest, key: "0-" + action, before: predicted, predicted, after: predicted, outcome, evidence: shared }));
  done("arm", "pass");
  consumeTargetedStep(dir, { ...arm, action: "link" });
  done("link", "fail");
  vi.setSystemTime(now + 3 * hour);
  expect(() => consumeTargetedStep(dir, { ...live, ...groups[1], index: 1, shared: predicted, observed: Date.now() })).toThrow("Prior step not reconciled");
});

it("cannot change the replay directory by copying a pristine authorization", () => {
  const { dir, live } = fixture();
  const alternate = dir + "-copy";
  cpSync(dir, alternate, { recursive: true });
  consumeTargetedStep(dir, live);
  expect(() => consumeTargetedStep(alternate, live)).toThrow();
});
it("requires a separate matching recovery and a current local code", () => {
  const { dir, live } = fixture();
  const proof = live.proof!;
  expect(() => consumeTargetedStep(dir, { ...live, proof: { ...proof, secondary: proof.primary } })).toThrow();
  expect(() => consumeTargetedStep(dir, { ...live, proof: { ...proof, confirmation: "--confirm-remove=wrong" } })).toThrow();
});
