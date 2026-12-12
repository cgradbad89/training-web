import { Firestore } from "@google-cloud/firestore";
import { GarminFailure } from "../../src/lib/garmin/execution";
import { createGarminPilotOwnerVerifier } from "../../src/lib/garmin/hostedAuth";
import { createGarminManualWorkoutRoute } from "../../src/lib/garmin/manualWorkoutRoute";
import { createCompatibilitySource } from "./compatibility.mts";
import { authorizeCompatibilityHost, compatibilityFirestore, compatibilityStorageRequest,
  type CompatibilityHost } from "./compatibilityHost.mts";
import { composeGarminHostedWorker } from "./composition.mts";
import { listen } from "./listener.mts";

type Cloud = Parameters<typeof composeGarminHostedWorker>[0]["cloud"];
type ApprovedDeployment = Readonly<{ host: CompatibilityHost; reader: Cloud["reader"]; writer: NonNullable<Cloud["writer"]> }>;

// Bind fixture identities only in a separately reviewed image with verified independent IAM.
const approvedDeployment: ApprovedDeployment | undefined = undefined;

function start(deployment: ApprovedDeployment | undefined) {
  if (!deployment) throw new GarminFailure("policy");
  const host = authorizeCompatibilityHost(deployment.host, process.env);
  if (deployment.reader.principal !== host.readerPrincipal || deployment.writer.principal !== host.writerPrincipal) {
    throw new GarminFailure("policy");
  }
  const fixture = createCompatibilitySource(host.uid, host.shape);
  const shutdown = new AbortController();
  const firestore = new Firestore({ projectId: host.projectId, databaseId: host.databaseId, maxIdleChannels: 0 });
  const objectRequest = compatibilityStorageRequest(fixture.scope, host.bucket, (url, init) => fetch(url, {
    ...init, signal: AbortSignal.any([init?.signal ?? shutdown.signal, shutdown.signal, AbortSignal.timeout(4_000)]),
  }));
  const operations = composeGarminHostedWorker({
    ...fixture, firestore: compatibilityFirestore(fixture.scope, firestore), policyVersion: "gar-compat-synthetic-v1", maxInvocations: 3,
    cloud: { bucket: host.bucket, reader: deployment.reader, writer: deployment.writer, request: objectRequest },
    history: { history: () => ({ revision: "empty-compat", candidateIds: [], complete: true, hasOwnerConflicts: false }),
      nativeWorkout: () => undefined },
  });
  const verifyOwner = createGarminPilotOwnerVerifier(host.projectId, host.uid, true);
  listen(host.origin, createGarminManualWorkoutRoute({
    verifyOwner, origin: host.origin, operations: () => operations, hostedWorker: true,
  }), shutdown, () => { void firestore.terminate().catch(() => undefined); });
}

try {
  start(approvedDeployment);
} catch {
  console.error("Garmin synthetic compatibility worker configuration invalid");
  process.exitCode = 1;
}
