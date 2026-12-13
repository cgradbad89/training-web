/** One exact, server-selected comparison and link intent. No routes or production wiring. */
import type { NativeEvidenceBinding } from "./privateHealthKitEvidence.server";
import type { createPrivateHealthKitLink } from "./privateHealthKitLink.server";

type Linker = ReturnType<typeof createPrivateHealthKitLink>;
type ProofBoundIds = Pick<NativeEvidenceBinding, "healthKitId" | "activityId" | "command">;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Construct per verified session from the same immutable binding consumed by the evidence verifier.
 * No input selection, account, or command from the caller can redirect this session. Undo is a
 * separate owner-authorized operation against the exact successful journal, not this proof. */
export function createPrivateHealthKitLinkSession(binding: ProofBoundIds, linker: Pick<Linker, "preview" | "link">) {
  const { command, healthKitId, activityId } = binding;
  if (typeof command !== "string" || !uuid.test(command)) throw Error("Private workout-link intent unavailable");
  const pair = Object.freeze({ healthKitId, activityId });
  return Object.freeze({
    preview: () => linker.preview(pair),
    async link(input: { operation: string; review: string; confirmed: true }) {
      if (input.operation !== command || input.confirmed !== true) return { status: "denied" } as const;
      return linker.link({ ...pair, operation: command, review: input.review, confirmed: true });
    },
  });
}
