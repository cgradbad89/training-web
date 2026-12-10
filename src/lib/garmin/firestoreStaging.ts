import { createGarminFirestoreAccess, ensureGarminState, garminFirestoreData, garminHashId,
  type GarminFirestoreConfig } from "./firestoreState";
import { sameScope } from "./execution";
import type { GarminStagingContext, GarminStagingManifest, GarminStagingReaderStorage,
  GarminStagingWriterStorage } from "./staging";
import { verifyDirectory } from "./stagingCodec";

type Parts = Pick<GarminStagingWriterStorage, "getExactPart" | "createPart" | "findPartGeneration">;

type StageConfig = GarminFirestoreConfig & {
  authorize(context: GarminStagingContext, generation: string): Promise<boolean>;
};

/** Each storage instance gets an independently configured, scoped read or staging role. */
export function createGarminFirestoreStagingReader(config: StageConfig, parts: Pick<Parts, "getExactPart">): GarminStagingReaderStorage {
  const access = createGarminFirestoreAccess(config, "reader");
  return {
    async getManifest(context, { generation }) {
      access.scoped(context.scope);
      if (await config.authorize(context, generation) !== true) return undefined;
      return access.mutate(context, async tx => {
        const manifest = (await tx.get(access.doc(`stagedGenerations/${garminHashId(generation)}`))).data();
        if (!manifest) return undefined;
        verifyDirectory(manifest as GarminStagingManifest, context.scope, generation);
        return manifest as GarminStagingManifest;
      });
    },
    getExactPart: parts.getExactPart,
  };
}

export function createGarminFirestoreStaging(config: StageConfig, reader: GarminStagingReaderStorage, parts: Parts): GarminStagingWriterStorage {
  const access = createGarminFirestoreAccess(config, "staging");
  const reference = (jobKey: string, generation: string) => access.doc(`jobs/${garminHashId(jobKey)}/stageRefs/${garminHashId(generation)}`);

  return {
    ...reader,
    async protectCandidate(context, jobKey, { generation }) {
      access.scoped(context.scope);
      if (await config.authorize(context, generation) !== true) return false;
      return access.mutate(context, async (tx, { lease }) => {
        if (lease.discoveryJobKey !== jobKey) return false;
        const ref = reference(jobKey, generation);
        const [job, existing] = await tx.getAll(access.job(jobKey), ref);
        if (!job.data()?.basis || !sameScope(job.data()?.basis, context.scope)) return false;
        if (existing.exists) {
          const value = existing.data();
          ensureGarminState(value?.generation === generation && sameScope(value.scope, context.scope));
        } else {
          tx.create(ref, { generation, scope: context.scope });
        }
        return true;
      });
    },
    createPart: parts.createPart,
    findPartGeneration: parts.findPartGeneration,
    async createComplete(context, jobKey, manifest) {
      access.scoped(context.scope);
      verifyDirectory(manifest, context.scope, manifest.generation);
      if (await config.authorize(context, manifest.generation) !== true) return "denied";
      return access.mutate(context, async (tx, { lease }) => {
        if (lease.discoveryJobKey !== jobKey) return "denied";
        const ref = access.doc(`stagedGenerations/${garminHashId(manifest.generation)}`);
        const [protectedStage, existing] = await tx.getAll(reference(jobKey, manifest.generation), ref);
        const value = protectedStage.data();
        if (value?.generation !== manifest.generation || !sameScope(value.scope, context.scope)) return "denied";
        if (existing.exists) return "conflict";
        tx.create(ref, garminFirestoreData(manifest));
        return "created";
      });
    },
  };
}
