/** The current-key mapping and the reserved alias count as one activity claim. */
export function hasSingleGarminReplayClaim(evidence: {
  activityMappingKeys: readonly string[];
  claims: number;
  journalEntries: number;
  stagedGenerations: number;
}): boolean {
  const { activityMappingKeys, claims, journalEntries, stagedGenerations } = evidence;
  return activityMappingKeys.length === 2 && activityMappingKeys.filter(key => key.startsWith("alias-")).length === 1 &&
    claims === 1 && journalEntries === 1 && stagedGenerations === 1;
}
