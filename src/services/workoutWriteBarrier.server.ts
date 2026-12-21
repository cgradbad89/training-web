import { change, digest, requireR1, type Context } from "@/lib/garmin/routineContracts.server";

// The default-store receipt must be created in the same transaction as
// the parent change. Only an exact authoritative read can release this hold.
export function workoutWriteBarrier(c: Context, inventory?: import("./ownerWorkoutInventory.server").OwnerInventory) {
  return async function mediate<T>(
    uid: string,
    request: unknown,
    signal: AbortSignal,
    readReceipt: (key: string) => Promise<{ key: string; result: T } | undefined>,
    commitOnce: (key: string) => Promise<void>,
  ) {
    requireR1(uid === c.policy.ownerUid);
    const key = digest(["workout-write/v1", uid, request]);
    const until = c.now() + 5000;
    const prior = await readReceipt(key);
    if (!prior) {
      if (inventory) requireR1(await inventory.drain());
      await change(
        c,
        signal,
        until,
        (s) => {
          requireR1(!s.active && !s.barrier);
          s.barrier = key;
        },
        true,
      );
      signal.throwIfAborted();
      requireR1(c.now() < until);
      await commitOnce(key);
    }
    const confirmed = await readReceipt(key);
    requireR1(confirmed && confirmed.key === key);
    await change(
      c,
      signal,
      until,
      (s) => {
        if (prior && s.barrier === null) return;
        requireR1(s.barrier === key);
        s.version++;
        s.barrier = null;
      },
      true,
    );
    return confirmed.result;
  };
}
