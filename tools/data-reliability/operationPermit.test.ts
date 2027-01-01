// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { digest } from "@/lib/garmin/routineContracts.server";
import { admit, type Decision } from "./operationPermit";
import { memoryLedger, fixtureControls } from "./permitFixtures";
import { authority, envelope, selection, signal, keys } from "./reviewFixtures";
import { assessmentTerms, issueSelection, memberPin, type Roster } from "./assessmentBroker";

const revision = "a".repeat(40);
const terms = { operation: digest("operation"), scope: digest("scope"),
  budget: { documents: 114, objects: 22, bytes: 4390080, writes: 0, micros: 4639 } };
const now = Date.parse("2027-01-01T06:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });
function example(changes: Partial<Decision> = {}) {
  const issuer = memoryLedger(), witness = memoryLedger();
  const f = fixtureControls(issuer, witness);
  const token = f.permit("assess",revision,terms,changes);
  const run = () => admit(f.controls,token,"assess",terms.scope,terms.operation,revision,terms.budget,signal());
  return { ...f, issuer, witness, token, run };
}
it.each(["owner","cost","reviewer","controller"] as const)("denies a missing or altered %s signature before spending", async role => {
  const f = example();
  f.token.signatures[role] = f.token.signatures[role === "owner" ? "cost" : "owner"];
  expect(await f.run()).toBeNull();
  expect(f.issuer.spent.size).toBe(0);
});
it.each([
  { incrementalMicros: 1 }, { monthMicros: 5000000 }, { monthMicros: 7995361, warningReviewed: true },
  { monthMicros: -1 }, { monthMicros: NaN }, { epoch: 0 }, { expires: now }, { issued: now + 1 },
  { expires: now + 60001 }, { revision: "b".repeat(40) }, { scope: digest("another") },
  { action: "apply" as const }, { budget: { ...terms.budget, writes: 1 } },
])("refuses unapproved scope, price or time %#", async changes => {
  const f = example(changes as Partial<Decision>);
  expect(await f.run()).toBeNull();
  expect(f.witness.spent.size).toBe(0);
});
it("requires distinct keys and independent ledgers", async () => {
  const f = example();
  f.controls.verification.cost = f.controls.verification.owner;
  expect(await f.run()).toBeNull();
  const g = example();
  g.controls.witness = g.controls.issuer;
  expect(await g.run()).toBeNull();
});
it("requires a current external floor even if both prior stores were restored", async () => {
  const f = example();
  f.pins.clear();
  expect(await f.run()).toBeNull();
  expect(f.issuer.spent.size).toBe(0);
});
it.each(["issuer","witness"] as const)("rejects admission after a single %s rollback and epoch change", async which => {
  const f = example({ monthMicros: 5000000, warningReviewed: true });
  const result = await Promise.all([f.run(),f.run()]);
  expect(result.filter(Boolean)).toHaveLength(1);
  f.controls[which] = memoryLedger();
  const replacement = f.permit("assess",revision,terms,{ epoch: 2 });
  expect(await admit(f.controls,replacement,"assess",terms.scope,terms.operation,revision,terms.budget,signal())).toBeNull();
  expect(() => result.find(Boolean)!.current()).toThrow();
});
it("holds after a lost independent acknowledgement", async () => {
  const f = example();
  f.controls.witness = { async consume(key) { await f.witness.consume(key); throw Error("lost"); } };
  expect(await f.run()).toBeNull();
  f.controls.witness = f.witness;
  expect(await f.run()).toBeNull();
});
it.each(["revoke","expire","rewind","replace"])("checks authority during use on %s", async fault => {
  const f = example();
  const lease = await f.run();
  expect(lease).toBeTruthy();
  if (fault === "revoke") f.withdrawal.abort();
  if (fault === "expire") vi.setSystemTime(now + 60000);
  if (fault === "rewind") vi.setSystemTime(now - 1);
  if (fault === "replace") f.pins.set(terms.operation, { epoch: 2, stamp: digest("new") });
  expect(() => lease!.current()).toThrow();
});
function sample() {
  const g = envelope(selection(undefined, Array.from({ length: 22 }, (_,i) => i)));
  const roster: Roster = { basis: "contemporaneous", source: digest(g.selection.source),
    members: g.selection.targets.map(memberPin), evidence: digest("invented selection"), cutoff: now };
  return { g, roster };
}
it("requires exact original pins, and separately names a different owner selection", () => {
  const { g, roster } = sample();
  expect(assessmentTerms(g,roster).budget).toMatchObject({ documents: 114, objects: 22, writes: 0 });
  expect(issueSelection(authority(g),g,roster,digest(roster),keys.privateKey)).toBeTruthy();
  roster.members.pop(); g.selection.targets.pop(); g.controls.members.pop();
  expect(() => assessmentTerms(g,roster)).toThrow();
  roster.basis = "owner-selected";
  expect(assessmentTerms(g,roster).budget.documents).toBe(109);
});
it.each(["before","after","source","member","seal","cutoff","order"])("withholds issuance on %s", fault => {
  const { g, roster } = sample();
  const t = g.selection.targets[0];
  if (fault === "before") t.startMs = Date.parse("2026-11-09T04:59:59.999Z");
  if (fault === "after") t.startMs = Date.parse("2027-01-01T05:00:00Z");
  if (fault === "source") roster.source = digest("different");
  if (fault === "member") t.object.generation = "600";
  if (fault === "order") roster.members.reverse();
  if (fault === "cutoff") roster.cutoff = t.startMs - 1;
  if (fault === "before" || fault === "after") roster.members[0] = memberPin(t);
  expect(issueSelection(authority(g),g,roster,fault === "seal" ? digest("untrusted") : digest(roster),keys.privateKey)).toBeNull();
});
