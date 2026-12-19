import { createHmac } from "node:crypto";
import { opaque, sameScope } from "./execution";
import type { GarminScope } from "./execution";
import type { GarminClaim, GarminClaimKeys, GarminCanonicalTransaction } from "./canonicalState";
import type { GarminActivityId } from "./providerResponses";
import type { GarminStagingContext } from "./staging";

export function garminClaimAlias(scope: GarminScope, id: GarminActivityId, version: string, key: Uint8Array): string {
  const hash = createHmac("sha256", key);
  for (const item of ["garmin-activity-claim", version, scope.uid, scope.accountKey, scope.namespace, scope.category, id]) {
    hash.update(String(Buffer.byteLength(item)));
    hash.update(":");
    hash.update(item);
  }
  return hash.digest("hex");
}

export function resolveGarminClaim(
  tx: Pick<GarminCanonicalTransaction,"claimKeyVersions"|"resolveAlias"|"getClaim"|"workoutClaim">, context: Pick<GarminStagingContext,"scope"|"binding">, id: GarminActivityId, keys: GarminClaimKeys,
) {
  const versions = [...tx.claimKeyVersions()];
  const current = context.binding.claimKeyVersion;
  if (!versions.includes(current) || versions.length > 16 || new Set(versions).size !== versions.length) return null;
  const aliases: string[] = [];
  let currentAlias = "";
  for (const version of versions) {
    const key = keys.get(version);
    if (!opaque(version) || !key || key.byteLength < 32) return null;
    const alias = garminClaimAlias(context.scope, id, version, key);
    if (version === current) currentAlias = alias;
    aliases.push(alias);
  }
  const roots = new Set(aliases.flatMap(alias => {
    const root = tx.resolveAlias(alias);
    return root === undefined ? [] : [root];
  }));
  if (roots.size > 1) return null;
  const root = [...roots][0];
  const existing = root === undefined ? undefined : tx.getClaim(root);
  if (root !== undefined && (!existing || root !== existing.canonicalKey ||
      !sameScope(context.scope, existing.scope) || existing.activityId !== id ||
      tx.workoutClaim(existing.workoutId) !== root)) return null;
  if (root === undefined && tx.getClaim(currentAlias)) return null;
  return { existing, currentAlias, aliases };
}

export function allocateGarminClaim(
  tx: Pick<GarminCanonicalTransaction,"workoutClaim"|"suppressedBy"|"getHistoricalWorkout">, scope: GarminScope, activityId: GarminActivityId,
  canonicalKey: string, now: number, directId: string, nativeId?: string,
): GarminClaim | null {
  const workoutId = nativeId ?? directId;
  if (tx.workoutClaim(workoutId) || tx.suppressedBy(workoutId) ||
      (!nativeId && tx.getHistoricalWorkout(workoutId))) return null;
  return { scope, activityId, canonicalKey, workoutId, importedAt: now, kind: nativeId ? "linked-native" : "direct" };
}
