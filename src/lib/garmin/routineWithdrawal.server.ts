import { change, requireR1, type Context } from "./routineContracts.server";

export function withdraw(
  c: Context,
  uid: string,
  expected: { claim: string; workoutId: string; revision: number; generation: string },
  signal: AbortSignal,
) {
  requireR1(uid === c.policy.ownerUid);
  return change(
    c,
    signal,
    c.now() + 5000,
    (s, at) => {
      const a = s.commands[s.heads[expected.workoutId]],
        p = a?.publication;
      requireR1(
        !s.barrier &&
          p &&
          !a.quarantine &&
          !a.withdrawn &&
          a.receipt &&
          s.reverse[expected.workoutId] === expected.claim &&
          p.workoutId === expected.workoutId &&
          p.canonicalKey === expected.claim &&
          p.headRevision === expected.revision &&
          p.detailGeneration === expected.generation,
      );
      a.withdrawn = { revision: p.headRevision + 1, generation: expected.generation, at };
      s.tombstones.push(expected.workoutId);
      return ++s.version;
    },
    true,
    { workout: expected.workoutId },
  );
}
