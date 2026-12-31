/** Aggregate evidence only. Counts are in the units of the individual
 * checkpoint (e.g. fields, intervals, or assignments), never across stages. */
export const metrics = [
  "hrZones", "hrStream", "mileSplits", "dynamics", "energy", "vo2", "shoes", "plan", "history",
] as const;
export const stages = [
  "acquisition", "retention", "publication", "reader", "qualification", "presentation",
] as const;
export type Metric = typeof metrics[number];
export type Stage = typeof stages[number];
export type Evidence =
  | { observed: number; expected: number; measuredZero?: true }
  | "unsupported" | "stale" | "unverified" | "excluded" | "withheld" | "explicit-none";
export type Trace = Partial<Record<Stage, Evidence>>;
export type StageEvidence = Record<Metric, Evidence>;

function outcome(evidence: Evidence | undefined) {
  if (evidence === undefined) return "unverified";
  if (typeof evidence === "string") {
    switch (evidence) {
      case "unsupported": case "stale": case "unverified":
      case "excluded": case "withheld": case "explicit-none": return evidence;
      default: throw Error("Invalid evidence");
    }
  }
  const { observed, expected, measuredZero } = evidence;
  if (!Number.isSafeInteger(expected) || expected < 1 || !Number.isSafeInteger(observed) ||
      observed < 0 || observed > expected || (measuredZero !== undefined &&
        (measuredZero !== true || observed !== expected))) throw Error("Invalid coverage");
  if (observed === 0) return "missing";
  if (observed < expected) return "partial";
  return measuredZero ? "zero" : "present";
}

type State = ReturnType<typeof outcome>;
export type Counts = Record<Metric, Partial<Record<Stage, Partial<Record<State, number>>>>>;

/** First evidenced gap. Never infer acquisition failure from a later omission.
 * A measured zero can still be lost by a later reader or presenter. */
export function classify(trace: Trace): { stage: Stage; state: State } {
  for (const stage of stages) {
    const state = outcome(trace[stage]);
    if (stage === "presentation" || (state !== "present" && state !== "zero")) return { stage, state };
  }
  throw Error("Incomplete diagnostic");
}

export function countRun(counts: Counts, evidence: Record<Stage, StageEvidence>) {
  for (const metric of metrics) {
    const trace: Trace = {};
    for (const stage of stages) trace[stage] = evidence[stage][metric];
    const { stage, state } = classify(trace);
    const bucket = (counts[metric] ??= {})[stage] ??= {};
    bucket[state] = (bucket[state] ?? 0) + 1;
  }
}
