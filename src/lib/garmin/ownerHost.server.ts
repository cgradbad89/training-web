import {
  digest,
  exact,
  opaqueRef,
  requireR1,
  type Policy,
  type Release,
  type Signed,
} from "./routineContracts.server";
import { verifySeal } from "./routineIssuer.server";
import { keySetHash, policyRoot, type Keys } from "./routineDeployment.server";
import {
  ownerConfigHash,
  ownerDatabase,
  ownerProject,
  ownerBucket,
  verifyOwnerRelease,
  type OwnerPins,
  type Participation,
} from "./routineOwnerAuthority.server";
import {
  binary,
  canonical,
  deadline,
  exchange,
  now,
  publicKey,
  secret,
  type Google,
} from "./ownerCloud.server";
import type { ProviderPort } from "./routineProvider.server";
import { singleAttempt } from "../../../tools/garmin-private-worker/routineTransport.mts";
import type { Transport } from "../../../tools/garmin-private-worker/routineTransport.mts";

import { maxOutdoorRequest } from "./routineOutdoor.server";
export const roles = ["writer", "coverage", "budget", "outdoor", "witness", "recovery"] as const;
export type Role = (typeof roles)[number];
export type Method =
  | "participation"
  | "initial"
  | "reservation"
  | "exact"
  | "grants"
  | "outdoor"
  | "witness"
  | "isolation";
export const target: Record<Method, Role> = {
  participation: "writer",
  initial: "coverage",
  reservation: "coverage",
  exact: "coverage",
  grants: "budget",
  outdoor: "outdoor",
  witness: "witness",
  isolation: "recovery",
};
export type Trust = {
  root: string;
  observer: string;
  provider: string;
  web: string;
  endpoints: Record<Role, string>;
  callers: Record<
    "worker" | "budget" | "operator" | "web" | "coverage" | "outdoor" | "witness" | "recovery",
    { email: string; subject: string }
  >;
};
type Pins = Omit<OwnerPins, "root" | "writerKey"> & {
  writerKey: string;
  deploymentId: string;
  trustHash: string;
};
type Bundle = { policy: Policy; deployment: Signed<Release>; keys: Record<keyof Keys, string> };
export type Status = {
  releaseHash: string;
  observation: Release;
  active: true;
  admit: boolean;
  validFrom: number;
  expires: number;
  ruleDigest: string;
  iamDigest: string;
  drainedAt: number;
  bypassDenied: true;
  privilegedGuarded: true;
  catalogHash: string;
};
const hex = /^[a-f0-9]{64}$/;
const email = /^[a-z][a-z0-9-]{4,29}@malignant-metro\.iam\.gserviceaccount\.com$/;
export function hostTrust() {
  const raw = process.env.GARMIN_OWNER_TRUST;
  requireR1(
    raw && raw.length <= 8192 && /^[1-9][0-9]{5,19}$/.test(process.env.GARMIN_OWNER_PROJECT_NUMBER ?? ""),
  );
  const trust = canonical<Trust>(raw);
  exact(trust, "root observer provider web endpoints callers");
  const keys = [trust.root, trust.observer].map(publicKey);
  requireR1(
    keys.every((k, i) => keys.slice(0, i).every((p) => !k.equals(p))) &&
      /^\/\/iam\.googleapis\.com\/projects\/[0-9]{6,20}\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/.test(
        trust.provider,
      ) &&
      email.test(trust.web),
  );
  exact(trust.endpoints, roles.join(" "));
  const urls = Object.values(trust.endpoints);
  requireR1(
    new Set(urls).size === urls.length &&
      urls.every((url) => /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app$/.test(url)),
  );
  exact(trust.callers, "worker budget operator web coverage outdoor witness recovery");
  const ids = Object.values(trust.callers);
  requireR1(
    new Set([
      "r1-owner-writer@malignant-metro.iam.gserviceaccount.com",
      trust.web,
      ...ids.map((v) => v.email),
    ]).size ===
      ids.length + 2 && new Set(ids.map((v) => v.subject)).size === ids.length,
  );
  for (const id of ids) {
    exact(id, "email subject");
    requireR1(email.test(id.email) && /^\d{10,30}$/.test(id.subject));
  }
  return trust;
}

