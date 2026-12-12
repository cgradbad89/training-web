import type { Transaction } from "@google-cloud/firestore";
import type { DetailIdentity, WorkoutDetailReader } from "@/types/workoutDetail";
import { displayGeometry, projectComplete } from "@/utils/normalizedWorkoutDetail";
import { publishedDetailIdentity, sameWorkoutDetail } from "@/utils/workoutAnalysisRevision";
import { workoutCalculationBasis, type WorkoutCalculationInputs, type WorkoutCalculationStore } from "@/utils/workoutCalculationCache";
import type { GarminClaim } from "./canonicalState";
import type { GarminExecution } from "./execution";
import { sameScope } from "./execution";
import { fitLimits } from "./fitLimits.mjs";
import { reviveGarminDates, type PrivateWorkoutProjection } from "./firestorePublication";
import { createGarminFirestoreAccess, garminDocumentId, garminFirestoreData, garminHashId, type GarminFirestoreConfig } from "./firestoreState";
import { readGarminStagedDetail, stagingContext, type GarminStagingContext, type GarminStagingReader } from "./staging";

type Config = GarminFirestoreConfig & { authorize(context: GarminStagingContext, workoutId: string): Promise<boolean> };

function createReadAccess(config: Config, context: GarminStagingContext, role: "reader" | "calculation") {
  const access = createGarminFirestoreAccess(config, role);
  async function current(tx: Transaction, id: string) {
    const row = reviveGarminDates<PrivateWorkoutProjection | undefined>(
      (await tx.get(access.doc(`workouts/${garminDocumentId(id)}`))).data());
    if (!row) return;
    const mapping = (await tx.get(access.doc(`activityMappings/${garminHashId(row.claimKey)}`))).data() as GarminClaim | undefined;
    if (!mapping || !sameScope(mapping.scope, context.scope) || mapping.workoutId !== id || mapping.canonicalKey !== row.claimKey) return;
    return row;
  }

  async function authorized(id: string) {
    access.scoped(context.scope);
    return await config.authorize(context, id) === true;
  }
  return { access, current, authorized };
}

/** Private revision reader for an admitted execution only. The owning gateway
 * will require its own read lifecycle and current verified owner on every part. */
export function createGarminRevisionDetailReader(
  config: Config, execution: GarminExecution, reader: GarminStagingReader,
): WorkoutDetailReader {
  return {
    async read(request, { maxRecords = fitLimits.records, signal } = {}) {
      const identity = { ...request };
      const result = <T extends { status: string }>(value: T) => ({ ...value, identity });
      if (signal?.aborted) return result({ status: "cancelled" as const });
      if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > fitLimits.records) {
        return result({ status: "invalid" as const, reason: "record budget" });
      }
      try {
        const admitted = await stagingContext(execution);
        const context = signal ? { ...admitted, signal: AbortSignal.any([signal, admitted.signal]) } : admitted;
        const { access, current, authorized } = createReadAccess(config, context, "reader");
        const load = () => access.mutate(context, tx => current(tx, identity.workoutId));
        const matches = (id: DetailIdentity, row: PrivateWorkoutProjection | undefined) => {
          const active = row?.head.content && publishedDetailIdentity(row.head.content.summary);
          return active && row.head.revision === id.publicationRevision && sameWorkoutDetail(active, id);
        };
        if (!(await authorized(identity.workoutId))) return result({ status: "unavailable" as const, reason: "absent" as const });
        const before = await load();
        if (!before) return result({ status: "unavailable" as const, reason: "absent" as const });
        if (!before.head.content) return result({ status: "unavailable" as const, reason: "withdrawn" as const });
        if (!matches(identity, before)) return result({ status: "stale" as const });
        const active = async () => !context.signal.aborted && await authorized(identity.workoutId) && !!matches(identity, await load());
        const staged = await readGarminStagedDetail({
          authorize: async (_context, generation) => await active() && await reader.authorize(context, generation),
          storage: {
            getManifest: (_context, key) => reader.storage.getManifest(context, key),
            getExactPart: async (_context, key, limit) => await active() ? reader.storage.getExactPart(context, key, limit) : undefined,
          },
        }, execution, identity.activeGeneration);
        if (context.signal.aborted) return result({ status: "cancelled" as const });
        if (!(await active())) return result({ status: "stale" as const });
        if (staged.status !== "verified") return result({ status: "failed" as const });
        if (staged.detail.records.length > maxRecords) {
          return result({ status: "partial" as const, displayGeometry: displayGeometry(staged.detail.records.slice(0, maxRecords)) });
        }
        return result({ status: "complete" as const, detail: staged.detail, projection: projectComplete(staged.detail, []) });
      } catch {
        return result({ status: signal?.aborted ? "cancelled" as const : "failed" as const });
      }
    },
  };
}

export function createGarminFirestoreCalculationStore<T>(config: GarminFirestoreConfig & {
  authorize: Config["authorize"];
  calculationKey: string;
  /** Read all owner override, policy, and membership inputs before writing. */
  inputs(tx: Pick<Transaction, "get" | "getAll">, head: PrivateWorkoutProjection): Promise<WorkoutCalculationInputs | undefined>;
}, context: GarminStagingContext): WorkoutCalculationStore<T> {
  const { access, current, authorized } = createReadAccess(config, context, "calculation");
  const key = garminDocumentId(config.calculationKey);
  return {
    async commitIfCurrent(workoutId, calculation) {
      if (!(await authorized(workoutId))) return false;
      return access.mutate(context, async tx => {
        const row = await current(tx, workoutId);
        if (!row?.head.content) return false;
        const { summary } = row.head.content;
        const input = await config.inputs(tx, row);
        const active = publishedDetailIdentity(summary);
        const derived = input && publishedDetailIdentity(input.workout);
        if (!input || !active || !derived || !sameWorkoutDetail(active, derived) ||
            workoutCalculationBasis(input) !== calculation.basis) return false;
        const ref = access.doc(`workouts/${garminDocumentId(workoutId)}/calculations/${key}`);
        tx.set(ref, garminFirestoreData(calculation));
        return true;
      });
    },
  };
}
