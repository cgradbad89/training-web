import { createHash } from "node:crypto";
import type { Doc, ImportPin, Stamp } from "./durableImport.mts";
import type { AcquisitionBudgetRow } from "./durableImportBudget.mts";

export const acquisitionSteps = ["associated", "detail", "fit", "page", "token"] as const;
export type AcquisitionStep = typeof acquisitionSteps[number];
export type AcquisitionProfile = Readonly<{ authorityDigest: string; steps: readonly AcquisitionStep[] }>;
const sha256 = /^[0-9a-f]{64}$/;
export const digestAcquisition = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const safe = (n: unknown, lo: number, hi: number) => typeof n === "number" && Number.isSafeInteger(n) && n >= lo && n <= hi;
export function validAcquisitionProfile(p: AcquisitionProfile | undefined): p is AcquisitionProfile {
  return !!p && Object.keys(p).length === 2 && typeof p.authorityDigest === "string" && sha256.test(p.authorityDigest) &&
    Array.isArray(p.steps) && p.steps.length >= 3 && p.steps.length <= acquisitionSteps.length &&
    p.steps.includes("token") && p.steps.includes("detail") && p.steps.includes("fit") &&
    p.steps.every((s, i) => acquisitionSteps.includes(s) && (!i || p.steps[i - 1] < s));
}
export const acquisitionScope = (p: ImportPin) => JSON.stringify([p.owner, p.account, p.workout, p.command, p.dispatch, p.cutoff,
  ...(p.acquisition ? [p.acquisition.authorityDigest, [...p.acquisition.steps]] : [])]);
export const stepFingerprint = (p: ImportPin, principal: string, step: string) =>
  digestAcquisition(JSON.stringify(["training-web-private-acquisition-v1", acquisitionScope(p), principal, step]));
export const acquisitionStepCaps: Readonly<Record<AcquisitionStep, number>> = Object.freeze({
  token: 8192, page: 524288, detail: 524288, associated: 524288, fit: 8 * 1024 * 1024,
});
export const compactMaxBytes = 8 * 1024 * 1024;
export const compareStamp = (a: Stamp, b: Stamp) => a.seconds - b.seconds || a.nanoseconds - b.nanoseconds;
const validStamp = (s: Stamp) => !!s && safe(s.seconds, 0, Number.MAX_SAFE_INTEGER) && safe(s.nanoseconds, 0, 999_999_999);
export const cutoffStamp = (cutoff: number): Stamp => ({
  seconds: Math.floor(cutoff / 1000), nanoseconds: cutoff % 1000 * 1e6,
});

export function validCompletedBudget(p: ImportPin, attempts: Readonly<Record<string, number>>, bytes: number) {
  const profile = p.acquisition;
  if (!validAcquisitionProfile(profile) || !attempts || !safe(bytes, 1, compactMaxBytes) ||
      Object.keys(attempts).length !== profile.steps.length) return false;
  let total = 0;
  for (const step of profile.steps) {
    const f = stepFingerprint(p, profile.authorityDigest, step);
    const count = attempts[f];
    if (!Object.hasOwn(attempts, f) || !safe(count, 1, acquisitionStepCaps[step])) return false;
    total += count;
  }
  return total === bytes;
}

export function inspectAcquisitionSeal(p: ImportPin, row: Doc<AcquisitionBudgetRow> | undefined, admitted: Stamp) {
  try {
    if (!row || !validAcquisitionProfile(p.acquisition) || !validStamp(admitted) || !validStamp(row.create) ||
        !validStamp(row.update) || compareStamp(admitted, row.create) > 0 ||
        compareStamp(row.create, row.update) > 0 || compareStamp(row.update, cutoffStamp(p.cutoff)) >= 0) return undefined;
    const b = row.data;
    if (acquisitionScope(b.pin) !== acquisitionScope(p) || b.authorityDigest !== p.acquisition.authorityDigest ||
        !sha256.test(b.session) || b.closed !== true || !b.seal || !sha256.test(b.seal.digest) ||
        !safe(b.seal.bytes, 1, compactMaxBytes) || !validCompletedBudget(p, b.attempts, b.bytes) ||
        !Array.isArray(b.completed) || b.completed.length !== p.acquisition.steps.length ||
        !Object.keys(b.attempts).every(f => b.completed!.includes(f))) return undefined;
    const identity = digestAcquisition(JSON.stringify(["training-web-private-acquisition-seal-v1", acquisitionScope(p),
      b.session, p.acquisition.steps.map(s => b.attempts[stepFingerprint(p, b.authorityDigest, s)]),
      b.bytes, b.seal.digest, b.seal.bytes, row.update.seconds, row.update.nanoseconds]));
    return { identity, digest: b.seal.digest, bytes: b.seal.bytes, session: b.session, at: row.update } as const;
  } catch { return undefined; }
}
