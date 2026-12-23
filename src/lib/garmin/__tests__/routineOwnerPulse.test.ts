// @vitest-environment node
import { expect, it, vi } from "vitest";
import { freshness } from "../routineFreshness.server";
import { emptyLedger } from "../routineStore.server";
import { digest, type Context, type Policy } from "../routineContracts.server";
import { routineMembership } from "../routineMembership.server";
import type { Keys } from "../routineDeployment.server";
import { inventoryConflicts, ownerWorkoutInventory, type OwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { decodeOwnerSummary } from "@/services/ownerWorkoutParent.server";
import { ownerOperation } from "./ownerEmulator";

function session() {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const p = { ownerUid:"demo",epoch:"epoch",database:"r1-fixture",opensAt:now-1000,endsAt:now+86400000,grantExpiry:now+86400000 } as Policy;
  const time = { at:now, allowed:true };
  const ledger = emptyLedger(p);
  const read = vi.fn<Context["store"]["read"]>(async()=>ledger);
  const context:Context = { policy:p,store:{database:p.database,read,once:async()=>{throw Error("unexpected write");}},
    enabled:()=>time.allowed,now:()=>time.at };
  let change!:()=>void;
  const detach = vi.fn();
  const watch = (qualify: NonNullable<Parameters<typeof freshness>[5]>) => {
    const legacy=vi.fn(async()=>true);
    const reader=freshness(context,notify=>{change=notify;notify();return detach;},async()=>time.allowed,
      new AbortController().signal,legacy,qualify).body!.getReader();
    return { reader, legacy, notify:()=>change(), async frame(){
      const row=await reader.read();
      return row.done ? null : JSON.parse(new TextDecoder().decode(row.value));
    }};
  };
  return { time,watch,now,detach,context,read,ledger };
}

it.each([4999,5000])("enforces the strict shared %i ms deadline after qualification",async ms=>{
  const {watch,time,now}=session();
  const stream=watch(async()=>{time.at+=ms;return 1;});
  expect(await stream.frame()).toEqual(ms===4999?{version:0,shared:1,until:now+20000}:null);
  expect(stream.legacy).not.toHaveBeenCalled();
  await stream.reader.cancel();
});

it.each([1,2])("supersedes a stale pulse during scan %i without a withdrawal or targeted lookup",async position=>{
  const {watch,detach}=session();
  const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  let count=0;
  const stream=watch(async(_v,_until,_signal,current)=>{
    const mine=++count;
    for (let scan=1;scan<=2;scan++) {
      if (mine===1 && scan===position) { entered.resolve(); await release.promise; }
      if (!current()) throw Error("Stale scan");
    }
    return mine;
  });
  await entered.promise;
  stream.notify();
  expect(await stream.frame()).toEqual({version:-1,until:0});
  expect(await stream.frame()).toMatchObject({version:0,shared:2});
  release.resolve();
  await Promise.resolve();
  stream.notify();
  expect(await stream.frame()).toEqual({version:-1,until:0});
  expect(await stream.frame()).toMatchObject({version:0,shared:3});
  expect(stream.legacy).not.toHaveBeenCalled();
  await stream.reader.cancel();
  expect(detach).toHaveBeenCalledOnce();
});

it("rejects authority loss between scans without issuing a frame",async()=>{
  const {watch,time}=session();
  expect(await watch(async()=>{time.allowed=false;return 1;}).frame()).toBeNull();
});

it("rejects over-capacity history instead of truncating",()=>{
  expect(()=>inventoryConflicts(Array(3201).fill(null))).toThrow();
});
it.each([{source:"manual"},{distanceMeters:1},{schema:"mea-workout/v2"},{durationSeconds:601},
  {isRunLike:false},{startMs:0},{generation:8},{workoutId:"not-a-uuid"}])("refuses malformed MEA field %j",patch=>{
  const op=ownerOperation("demo","00000000-0000-4000-8000-000000000001",1700000000000);
  const data=JSON.parse(Buffer.from(op.payload,"base64").toString());
  expect(()=>decodeOwnerSummary(Buffer.from(JSON.stringify({...data,...patch})),op)).toThrow();
});

function membershipPulse(fault = "") {
  const { context, ledger, read, time, now } = session();
  ledger.intervals = [];
  let lease = 0;
  const snapshot = () => ({
    rows: [], conflicts: [], reviews: 0, decisions: [], draining: 0,
    version: 1, history: 1, lease,
  });
  const scans = vi.fn(snapshot);
  const inventory = {
    session: { ownerID: context.policy.ownerUid, epoch: context.policy.epoch },
    async lease(verify: (v: ReturnType<typeof snapshot>) => Promise<void>, until: number) {
      time.at += 1100;
      await verify(scans());
      lease = until;
      return 1;
    },
    async view() {
      time.at += 850;
      const second = scans();
      if (fault === "lease") second.lease--;
      if (fault === "shared") second.version++;
      return second;
    },
  } as unknown as OwnerInventory;
  const member = routineMembership(context, inventory, {} as Keys, async () => { throw Error("No coverage"); });
  read.mockImplementation(async () => {
    time.at += 450;
    const n = read.mock.calls.length;
    return { ...ledger, ...(n === 2 && fault === "held" ? { held: true } : {}),
      ...(n === 3 && fault === "private" ? { version: 1 } : {}) };
  });
  const auth = vi.fn<() => Promise<boolean>>(async () => {
    time.at += 250;
    return fault !== "revoked" || auth.mock.calls.length === 1;
  });
  const reader = freshness(context, notify => { notify(); return () => {}; }, auth,
    new AbortController().signal, async () => false, member.pulse, async () => { time.at += 650; }).body!.getReader();
  return { reader, auth, read, scans, time, now };
}

it("fits two complete scans, two authorizations and final control into one bounded pulse", async () => {
  const { reader, auth, read, scans, time, now } = membershipPulse();
  try {
    const frame = await reader.read();
    expect(frame.done).toBe(false);
    expect(JSON.parse(new TextDecoder().decode(frame.value))).toEqual({ version: 0, shared: 1, until: now + 21350 });
    expect(time.at - now).toBe(4450);
    expect(scans).toHaveBeenCalledTimes(2);
    expect(read.mock.calls.map(args => args[0])).toEqual([undefined, undefined, { controlOnly: true }]);
    expect(auth).toHaveBeenCalledTimes(2);
  } finally { await reader.cancel(); }
});

it.each(["held","lease","shared","private","revoked"])("withholds the frame on post-lease %s failure", async fault => {
  const { reader } = membershipPulse(fault);
  try { expect((await reader.read()).done).toBe(true); }
  finally { await reader.cancel(); }
});

function contestedLease(codes: number[], afterAbort = () => {}) {
  const { context, ledger, watch, time, now } = session();
  ledger.intervals = [];
  const head = { ownerID: "demo", epoch: "epoch", policyRevision: 1, count: 0, chunks: [], decisions: [],
    version: 1, history: 1, draining: 0, lease: 0 };
  const control = {};
  const user = { collection: () => ({ doc: () => control, limit: () => ({}) }) };
  const writes: number[] = [];
  const runTransaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>, options: { maxAttempts?: number }) => {
    const body = JSON.stringify(head);
    let prepared: number | undefined;
    const result = await callback({
      get: async (ref: unknown) => ref === control
        ? { exists: true, get: (key: string) => key === "body" ? body : digest(body) }
        : { size: 0, docs: [] },
      set: (ref: unknown, data: { body: string }) => {
        expect(ref).toBe(control);
        prepared = JSON.parse(data.body).lease as number;
        writes.push(prepared);
      },
    });
    if (prepared !== undefined) {
      expect(options.maxAttempts).toBe(1);
      const code = codes.shift();
      if (code !== undefined) {
        afterAbort();
        head.history++;
        throw Object.assign(new Error("commit"), { code });
      }
      head.lease = prepared;
    }
    return result;
  });
  const inventory = ownerWorkoutInventory({ databaseId: "(default)", projectId: "demo-training",
    doc: () => user, runTransaction } as unknown as Parameters<typeof ownerWorkoutInventory>[0], {
    ownerID: "demo", epoch: "epoch", policyRevision: 1, project: "demo-training",
    now: context.now, current: context.enabled, exclusiveThrough: () => now + 60000,
  });
  const member = routineMembership(context, inventory, {} as Keys, async () => { throw Error("No coverage"); });
  return { time, now, writes, runTransaction, stream: () => watch(member.pulse) };
}

