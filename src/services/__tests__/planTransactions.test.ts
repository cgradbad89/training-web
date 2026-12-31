import { beforeEach, expect, it, vi } from "vitest";
import type { RunningPlan } from "@/types/plan";
import { fetchPlans, mutatePlanInTransaction, setPlanCompletion, updatePlan } from "../plans";
const h = vi.hoisted(() => ({ server: vi.fn(), transaction:vi.fn(), write:vi.fn(), direct:vi.fn() }));
vi.mock("@/lib/firebase", () => ({db:{}}));
vi.mock("firebase/firestore", () => ({ collection: () => "plans", getDocsFromServer: h.server, doc:()=> "plan", runTransaction:h.transaction, setDoc:h.direct }));
const base = {id:"p", planType:"running", name:"Initial", isActive:true, status:"active",
  startDate:"2026-12-14", createdAt:"2026-12-01T00:00:00.000Z", updatedAt:"old", weeks:[]} as unknown as RunningPlan;
let stored: RunningPlan | null;
beforeEach(() => {
  stored = {...base};
  h.write.mockReset(); h.direct.mockReset();
  h.transaction.mockReset().mockImplementation(async (_, run) => run({
    get:async () => ({id:"p", exists:()=>!!stored, data:()=>stored}),
    set:h.write,
  }));
});
it("does not recreate a deleted plan", async () => {
  stored = null;
  expect(await mutatePlanInTransaction("u","p",()=>base)).toEqual({status:"missing"});
  expect(h.write).not.toHaveBeenCalled();
});
it("preserves the second device's rename", async () => {
  stored = {...base,name:"Other"};
  expect(await setPlanCompletion("u",base,"complete")).toMatchObject({name:"Other",status:"completed"});
});
it("keeps the original completion date and writes only once", async () => {
  stored = await setPlanCompletion("u",base,"complete") as RunningPlan;
  expect((await setPlanCompletion("u",base,"complete")).completedAt).toBe(stored.completedAt);
  expect(h.write).toHaveBeenCalledOnce();
});
it("rejects a stale auto-match basis", async () => {
  stored = {...base,name:"Changed"};
  await expect(updatePlan("u",base,base)).rejects.toThrow(/not saved/);
  expect(h.write).not.toHaveBeenCalled();
});
it("rejects an unrelated id", async () => {
  expect(await mutatePlanInTransaction("u","p",p=>({...p,id:"bad"}))).toMatchObject({status:"rejected"});
  expect(h.write).not.toHaveBeenCalled();
});
it("does not queue offline writes", async () => {
  h.transaction.mockRejectedValueOnce(Error("offline"));
  await expect(setPlanCompletion("u",base,"complete")).rejects.toThrow(/offline/);
  expect(h.direct).not.toHaveBeenCalled();
});
it("strips undefined on a reopen", async () => {
  stored = {...base,status:"completed",completedAt:"old"};
  await setPlanCompletion("u",stored,"reopen");
  expect(h.write.mock.calls[0][1]).not.toHaveProperty("completedAt");
});

it.each(["fromCache", "hasPendingWrites"])("requires a confirmed AutoMatch plan basis after %s", async flag => {
  const docs = [{ id: base.id, data: () => base }];
  h.server.mockResolvedValueOnce({ docs, metadata: { [flag]: true } })
    .mockResolvedValueOnce({ docs, metadata: { fromCache: false, hasPendingWrites: false } });
  await expect(fetchPlans("fixture", { serverOnly: true })).rejects.toThrow("Unconfirmed plan snapshot");
  await expect(fetchPlans("fixture", { serverOnly: true })).resolves.toEqual([base]);
});
