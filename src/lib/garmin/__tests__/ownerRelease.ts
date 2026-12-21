import { generateKeyPairSync } from "node:crypto";
import { digest, type Policy, type Release } from "../routineContracts.server";
import { keySetHash, policyRoot, type Keys } from "../routineDeployment.server";
import { seal } from "../routineIssuer.server";
import { firstRoutineManualLimits } from "../routineManualAdmission.server";
import { ownerBucket, ownerConfigHash, ownerDatabase, ownerProject, type OwnerRelease, type Participation } from "../routineOwnerAuthority.server";

export function syntheticRelease(ownerUid: string, now: () => number, firestore: OwnerRelease["firestore"],
  accountDigest = digest("account"), releaseExpiresMs?: number) {
  const pairs = Object.fromEntries(["root","dispatch","coverage","budget","outdoor","witness","selection","recovery"]
    .map(k => [k,generateKeyPairSync("ed25519")]));
  const keys = Object.fromEntries(Object.entries(pairs).map(([k,v])=>[k,v.publicKey])) as Keys;
  const writer = generateKeyPairSync("ed25519");
  const state = { active:true, guarded:true, admit:true, verified:true, lag:0 };
  const base = { ownerUid, generation:1, webSha:"a".repeat(40), root:keys.root, writerKey:writer.publicKey, claimVersion:"v1" };
  const opensAt = now()-7200000, endsAt = opensAt+6*86400000;
  const policy: Policy = {
    ownerUid, limits:firstRoutineManualLimits, accountDigest, accountLineage:"account", bindingRevision:"1",
    opensAt, endsAt, grantExpiry:endsAt, cutoverMs:opensAt, namespace:"owner", epoch:"synthetic20",
    prefix:"r1/owner/", database:ownerDatabase, bucket:ownerBucket, target:"owner-synthetic", deploymentHash:"",
  };
  const release: Release = {
    v:"r1-deployment-1", mode:"production", project:ownerProject, service:"owner", region:"us-east1",
    revision:policy.target, runtimePrincipal:"runtime@malignant-metro.iam.gserviceaccount.com",
    invokerPrincipal:"invoke@malignant-metro.iam.gserviceaccount.com", audience:"https://synthetic.invalid.run.app",
    issuer:"https://accounts.google.com", subject:"123456789012", ociDigest:"sha256:"+digest("synthetic"),
    sourceTree:"b".repeat(40), configHash:ownerConfigHash({...base,releaseHash:""}), policyRoot:policyRoot(policy),
    keySetHash:keySetHash(keys), storeBindingHash:digest([ownerProject,policy.database,policy.bucket,policy.prefix]),
    validFromMs:opensAt, expiresMs:releaseExpiresMs ?? endsAt,
  };
  policy.deploymentHash = digest(release);
  const pins = Object.freeze({...base,releaseHash:policy.deploymentHash});
  const ports: OwnerRelease = {
    policy, keys, now, firestore, current:()=>state.active, identify:()=>release,
    deployment:seal("deployment",release,pairs.root.privateKey),
    writers() {
      const issuedMs = now()-state.lag;
      return seal<Participation>("r1-owner-writers/v1",{ownerUid,generation:1,releaseHash:pins.releaseHash,
        issuedMs,exclusiveThrough:issuedMs+30000,clientsFenced:true,legacyDrained:true,
        privilegedGuarded:state.guarded as true},writer.privateKey);
    },
  };
  return { writer,state,pins,ports,pairs,release,policy,keys };
}
