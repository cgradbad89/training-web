import { GarminExecution, opaque } from "./execution";
import { stagingContext, stagingFailure } from "./staging";
import type { GarminStagingContext } from "./staging";
import { exactGeneration, GARMIN_STAGING_LIMITS, isDigest, requireStaging } from "./stagingCodec";

type ReferenceState = "present" | "absent" | "unknown";
export type GarminStagingObject = Readonly<{
  generation: string;
  ordinal: number;
  objectGeneration: string;
  createdAt: number;
}>;
export type GarminStagingInventoryRow = GarminStagingObject & Readonly<{
  references: Readonly<Record<"manifest" | "job" | "active" | "rollback", ReferenceState>>;
}>;
export type GarminStagingRetention = Readonly<{ policyVersion: string; minimumAgeMs: number }>;

export type GarminStagingCleanup = Readonly<{
  /** Returns the approved retention policy only for an independently authorized cleanup execution. */
  authorize(context: GarminStagingContext): Promise<GarminStagingRetention | undefined>;
  /** Bounded owner/account inventory joined against authoritative references. Unknown means retain. */
  inventory(
    context: GarminStagingContext, limit: number, cursor?: string,
  ): Promise<{ rows: readonly GarminStagingInventoryRow[]; nextCursor?: string }>;
}>;

export function eligibleStagingOrphan(row: GarminStagingInventoryRow, policy: GarminStagingRetention, now: number) {
  const { manifest, job, active, rollback } = row.references;
  return isDigest(row.generation) && Number.isSafeInteger(row.ordinal) && row.ordinal >= 0 &&
    row.ordinal < GARMIN_STAGING_LIMITS.parts && exactGeneration(row.objectGeneration) &&
    Number.isSafeInteger(row.createdAt) && row.createdAt >= 0 && Number.isSafeInteger(now) &&
    row.createdAt <= now - policy.minimumAgeMs &&
    manifest === "absent" && job === "absent" && active === "absent" && rollback === "absent";
}

export async function stagingRetention(
  cleanup: GarminStagingCleanup, execution: GarminExecution, context: GarminStagingContext,
) {
  const policy = await execution.wait(() => cleanup.authorize(context));
  requireStaging(policy && opaque(policy.policyVersion) && Number.isSafeInteger(policy.minimumAgeMs) &&
    policy.minimumAgeMs > 0, "denied");
  return policy;
}

/** Read-only reconciliation. Actual deletion requires a fresh atomic reference check and an exact-generation precondition. */
export async function planGarminStagingCleanup(
  cleanup: GarminStagingCleanup, execution: GarminExecution, cursor?: string,
) {
  try {
    execution.guard();
    requireStaging(cursor === undefined || isDigest(cursor), "input");
    const context = await stagingContext(execution);
    const policy = await stagingRetention(cleanup, execution, context);
    const { rows, nextCursor } = await execution.wait(() => cleanup.inventory(context, GARMIN_STAGING_LIMITS.cleanupObjects, cursor));
    requireStaging(Array.isArray(rows) && rows.length <= GARMIN_STAGING_LIMITS.cleanupObjects &&
      (nextCursor === undefined || (isDigest(nextCursor) && cursor !== nextCursor)), "limit");
    const candidates: GarminStagingObject[] = [];
    for (const row of rows as readonly GarminStagingInventoryRow[]) {
      if (!eligibleStagingOrphan(row, policy, execution.clock.now())) continue;
      const { generation, ordinal, objectGeneration, createdAt } = row;
      candidates.push({ generation, ordinal, objectGeneration, createdAt });
    }
    await execution.check();
    const finalPolicy = await stagingRetention(cleanup, execution, context);
    requireStaging(finalPolicy.policyVersion === policy.policyVersion &&
      finalPolicy.minimumAgeMs === policy.minimumAgeMs, "denied");
    await execution.check();
    return { status: "planned" as const, policyVersion: policy.policyVersion, candidates, nextCursor };
  } catch (error) {
    return stagingFailure(execution, error);
  }
}
