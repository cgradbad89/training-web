import { requireR1, type Attempt } from "./routineContracts.server";
import { routineTerminalProofDigest } from "./routineTerminalSettlement.server";

export function receiptPayload(a: Attempt) {
  const { publication, revision } = a;
  requireR1(publication && revision);
  return { publication, revision, terminalDigest: routineTerminalProofDigest(publication.terminal, revision) };
}
