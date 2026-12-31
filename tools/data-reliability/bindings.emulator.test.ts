// @vitest-environment node
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Firestore, type Timestamp } from "@google-cloud/firestore";
import { expect, it, vi } from "vitest";
import { ownerEmulator } from "@/lib/garmin/__tests__/ownerEmulator";
import { digest } from "@/lib/garmin/routineContracts.server";
import { ownerRoot } from "@/lib/garmin/routineStore.server";
import { authority, envelope, fixtures, keys, selection, signal } from "./reviewFixtures";
import { assessSelection, assessmentTerms, issueSelection, memberPin, type Roster } from "./assessmentBroker";
import { fixtureControls } from "./permitFixtures";
import { custodyTerms, pilotEvidence, proveRestore, fencedAction, type Exclusion } from "./custodyWindow";
import { redemptionLedger, type Ledger } from "./reviewTransport";
import { privateInbox } from "./zoneAssessment";
import { custody, deposit, type Mandate } from "./zoneCustody";

const format = (t: Timestamp) => new Date(t.seconds * 1000).toISOString().slice(0, 19) +
  ("." + String(t.nanoseconds).padStart(9, "0")).replace(/(000)+$/, "").replace(/\.$/, "") + "Z";

it.skipIf(process.env.D19_EMULATOR !== "isolated")("assesses 22 pinned recordings, reopens custody, fences, verifies and reverses only HR", async () => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
    DatabaseSync: new (path: string, opts?: { readOnly: true }) => Ledger & { exec(sql: string): void; close(): void };
  };
  const { db, host, project, rpc } = await ownerEmulator();
  const privateDb = new Firestore({ projectId: project, databaseId: "r1-fixture", host, ssl: false });
  const s = selection(project, fixtures.selected.map((_, i) => i));
  const owner = s.source.owner;
  const root = "users/" + owner + "/";
  const folder = mkdtempSync(join(tmpdir(), "synthetic-rehearsal-"));
  const path = (name: string, gen: string) => join(folder, digest(name) + "-" + gen);
  const ledgerPath = join(folder, "issuer.db"), vaultPath = join(folder, "custodian.db");
  let issuer = new DatabaseSync(ledgerPath), vault = new DatabaseSync(vaultPath);
  issuer.exec("CREATE TABLE spent(id TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
  vault.exec("CREATE TABLE vault(id TEXT PRIMARY KEY, body TEXT NOT NULL)");
  const witness = new DatabaseSync(join(folder, "external.db"));
  witness.exec("CREATE TABLE spent(id TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
  const main = db.batch(), claims = privateDb.batch();
  const parent = (i: number) => db.doc(root + "healthWorkouts/" + s.targets[i].workoutId);
  const override = (i: number) => db.doc(root + "workoutOverrides/" + s.targets[i].workoutId);
  const head = db.doc(root + "ownerWorkoutControl/d27"), prefs = db.doc(root + "settings/prefs");
  const body = JSON.stringify({ ownerID: owner, epoch: "garmin-d27", policyRevision: 3, version: 1, history: 1,
    lease: 0, draining: 0, count: 22, chunks: [digest("attested")], decisions: [] });
  const grant = envelope(s, body);
  try {
    main.create(head, { body, checksum: digest(body) });
    main.create(prefs, fixtures.selected[0].context.settings);
    main.create(override(16), { userId: owner, workoutId: s.targets[16].workoutId, isExcluded: true });
    for (const [i,t] of s.targets.entries()) {
      const { pin, context } = fixtures.selected[i];
      const data = JSON.parse(await fixtures.reader.get("parent", pin, signal())).data;
      main.create(parent(i), { ...data, startDate: new Date(data.startDate), endDate: new Date(data.endDate), other: { keep: i } });
      main.create(db.doc(root + "ownerWorkoutControl/d27-pub-" + t.workoutId),
        JSON.parse(await fixtures.reader.get("receipt", pin, signal())).data);
      claims.create(privateDb.doc(ownerRoot(owner) + "/d27Claims/" + t.claim), context.imported);
      writeFileSync(path(s.bucket + "/" + t.object.key, t.object.generation),
        await fixtures.reader.get("detail", pin, signal()), { flag: "wx", mode: 0o400 });
    }
    const writes = await main.commit(), held = await claims.commit();
    grant.controls.head = format(writes[0].writeTime);
    grant.controls.settings = format(writes[1].writeTime);
    grant.controls.members[16].override = format(writes[2].writeTime);
    for (const [i,t] of s.targets.entries()) {
      t.parentStamp = format(writes[3+i*2].writeTime);
      t.receiptStamp = format(writes[4+i*2].writeTime);
      t.claimStamp = format(held[i].writeTime);
      t.membershipRevision = grant.controls.head;
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Math.max(Date.now(), Date.parse("2027-01-02T12:00:00Z")) + 1000);
    s.issued = Date.now();
    s.expires = s.issued + 60000;
    const trust = authority(grant);
    const roster: Roster = { basis: "contemporaneous", source: digest(s.source), evidence: digest("synthetic roster"),
      cutoff: s.issued, members: s.targets.map(memberPin) };
    const rosterDigest = digest(roster);
    const ticket = issueSelection(trust, grant, roster, rosterDigest, keys.privateKey)!;
    const approval = fixtureControls(redemptionLedger(issuer), redemptionLedger(witness));
    const readPermit = approval.permit("assess", grant.revision, assessmentTerms(grant,roster));
    const inbox = privateInbox();
    const generation = vi.fn(async (name: string, gen: string, limit: number) => {
      const file = path(name, gen);
      if (statSync(file).size !== limit) throw Error();
      return new Response(readFileSync(file), { headers: { "x-goog-generation": gen } });
    });
    const assess = () => assessSelection({ trust, controls: approval.controls, verifier: keys.publicKey, roster, rosterDigest,
      generation, inbox: inbox.accept }, ticket, readPermit, signal());
    const result = await assess();
    issuer.close();
    issuer = new DatabaseSync(ledgerPath);
    approval.controls.issuer = redemptionLedger(issuer);
    expect(await assess()).toEqual({ status: "denied" });
    // Simulate restoration of the primary ledger to an empty earlier point.
    const stale = new DatabaseSync(join(folder, "stale.db"));
    try {
      stale.exec("CREATE TABLE spent(id TEXT PRIMARY KEY, expires INTEGER NOT NULL)");
      approval.controls.issuer = redemptionLedger(stale);
      expect(await assess()).toEqual({ status: "denied" });
    } finally { stale.close(); }
    approval.controls.issuer = redemptionLedger(issuer);
    expect(result).toMatchObject({ status: "complete", attempted: { documents: 114, objects: 22 },
      counts: { proposed: 14, existing: 5, unavailable: 1, partial: 1, edited: 1 } });
    expect(generation).toHaveBeenCalledTimes(22);
    if (result.status !== "complete") throw Error("Assessment incomplete");
    expect(result.receivedBytes).toBeLessThanOrEqual(result.reserved.bytes);
    expect(result.attempted).toEqual(result.reserved);
    console.info(JSON.stringify({ demo: "review", ...result, manifestBytes: Buffer.byteLength(ticket.body) }));
    expect(JSON.stringify(result)).not.toMatch(/workout|700000|owner|anchor|objectKey|heartRate|subject|revision/i);
    expect(await assess()).toEqual({ status: "denied" });
    const proposals = inbox.take()!;
    expect(inbox.take()).toBeUndefined();
    expect(proposals).toHaveLength(14);
    const seals = proposals.map(c => deposit(vault, c));
    expect(() => deposit(vault, proposals[0])).toThrow();
    vault.close();
    vault = new DatabaseSync(vaultPath, { readOnly: true });

    async function authorize(i: number, action: Mandate["action"], withdrawn = false): Promise<Mandate> {
      const { scope, target, approval } = proposals[i], seal = seals[i];
      const key = digest(["zone-custody/v1", scope, target.workoutId]);
      const issued = Date.now(), expires = issued + 60000;
      const stamp = await db.doc("syntheticZoneFences/" + key).set({ scope, seal, issued, expires, action,
        exclusive: true, withdrawn, claimCurrent: true, generationCurrent: true });
      return { mode: "isolated-emulator", project, source: s.source, approval, revision: trust.revision, seal,
        action, issued, expires, stop: signal(), fenceStamp: format(stamp.writeTime) };
    }
    const step = async (i: number, action: Mandate["action"]) => custody(await authorize(i, action), vault);
    // Independent fixture harness, outside the metered diagnostic, proves
    // the issuer and every diagnostic GET left both databases unchanged.
    const unchanged = await db.getAll(head, prefs, override(16), ...s.targets.flatMap((t,i) =>
      [parent(i), db.doc(root + "ownerWorkoutControl/d27-pub-" + t.workoutId)]));
    const privateRows = await privateDb.getAll(...s.targets.map(t => privateDb.doc(ownerRoot(owner) + "/d27Claims/" + t.claim)));
    expect(unchanged.map(row => format(row.updateTime!))).toEqual(writes.map(w => format(w.writeTime)));
    expect(privateRows.map(row => format(row.updateTime!))).toEqual(held.map(w => format(w.writeTime)));
    expect((await db.getAll(...s.targets.map((_,i) => override(i)))).filter(row => row.exists)).toHaveLength(1);
    const before = await parent(0).get();
    expect(format(before.updateTime!)).toBe(s.targets[0].parentStamp);
    expect(await step(0, "verify")).toBe("original");
    const permit = await authorize(0, "apply");
    expect(await custody({ ...permit, stop: AbortSignal.abort() }, vault)).toBe("held");
    expect(await custody({ ...permit, expires: Date.now() }, vault)).toBe("held");
    expect(await custody({ ...permit, seal: seals[1] }, vault)).toBe("held");
    expect(await custody({ ...permit, source: { ...s.source, account: "changed" } }, vault)).toBe("held");
    expect(await custody(await authorize(0, "apply", true), vault)).toBe("held");
    expect(await custody(permit, vault)).toBe("held");
    // Separate file and independent read-only client. No live storage,
    // protection or real backup path participates in this restoration drill.
    const backupPath = join(folder, "restore.db");
    writeFileSync(backupPath, readFileSync(vaultPath), { mode: 0o400, flag: "wx" });
    const backup = new DatabaseSync(backupPath, { readOnly: true });
    let verified: string | null = null;
    const run = async (action: Mandate["action"], fault?: "expired" | "release" | "stale", index = 0,
      approved?: Mandate) => {
      const m = approved ?? await authorize(index, action);
      const c = proposals[index], t = c.target;
      const lock: Exclusion = { window: digest("exclusive"), scope: c.scope, seal: m.seal, action,
        claims: digest([t.claim,t.claimStamp,t.sourceRevision]), generation: digest(t.object),
        membership: digest([t.membershipRevision,c.headChecksum,t.workoutId]),
        controls: digest([c.settingsStamp,c.anchors,t.receiptStamp,null,false]), fenceStamp: m.fenceStamp,
        restored: proveRestore(vault,backup,m.seal), pilot: seals[0], previousVerification: index === 0 ? null : verified };
      const signed = approval.permit(action,m.revision,custodyTerms(m,lock),{ expires: m.expires });
      if (fault === "stale") lock.generation = digest("changed");
      return fencedAction({ controls: approval.controls, primary: vault, restoredCopy: backup, current: () => lock,
        released: fault === "release" ? AbortSignal.abort() : signal() },
        fault === "expired" ? { ...m, expires: Date.now() } : m, signed);
    };
    try {
      for (const reason of ["expired","release","stale"] as const) expect(await run("apply", reason)).toBe("held");
      expect(await run("apply",undefined,6)).toBe("held");
      expect(await run("apply")).toBe("verify-required");
      // Reconcile the lost reply using a fresh read-only mandate and vault.
      vault.close();
      vault = new DatabaseSync(vaultPath, { readOnly: true });
      expect(await run("verify")).toBe("applied");
      const applied = await parent(0).get();
      expect(applied.data()).toEqual({ ...before.data(), d27HrZones: proposals[0].value });
      expect(await run("apply")).toBe("held");
      expect((await parent(0).get()).updateTime).toEqual(applied.updateTime);
      verified = pilotEvidence(digest("exclusive"), grant.approval, seals[0]);
      // Race the exact same approved operation. Only the winner of the
      // durable redemption may enter the Firestore transaction.
      const match = await authorize(4, "apply");
      const race = await Promise.all([run("apply",undefined,4,match),run("apply",undefined,4,match)]);
      expect(race.sort()).toEqual(["held","verify-required"]);
      expect(await run("verify",undefined,4)).toBe("applied");
      expect(await run("reverse",undefined,4)).toBe("verify-required");
      expect(await run("verify",undefined,4)).toBe("reversed");
      console.info("Single-spend race admitted one writer and rejected its competing duplicate");
      expect(await run("reverse")).toBe("verify-required");
      expect(await run("verify")).toBe("reversed");
      expect((await parent(0).get()).data()).toEqual(before.data());
      console.info("Restored typed vault, fenced application, independent verification and reversal passed");
    } finally { backup.close(); }
    expect(await step(0, "apply")).toBe("held");
    expect(await step(0, "reverse")).toBe("held");
    expect(await step(1, "apply")).toBe("verify-required");
    await parent(1).update({ "other.keep": 42 });
    expect(await step(1, "reverse")).toBe("held");
    await parent(1).update({ "other.keep": 1 });
    expect(await step(1, "reverse")).toBe("held");
    await override(2).create({ isExcluded: true });
    expect(await step(2, "apply")).toBe("held");
    await db.doc(root + "ownerWorkoutControl/d27-pub-" + s.targets[5].workoutId).update({ outcome: "withdrawn" });
    expect(await step(5, "apply")).toBe("held");
    await prefs.update({ maxHeartRate: 184 });
    expect(await step(3, "apply")).toBe("held");
  } finally {
    vi.useRealTimers();
    issuer.close();
    vault.close();
    witness.close();
    await Promise.all([db.terminate(), privateDb.terminate(), rpc.close()]);
  }
}, 60000);
