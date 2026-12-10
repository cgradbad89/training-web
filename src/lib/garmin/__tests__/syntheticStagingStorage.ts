import type { GarminExecution, GarminScope } from "../execution";
import type {
  GarminStagingContext, GarminStagingManifest, GarminStagingWriterStorage,
} from "../staging";
import { stagingContext } from "../staging";
import type { GarminStagingCleanup, GarminStagingObject } from "../stagingCleanup";
import { eligibleStagingOrphan, stagingRetention } from "../stagingCleanup";
import { GARMIN_STAGING_LIMITS, partObjectKey, scopeKey, sha256 } from "../stagingCodec";

type Stored = GarminStagingObject & { objectKey: string; bytes: Uint8Array };
type ScopeState = {
  objects: Map<string, Stored>;
  manifests: Map<string, GarminStagingManifest>;
  jobs: Map<string, Set<string>>;
  active: Set<string>;
  rollback: Set<string>;
  cursors: Map<string, string>;
  referencesKnown: boolean;
};

/** Isolated fixture implementation. All check-and-mutate bodies run synchronously in memory. */
export function syntheticStagingStorage(current: (context: GarminStagingContext) => boolean, now: () => number) {
  const scopes = new Map<string, ScopeState>();
  let nextGeneration = BigInt("9007199254740992");

  function state(scope: GarminScope) {
    const key = scopeKey(scope);
    let scoped = scopes.get(key);
    if (!scoped) {
      scoped = {
        objects: new Map(), manifests: new Map(), jobs: new Map(), active: new Set(), rollback: new Set(),
        cursors: new Map(), referencesKnown: true,
      };
      scopes.set(key, scoped);
    }
    return scoped;
  }

  function admitted(context: GarminStagingContext) {
    return !context.signal.aborted && now() < context.deadline && current(context);
  }

  function checked(context: GarminStagingContext) {
    if (!admitted(context)) throw new Error("fixture execution denied");
    return state(context.scope);
  }

  function references(scoped: ScopeState, generation: string) {
    const evidence = (has: boolean) => !scoped.referencesKnown ? "unknown" as const : has ? "present" as const : "absent" as const;
    return {
      manifest: evidence(scoped.manifests.has(generation)), job: evidence(Boolean(scoped.jobs.get(generation)?.size)),
      active: evidence(scoped.active.has(generation)), rollback: evidence(scoped.rollback.has(generation)),
    };
  }

  const storage: GarminStagingWriterStorage = {
    async protectCandidate(context, jobKey, { generation }) {
      if (!admitted(context)) return false;
      const { jobs } = state(context.scope);
      const protections = jobs.get(generation) ?? new Set<string>();
      protections.add(jobKey);
      jobs.set(generation, protections);
      return true;
    },
    async getManifest(context, { generation }) {
      return structuredClone(checked(context).manifests.get(generation));
    },
    async createPart(context, { generation, objectKey }, bytes, ifGenerationMatch) {
      const scoped = checked(context);
      const ordinal = Number(objectKey.slice(-7, -3));
      if (ifGenerationMatch !== "0" || !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= GARMIN_STAGING_LIMITS.parts ||
          objectKey !== partObjectKey(context.scope, generation, ordinal) || !scoped.jobs.get(generation)?.size) {
        throw new Error("fixture upload denied");
      }
      if (scoped.objects.has(objectKey)) return { status: "conflict" };
      const objectGeneration = String(++nextGeneration);
      scoped.objects.set(objectKey, { generation, ordinal, objectGeneration, createdAt: now(), objectKey, bytes: Uint8Array.from(bytes) });
      return { status: "created", generation: objectGeneration };
    },
    async findPartGeneration(context, objectKey) {
      return checked(context).objects.get(objectKey)?.objectGeneration;
    },
    async getExactPart(context, { objectKey, generation }, maxBytes) {
      const object = checked(context).objects.get(objectKey);
      if (!object || object.objectGeneration !== generation || object.bytes.byteLength > maxBytes) return;
      return { generation: object.objectGeneration, bytes: Uint8Array.from(object.bytes) };
    },
    async createComplete(context, jobKey, manifest) {
      if (!admitted(context)) return "denied";
      const scoped = state(context.scope);
      if (!scoped.jobs.get(manifest.generation)?.has(jobKey)) return "denied";
      if (scoped.manifests.has(manifest.generation)) return "conflict";
      scoped.manifests.set(manifest.generation, structuredClone(manifest));
      return "created";
    },
  };

  const inventory: GarminStagingCleanup["inventory"] = async (context, limit, cursor) => {
    const scoped = checked(context);
    const after = cursor === undefined ? "" : scoped.cursors.get(cursor);
    if (after === undefined) throw new Error("fixture cursor denied");
    const page = [...scoped.objects.keys()].filter(key => key > after).sort().slice(0, limit + 1);
    const rows = page.slice(0, limit).map(key => {
      const { generation, ordinal, objectGeneration, createdAt } = scoped.objects.get(key)!;
      return { generation, ordinal, objectGeneration, createdAt, references: references(scoped, generation) };
    });
    let nextCursor;
    if (page.length > limit) {
      nextCursor = sha256(JSON.stringify([scopeKey(context.scope), page[limit - 1]]));
      scoped.cursors.set(nextCursor, page[limit - 1]);
    }
    return { rows, nextCursor };
  };

  return {
    storage,
    inventory,
    inspect: state,
    /** Synthetic-only destructive rehearsal. Recheck all references atomically with deletion. */
    async deleteOrphan(
      cleanup: GarminStagingCleanup, execution: GarminExecution, policyVersion: string, candidate: GarminStagingObject,
    ) {
      const context = await stagingContext(execution);
      const policy = await stagingRetention(cleanup, execution, context);
      const scoped = checked(context);
      const key = partObjectKey(context.scope, candidate.generation, candidate.ordinal);
      const object = scoped.objects.get(key);
      if (!object || object.objectGeneration !== candidate.objectGeneration ||
          policyVersion !== policy.policyVersion ||
          !eligibleStagingOrphan({ ...object, references: references(scoped, object.generation) }, policy, now())) return false;
      return scoped.objects.delete(key);
    },
  };
}
