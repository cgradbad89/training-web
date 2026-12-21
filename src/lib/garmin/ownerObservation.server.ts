import { json } from "./ownerCloud.server";
import type { Host } from "./ownerHost.server";
import { digest, requireR1 } from "./routineContracts.server";
import { ownerProject } from "./routineOwnerAuthority.server";

// Compare the live release and policy identifiers with the independent
// custodian's effective-access review. This process has no deployment rights.
export async function observeExclusion(host: Host, signal: AbortSignal, checkTraffic: boolean) {
  const token = await host.google.access("cloud", signal);
  const headers = { authorization: "Bearer " + token };
  const project = "projects/" + ownerProject;
  const r = host.identify();
  const service = project + "/locations/" + r.region + "/services/" + r.service;
  const revision = service + "/revisions/" + r.revision;
  const run = "https://run.googleapis.com/v2/";
  const [rules, policy, artifact, routing] = await Promise.all([
    json(
      "https://firebaserules.googleapis.com/v1/" + project + "/releases/cloud.firestore",
      { headers },
      signal,
    ),
    json(
      "https://cloudresourcemanager.googleapis.com/v3/" + project + ":getIamPolicy",
      {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ options: { requestedPolicyVersion: 3 } }),
      },
      signal,
    ),
    json(run + revision, { headers }, signal),
    checkTraffic ? json(run + service, { headers }, signal) : undefined,
  ]);
  const status = host.status();
  requireR1(
    rules.name === project + "/releases/cloud.firestore" &&
      /^projects\/malignant-metro\/rulesets\/[\w-]+$/.test(rules.rulesetName) &&
      digest([rules.name, rules.rulesetName]) === status.ruleDigest &&
      typeof policy.etag === "string" &&
      policy.etag &&
      digest([project, policy.etag]) === status.iamDigest &&
      artifact.name === revision &&
      artifact.serviceAccount === r.runtimePrincipal &&
      artifact.containers?.length === 1 &&
      typeof artifact.containers[0].image === "string" &&
      artifact.containers[0].image.endsWith("@" + r.ociDigest) &&
      !artifact.deleteTime,
  );
  // A booting revision can authenticate before the first traffic allocation.
  // Web admission and all granting roles require the exclusive active target.
  if (checkTraffic) {
    const traffic = routing.trafficStatuses;
    requireR1(
      routing.name === service &&
        routing.uri === r.audience &&
        !routing.reconciling &&
        routing.terminalCondition?.state === "CONDITION_SUCCEEDED" &&
        routing.latestReadyRevision === revision &&
        routing.latestCreatedRevision === revision &&
        traffic?.length === 1 &&
        traffic[0].percent === 100 &&
        (traffic[0].revision === r.revision || traffic[0].revision === revision),
    );
  }
  signal.throwIfAborted();
}
