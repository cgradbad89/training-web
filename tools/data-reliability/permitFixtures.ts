import { generateKeyPairSync, sign } from "node:crypto";
import { digest } from "@/lib/garmin/routineContracts.server";
import { decisionBytes, type Controls, type Decision, type Permit } from "./operationPermit";
import type { Redemption } from "./reviewAuthority";

const roles = ["owner","reviewer","cost","controller"] as const;
const pair = () => generateKeyPairSync("ed25519");
const keys = { owner: pair(), reviewer: pair(), cost: pair(), controller: pair() };
export function memoryLedger() {
  const spent = new Set<string>();
  return {
    spent,
    async consume(key: string) {
      if (spent.has(key)) return false;
      spent.add(key);
      return true;
    },
  };
}
export function fixtureControls(issuer: Redemption = memoryLedger(), witness: Redemption = memoryLedger()) {
  const withdrawal = new AbortController();
  const pins = new Map<string,{ epoch: number; stamp: string }>();
  const controls: Controls = {
    issuer, witness, withdrawn: withdrawal.signal,
    verification: { owner: keys.owner.publicKey, reviewer: keys.reviewer.publicKey,
      cost: keys.cost.publicKey, controller: keys.controller.publicKey },
    floor: operation => pins.get(operation) ?? null,
  };
  function permit(action: Decision["action"], revision: string,
    terms: Pick<Decision,"scope"|"operation"|"budget">, changes: Partial<Decision> = {}): Permit {
    const decision: Decision = { mode: "isolated-emulator", action, revision, operation: terms.operation,
      scope: terms.scope, budget: { ...terms.budget }, epoch: 1, issued: Date.now(), expires: Date.now() + 60000,
      incrementalMicros: 0, monthMicros: 3000, warningReviewed: false, ...changes };
    pins.set(decision.operation, { epoch: decision.epoch, stamp: digest(decision) });
    const signatures = {} as Permit["signatures"];
    for (const r of roles) signatures[r] = sign(null, decisionBytes(r, decision), keys[r].privateKey).toString("base64url");
    return { decision, signatures };
  }
  return { controls, permit, pins, withdrawal };
}
