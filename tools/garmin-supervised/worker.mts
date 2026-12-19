import {
  digest,
  supervisedTarget,
  requireR1,
} from "../../src/lib/garmin/routineContracts.server.ts";
import { verifyDeployment } from "../../src/lib/garmin/routineDeployment.server.ts";
import { routineStore } from "../../src/lib/garmin/routineStore.server.ts";
import type { completedRun } from "./binding.mts";
import { routineEntry } from "../garmin-private-worker/routineEntry.mts";
import { routineFirestore } from "../garmin-private-worker/routineFirestore.mts";
import { singleAttempt } from "../garmin-private-worker/routineTransport.mts";
import type { issueCommand } from "../garmin-private-worker/routineCommand.mts";
type Target = ReturnType<typeof completedRun>;
type Worker = NonNullable<Parameters<typeof routineEntry>[0]>;
type Token = Parameters<typeof singleAttempt>[1];
type Coverage = Parameters<typeof issueCommand>[4];

export function assembleWorker(
  input: Omit<
    Worker,
    "firestore" | "cover" | "decoder" | "createObject" | "readObject"
  > & {
    target: Target;
    intent: string;
    firestoreAccess: Token;
    objectReadAccess: Token;
    objectCreateAccess: Token;
    coverage: Coverage;
  },
  shutdown: AbortSignal,
) {
  const { target, intent, context, coverage, ...ports } = input;
  target.pinned(context.policy);
  const firestore = singleAttempt(
    "firestore.googleapis.com",
    input.firestoreAccess,
  );
  const c = {
    ...context,
    store: routineStore(
      context.policy,
      routineFirestore(
        context.policy.ownerUid,
        supervisedTarget.project,
        context.policy.database,
        firestore,
      ),
    ),
  };
  const identify = () => {
    const observed = input.identify();
    const release = verifyDeployment(c, input.deployment, input.keys, observed);
    requireR1(
      release.mode === "production" &&
        release.service === "r1-supervised" &&
        release.region === "us-east1" &&
        release.configHash === digest([target.windowPin, intent]),
    );
    return observed;
  };
  identify();
  return routineEntry(
    {
      ...ports,
      decoder: undefined,
      context,
      identify,
      firestore,
      readObject: singleAttempt(
        "storage.googleapis.com",
        input.objectReadAccess,
      ),
      createObject: singleAttempt(
        "storage.googleapis.com",
        input.objectCreateAccess,
      ),
      cover: target.exactCoverage(input.coverage),
    },
    shutdown,
  );
}
