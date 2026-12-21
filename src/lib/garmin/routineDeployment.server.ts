import type { KeyObject } from "node:crypto";
import {
  digest,
  exact,
  requireR1,
  supervisedTarget,
  type Release,
  type Signed,
  type Context,
} from "./routineContracts.server";
import { verifySeal } from "./routineIssuer.server";

export type Keys = Record<
  "root" | "dispatch" | "coverage" | "budget" | "outdoor" | "witness" | "selection" | "recovery",
  KeyObject
>;
export function keySetHash(keys: Keys) {
  exact(keys, "root dispatch coverage budget outdoor witness selection recovery");
  const values = Object.entries(keys)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, key]) => {
      requireR1(key.type === "public" && key.asymmetricKeyType === "ed25519");
      return [name, key.export({ type: "spki", format: "der" }).toString("hex")];
    });
  requireR1(new Set(values.map((x) => x[1])).size === values.length);
  return digest(values);
}
export function policyRoot(p: Context["policy"]) {
  return digest({ ...p, deploymentHash: "" });
}
export function verifyDeploymentBinding(
  c: Pick<Context, "policy" | "now" | "trust">,
  proof: Signed<Release>,
  keys: Keys,
  observed: Release,
) {
  const r = verifySeal(proof, "deployment", keys.root),
    p = c.policy,
    t = c.now();
  exact(
    r,
    "v mode project region service revision runtimePrincipal invokerPrincipal audience issuer subject ociDigest sourceTree configHash policyRoot keySetHash storeBindingHash validFromMs expiresMs",
  );
  requireR1(
    (r.mode === "fixture"
      ? !c.trust &&
        r.project === "demo-training" &&
        p.database === "r1-fixture" &&
        p.bucket === "demo-bucket" &&
        r.issuer === "fixture" &&
        r.subject === "invoker" &&
        r.runtimePrincipal === "worker@demo.invalid" &&
        r.invokerPrincipal === "invoker@demo.invalid" &&
        r.service === "worker" &&
        r.region === "us-east1" &&
        r.revision === "synthetic" &&
        r.audience === "https://worker.invalid"
      : r.mode === "production" &&
        c.trust &&
        Object.isFrozen(c.trust) &&
        c.trust.releaseHash === digest(r) &&
        c.trust.keysHash === keySetHash(keys) &&
        ((r.project === "malignant-metro" &&
          p.database === "training-garmin-private" &&
          p.bucket === "malignant-metro-training-garmin-private" &&
          [r.runtimePrincipal, r.invokerPrincipal].every((email) =>
            /^[a-z0-9-]+@malignant-metro\.iam\.gserviceaccount\.com$/.test(email),
          )) ||
          (r.project === supervisedTarget.project &&
            r.service === supervisedTarget.service &&
            r.region === supervisedTarget.region &&
            r.runtimePrincipal === supervisedTarget.runtimePrincipal &&
            r.invokerPrincipal === supervisedTarget.invokerPrincipal &&
            p.database === supervisedTarget.database &&
            p.bucket === supervisedTarget.bucket &&
            p.prefix === supervisedTarget.prefix &&
            p.limits?.imports === 1 && p.limits.requests === 4 && p.limits.bytes === 8388608 &&
            p.endsAt - p.opensAt <= 2700000 && p.endsAt <= Date.parse("2026-12-21T05:00:00Z"))) &&
        /^https:\/\/[a-z0-9-]+\.[a-z0-9.-]*run\.app$/.test(r.audience) &&
        r.issuer === "https://accounts.google.com" &&
        /^\d{10,30}$/.test(r.subject) &&
        r.runtimePrincipal !== r.invokerPrincipal) &&
      typeof p.accountDigest === "string" &&
      /^[a-f0-9]{64}$/.test(p.accountDigest) &&
      r.v === "r1-deployment-1" &&
      digest(r) === digest(observed) &&
      digest(r) === p.deploymentHash &&
      r.policyRoot === policyRoot(p) &&
      r.keySetHash === keySetHash(keys) &&
      r.storeBindingHash === digest([r.project, p.database, p.bucket, p.prefix]) &&
      /^r1\/[a-z0-9-]+\/$/.test(p.prefix) &&
      r.revision === p.target &&
      [r.subject, r.issuer, r.service, r.region, r.revision].every((x) => typeof x === "string" && x.length > 0) &&
      /^sha256:[a-f0-9]{64}$/.test(r.ociDigest) &&
      /^[a-f0-9]{40}$/.test(r.sourceTree) &&
      [r.configHash, r.policyRoot].every((x) => /^[a-f0-9]{64}$/.test(x)) &&
      [t, r.validFromMs, r.expiresMs, p.grantExpiry].every(Number.isSafeInteger) &&
      r.validFromMs <= t &&
      t < r.expiresMs &&
      p.grantExpiry <= r.expiresMs,
  );
  return r;
}

export function verifyDeployment(c: Context, proof: Signed<Release>, keys: Keys, observed: Release) {
  const release = verifyDeploymentBinding(c, proof, keys, observed);
  requireR1(c.store.database === c.policy.database && c.enabled());
  return release;
}
