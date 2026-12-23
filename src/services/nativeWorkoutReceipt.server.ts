import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

type Binding = Readonly<{
  operationID: string;
  ownerID: string;
  workoutID: string;
  payloadRevision: number;
  policyRevision: number;
  payloadDigest: string;
}>;

export type SummaryOperation = Binding & Readonly<{
  source: string;
  category: string;
  payload: string;
}>;

export type SummaryOutcome =
  | { readonly accepted: { readonly generation: number } }
  | { readonly heldForReview: Readonly<Record<string, never>> }
  | { readonly rejected: { readonly reason: string } };

export type SummaryReceipt = Binding & Readonly<{
  historyRevision: number;
  outcome: SummaryOutcome;
}>;

export type SummaryLookup =
  | { readonly kind: "found"; readonly receipt: SummaryReceipt }
  | { readonly kind: "authoritativelyAbsent" }
  | { readonly kind: "unknown" };

export function requireEvidence(value: unknown): asserts value {
  if (!value) throw Error("Invalid native summary evidence");
}

export function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    Buffer.byteLength(value) <= 256 && Buffer.from(value).toString("utf8") === value;
}

function exact(value: unknown, keys: string): asserts value is Record<string, unknown> {
  requireEvidence(value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype);
  const names = keys ? keys.split(" ") : [];
  requireEvidence(Reflect.ownKeys(value).length === names.length);
  for (const name of names) {
    const field = Object.getOwnPropertyDescriptor(value, name);
    requireEvidence(field?.enumerable && "value" in field);
  }
}

const uuid = /^[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}$/;
const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
// Local transport ceilings. D16 has no negotiated production payload limit yet.
const maxBytes = 128 * 1024;

export function parseSummaryOperation(input: unknown): SummaryOperation {
  exact(input, "operationID ownerID workoutID source category payloadRevision policyRevision payloadDigest payload");
  const { operationID, ownerID, workoutID, source, category, payloadRevision, policyRevision,
    payloadDigest, payload } = input;
  requireEvidence(identifier(ownerID) && identifier(source) && identifier(category) &&
    typeof workoutID === "string" && uuid.test(workoutID) && positive(payloadRevision) && positive(policyRevision));
  const id = ["v1", base64(ownerID), base64(source), workoutID.toLowerCase(), payloadRevision].join(".");
  requireEvidence(operationID === id && typeof payload === "string" && payload.length <= 4 * Math.ceil(maxBytes / 3));
  const bytes = Buffer.from(payload, "base64");
  requireEvidence(bytes.length <= maxBytes && bytes.toString("base64") === payload);
  const digest = createHash("sha256").update(bytes).digest("base64");
  requireEvidence(payloadDigest === digest);
  return Object.freeze({ operationID, ownerID, workoutID, source, category, payloadRevision, policyRevision,
    payloadDigest, payload });
}

function checkedOutcome(value: SummaryOutcome): SummaryOutcome {
  if ("accepted" in value) {
    exact(value, "accepted");
    exact(value.accepted, "generation");
    const { generation } = value.accepted;
    requireEvidence(positive(generation));
    return { accepted: { generation } };
  }
  if ("rejected" in value) {
    exact(value, "rejected");
    exact(value.rejected, "reason");
    const { reason } = value.rejected;
    requireEvidence(identifier(reason) && /[^\s\u0085]/u.test(reason));
    return { rejected: { reason } };
  }
  exact(value, "heldForReview");
  exact(value.heldForReview, "");
  return { heldForReview: {} };
}

// Keep the complete original and a corruption check private to the store.
// A receipt alone cannot prove category equality. The store must enforce immutability.
export type Decision = Readonly<{
  original: SummaryOperation;
  receipt: SummaryReceipt;
  checksum: string;
}>;

export function decision(original: SummaryOperation, outcome: SummaryOutcome, historyRevision: number): Decision {
  requireEvidence(positive(historyRevision));
  const { operationID, ownerID, payloadDigest, payloadRevision, policyRevision, workoutID } = original;
  const receipt = { historyRevision, operationID, outcome: checkedOutcome(outcome), ownerID,
    payloadDigest, payloadRevision, policyRevision, workoutID };
  // parseSummaryOperation and checkedOutcome construct fields in a fixed order.
  const checksum = createHash("sha256").update(JSON.stringify([original, receipt])).digest("hex");
  return { original, receipt, checksum };
}

export function replay(original: SummaryOperation, stored: Decision, currentRevision: number): SummaryReceipt {
  const { historyRevision, outcome } = stored.receipt;
  const expected = decision(original, outcome, historyRevision);
  requireEvidence(historyRevision <= Math.max(1, currentRevision) && isDeepStrictEqual(stored, expected));
  return expected.receipt;
}