it("revalidates a definitively aborted lease once and emits only the new history at the original expiry", async () => {
  const trial = contestedLease([10], () => { trial.time.at += 1900; });
  const stream = trial.stream();
  try {
    expect(await stream.frame()).toEqual({ version: 0, shared: 2, until: trial.now + 20000 });
    expect(trial.writes).toEqual([trial.now + 20000, trial.now + 20000]);
    expect(trial.runTransaction).toHaveBeenCalledTimes(3);
  } finally { await stream.reader.cancel(); }
});

it.each([4, 7, 14, 10])("keeps commit failure %i bounded and never replays an ambiguous lease", async code => {
  const trial = contestedLease([code, code]);
  expect(await trial.stream().frame()).toBeNull();
  expect(trial.runTransaction).toHaveBeenCalledTimes(code === 10 ? 2 : 1);
});

it.each(["expired", "revoked"])("does not restart an aborted lease after the pulse is %s", async cause => {
  const trial = contestedLease([10], () => {
    if (cause === "expired") trial.time.at += 5000;
    else trial.time.allowed = false;
  });
  expect(await trial.stream().frame()).toBeNull();
  expect(trial.runTransaction).toHaveBeenCalledTimes(1);
});

it("does not treat an aborted inventory read as a rejected commit", async () => {
  const trial = contestedLease([]);
  trial.runTransaction.mockRejectedValueOnce(Object.assign(new Error("read"), { code: 10 }));
  expect(await trial.stream().frame()).toBeNull();
  expect(trial.writes).toHaveLength(0);
  expect(trial.runTransaction).toHaveBeenCalledTimes(1);
});
