import type { Firestore } from "@google-cloud/firestore";
import { initialRunningHead, reserveRunningSlot, settleRunningSlot, runningHistoryFromPages,
  type RunningHead, type RunningPage, type RunningPilot, type RunningSlot } from "../runningVo2Pilot.server";
import type { RunningVo2Feed } from "../runningVo2";

type Reply = Parameters<typeof settleRunningSlot>[3];
type Booking = Parameters<typeof settleRunningSlot>[2];

/** Test-only transport and transaction harness. No default DB or HTTP client.
 * The Firestore emulator and mock share this exact writer and reader. */
export function runningPilotFixture(pilot: RunningPilot, db: Pick<Firestore, "doc" | "runTransaction">) {
  const initial = initialRunningHead(pilot);
  if (!initial) throw Error("Disabled pilot");
  const root = db.doc("fixtureRunningHistory/" + initial.binding);
  const receipt = (date: string) => db.doc(root.path + "/slots/" + date);
  const event = (seq: number) => db.doc(root.path + "/pages/" + seq);

  async function reserve(slot: RunningSlot) {
    return db.runTransaction(async tx => {
      const head = (await tx.get(root)).data() as RunningHead | undefined;
      const proposal = reserveRunningSlot(pilot, head ?? initial!, slot);
      if (!proposal) return null;
      const ref = receipt(proposal.booking.date);
      if ((await tx.get(ref)).exists) return null;
      if (!head) tx.create(root, initial!);
      tx.create(ref, proposal.booking);
      return proposal;
    });
  }

  async function publish(booking: Booking, reply: Reply, observedAt: number, knownAt: number) {
    return db.runTransaction(async tx => {
      const [manifest, slot, page] = await tx.getAll(root, receipt(booking.date), event(booking.sequence));
      const saved = slot.data() as Booking | undefined;
      if (!saved || saved.binding !== booking.binding || saved.sequence !== booking.sequence ||
          saved.previous !== booking.previous || saved.date !== booking.date || saved.reservedAt !== booking.reservedAt)
        throw Error("Unbound fixture receipt");
      const current = manifest.data() as RunningHead;
      if (page.exists) {
        const prior = page.data() as RunningPage;
        if (prior.date !== saved.date || prior.binding !== saved.binding || prior.sequence !== saved.sequence ||
            prior.previous !== saved.previous || prior.reservedAt !== saved.reservedAt)
          throw Error("Superseded slot");
        return "replay";
      }
      const settled = settleRunningSlot(pilot, current, saved, reply, observedAt, knownAt);
      tx.create(event(booking.sequence), settled.page);
      tx.set(root, settled.head);
      return "published";
    });
  }

  async function read(uid: string, epoch: number, now: number, staleAfterDays: number | null): Promise<RunningVo2Feed> {
    const failed = { uid, epoch, state: "failed" } as const;
    if (uid !== pilot.owner.uid) return failed;
    try {
      return await db.runTransaction(async tx => {
        const head = (await tx.get(root)).data() as RunningHead | undefined;
        if (!head || head.binding !== initial!.binding || !Number.isInteger(head.length) ||
            head.length < 1 || head.length > 30) return failed;
        const pages: RunningPage[] = [];
        for (let offset = 0; offset < head.length; offset += 10) {
          const refs = Array.from({ length: Math.min(10, head.length - offset) }, (_, i) => event(offset + i + 1));
          for (const snapshot of await tx.getAll(...refs)) pages.push(snapshot.data() as RunningPage);
        }
        const history = runningHistoryFromPages(pilot, uid, head, pages, now);
        return history ? { uid, epoch, state: "ready" as const, history, staleAfterDays } : failed;
      });
    } catch { return failed; }
  }

  /** Execute exactly one synthetic range exchange outside transactions.
   * Request replay never consumes a second supplied response. */
  async function scheduled(slot: RunningSlot, response: Reply, observedAt: number, knownAt: number) {
    const next = await reserve(slot);
    if (!next) return null;
    const disposition = await publish(next.booking, response, observedAt, knownAt);
    return { request: next.request, disposition };
  }

  return { reserve, publish, scheduled, read, root: root.path };
}