// Pins and the independent operational observation have separate custodians.
// Neither is constructed by copying fields out of the release envelope.
export async function loadHost(trust: Trust, google: Google, signal: AbortSignal) {
  const [approval, bundle] = await Promise.all([
    secret<Signed<Pins>>(google, "r1-owner-pins", signal),
    secret<Bundle>(google, "r1-owner-release", signal),
  ]);
  const root = publicKey(trust.root);
  const pin = verifySeal(approval, "r1-owner-pins/v1", root);
  exact(pin, "ownerUid generation webSha claimVersion writerKey releaseHash deploymentId trustHash");
  requireR1(pin.trustHash === digest(trust) && /^dpl_[A-Za-z0-9]+$/.test(pin.deploymentId));
  const pins = Object.freeze({ ...pin, root, writerKey: publicKey(pin.writerKey) });
  exact(bundle, "policy deployment keys");
  const { deployment, policy } = bundle;
  const keys = Object.fromEntries(
    Object.entries(bundle.keys).map(([name, key]) => [name, publicKey(key)]),
  ) as Keys;
  const r = verifySeal(deployment, "deployment", root);
  requireR1(
    root.equals(keys.root) &&
      pins.releaseHash === digest(r) &&
      r.mode === "production" &&
      policy.deploymentHash === pins.releaseHash &&
      policy.ownerUid === pins.ownerUid &&
      r.project === ownerProject &&
      policy.database === ownerDatabase &&
      policy.bucket === ownerBucket &&
      r.configHash === ownerConfigHash(pins) &&
      r.keySetHash === keySetHash(keys) &&
      r.policyRoot === policyRoot(policy) &&
      r.invokerPrincipal === trust.callers.web.email &&
      r.subject === trust.callers.web.subject &&
      r.runtimePrincipal === trust.callers.worker.email &&
      !Object.values(trust.endpoints).includes(r.audience) &&
      /^[a-z0-9-]+$/.test(r.service) &&
      /^[a-z0-9-]+$/.test(r.region) &&
      [trust.observer]
        .map(publicKey)
        .every((k) => !k.equals(pins.writerKey) && Object.values(keys).every((v) => !v.equals(k))),
  );
  const observer = publicKey(trust.observer);
  let status: Status,
    lost = false;
  const current = () =>
    !lost && status.active === true && status.validFrom <= now() && now() < status.expires;
  async function refresh(parent: AbortSignal) {
    try {
      const raw = await secret<Signed<Status>>(google, "r1-owner-status", parent);
      const next = verifySeal(raw, "r1-owner-status/v1", observer);
      exact(
        next,
        "releaseHash observation active admit validFrom expires ruleDigest iamDigest drainedAt bypassDenied privilegedGuarded catalogHash",
      );
      requireR1(
        next.releaseHash === pins.releaseHash &&
          next.active === true &&
          typeof next.admit === "boolean" &&
          next.bypassDenied === true &&
          next.privilegedGuarded === true &&
          digest(next.observation) === pins.releaseHash &&
          [next.ruleDigest, next.iamDigest, next.catalogHash].every((x) => hex.test(x)) &&
          next.ruleDigest !== next.iamDigest &&
          [next.drainedAt, next.validFrom, next.expires].every(Number.isSafeInteger) &&
          next.drainedAt > 0 &&
          next.drainedAt <= next.validFrom &&
          next.validFrom <= now() &&
          now() < next.expires &&
          next.expires <= Math.min(policy.endsAt, policy.grantExpiry) &&
          (!status || digest(status) === digest(next)),
      );
      parent.throwIfAborted();
      status = next;
    } catch (e) {
      lost = true;
      throw e;
    }
  }
  await refresh(signal);
  const admitted = () => current() && status.admit;
  const rpc = async <T>(method: Method, input: object, parent: AbortSignal): Promise<T> => {
    const dest = trust.endpoints[target[method]],
      nonce = opaqueRef(),
      at = now();
    const signal = deadline(parent, 5000);
    requireR1(current() && dest);
    const token = await google.id(dest, signal);
    requireR1(/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) && token.length <= 8192);
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    requireR1(
      claims.aud === dest &&
        claims.iss === "https://accounts.google.com" &&
        claims.email_verified === true &&
        Object.values(trust.callers).some((c) => c.email === claims.email && c.subject === claims.sub) &&
        Number.isSafeInteger(claims.exp) &&
        claims.exp * 1000 > now() + 5000,
    );
    const authorization = "Bearer " + token;
    const body = JSON.stringify({ method, nonce, releaseHash: pins.releaseHash, at, input });
    requireR1(Buffer.byteLength(body) <= (method==="outdoor" ? maxOutdoorRequest : 24576) && current());
    const result = canonical<{ nonce: string; releaseHash: string; value: T }>(
      await exchange(
        dest + "/r1/issue",
        {
          method: "POST",
          headers: {
            authorization,
            "x-serverless-authorization": authorization,
            "content-type": "application/json",
          },
          body,
        },
        signal,
      ),
    );
    exact(result, "nonce releaseHash value");
    requireR1(
      result.nonce === nonce &&
        result.releaseHash === pins.releaseHash &&
        current() &&
        at <= now() &&
        now() < at + 5000,
    );
    return result.value;
  };
  const base = { pins, keys, policy, deployment, identify: () => status.observation, now, current };
  function bind(firestore: Transport, writers: () => Signed<Participation>) {
    const ports = { ...base, firestore, writers };
    return { ports, authority: verifyOwnerRelease(pins, ports) };
  }
  async function participate(firestore: Transport, signal: AbortSignal) {
    let proof: Signed<Participation>;
    async function renew(parent: AbortSignal) {
      try {
        const signed = await rpc<Signed<Participation>>("participation", {}, parent);
        bind(firestore, () => signed);
        if (!proof || signed.payload.issuedMs >= proof.payload.issuedMs) proof = signed;
      } catch (e) {
        lost = true;
        throw e;
      }
    }
    await renew(signal);
    return { ...bind(firestore, () => proof), renew };
  }
  return {
    ...base,
    trust,
    google,
    refresh,
    admitted,
    rpc,
    bind,
    participate,
    status: () => status,
    deploymentId: pin.deploymentId,
  };
}
export type Host = Awaited<ReturnType<typeof loadHost>>;
export function dataPorts(google: Google) {
  return {
    firestore: singleAttempt("firestore.googleapis.com", (s) => google.access("datastore", s)),
    read: singleAttempt("storage.googleapis.com", (s) => google.access("read", s)),
  };
}
export function createPort(google: Google) {
  return singleAttempt("storage.googleapis.com", (s) => google.access("create", s));
}
export async function providerSecret(
  host: Host,
  role: "discovery" | "import",
  signal: AbortSignal,
): Promise<ProviderPort["credential"]> {
  const value = await secret<
    Omit<ReturnType<ProviderPort["credential"]>, "continuityKey"> & { continuityKey: string }
  >(host.google, "r1-owner-" + role, signal);
  exact(value, "role accountLineage version apiKey continuityKey");
  const continuityKey = binary(value.continuityKey);
  requireR1(
    value.role === role &&
      value.accountLineage === host.policy.accountLineage &&
      value.version === host.policy.bindingRevision &&
      continuityKey.length >= 32 &&
      continuityKey.length <= 128 &&
      /^[!-~]{1,4096}$/.test(value.apiKey),
  );
  return () => {
    requireR1(host.admitted());
    return { ...value, continuityKey };
  };
}
