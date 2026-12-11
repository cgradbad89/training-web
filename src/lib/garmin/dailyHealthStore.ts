import type { Firestore, Transaction } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";
import {
  appleDailyDefinitions, garminDailyMetrics, type DailyHealthMetric, type ResolvedDailyHealthCell, type ResolvedHealthDay,
} from "@/types/dailyHealth";
import { isGarminDailyEndpoint, type GarminDailyResponse } from "./dailyHealthEndpoints";
import { GarminFailure, opaque } from "./execution";
import { garminDigest, garminDocumentId, garminFirestoreData } from "./firestoreState";
import { day } from "./providerResponses";
import {
  garminEndpointSupportsMetric, isDailyHealthMetric,
  normalizeGarminHealthDay, type GarminDailyMeasurement,
} from "./dailyHealthNormalization";

import { garminHealthWindow, isMainSleepMetric, sanitizeCell, sanitizeDay, sameCoverage, validHealthInstant, weightedIntensity } from "../dailyHealthQualification";

type Owner = Readonly<{ uid: string; email?: string; emailVerified: boolean }>;
type Ownership = Readonly<{ provider: "garmin" | "apple"; supported: boolean }>;
type Scope = Readonly<{ accountKey: string; namespace: string }>;
type BoundDailyHealthEvidence = Readonly<Scope & {
  uid: string;
  sourceDate: string;
  observedAt: number;
  civilDay: GarminDailyMeasurement["civilDay"];
  sourceUpdatedAt?: number;
  responses: readonly GarminDailyResponse[];
}>;
export type DailyHealthOwnershipPolicy = Readonly<{
  version: string;
  effectiveFrom: string;
  zone: string;
  approvedAt: number;
  metricOwners: Readonly<Partial<Record<DailyHealthMetric, Ownership>>>;
  goalVersion?: string;
  supersedes?: string;
}>;

type VerifiedMeasurement = Extract<GarminDailyMeasurement, { value: number }>;
type ObservationRevision = Readonly<{
  revision: number;
  priorRevision?: number;
  restoresRevision?: number;
  metric: DailyHealthMetric;
  sourceDate: string;
  sourceProvider: "garmin";
  definition: string;
  unit: ResolvedDailyHealthCell["unit"];
  action: "measure" | "correct" | "withdraw" | "restore";
  committedAt: number;
  sourceUpdatedAt?: number;
  measurement: VerifiedMeasurement | null;
  qualified: true;
  linkedSleepRevision?: number;
  intensityComponents?: Readonly<{ moderate: number; vigorous: number }>;
}>;
type Attempt = Readonly<{
  sequence: number;
  digest: string;
  observedAt: number;
  civilDay: GarminDailyMeasurement["civilDay"];
  state: GarminDailyMeasurement["state"];
  outcome: "corroborated" | "unavailable" | "insufficient" | "conflict";
  result: "recorded" | "stale" | "conflict";
  sourceUpdatedAt?: number;
}>;
type ObservationHead = Readonly<{
  latest: Attempt;
  verified?: ObservationRevision;
  sourceWatermark?: number;
  staleSince?: number;
  sleepKey?: string;
}>;
type SleepAssignment = Readonly<{ date: string; active?: boolean; sourceWatermark?: number }>;
type PolicyIndex = Readonly<{ entries: readonly Pick<DailyHealthOwnershipPolicy, "version" | "effectiveFrom">[] }>;
type StoredDay = ResolvedHealthDay & Readonly<{ basis: string }>;
type AppleSnapshot = Readonly<{
  date: string;
  revision: number;
  metrics: Readonly<Partial<Record<keyof typeof appleDailyDefinitions, ResolvedDailyHealthCell>>>;
}>;

export type DailyHealthRead =
  | { state: "legacy" | "pending" }
  | { state: "ready"; day: ResolvedHealthDay };

type ObservationWrite = Readonly<{
  sequence: number;
  expectedRevision: number;
  measurement: GarminDailyMeasurement;
  evidenceRef?: string;
  correction?: "correct";
}> | Readonly<{
  sequence: number;
  expectedRevision: number;
  correction: "withdraw" | "restore";
  metric: DailyHealthMetric;
  date: string;
  observedAt: number;
  evidenceRef?: string;
  /** The verified, ordered source correction time. Local rollback uses the issued sequence. */
  sourceUpdatedAt?: number;
  restoresRevision?: number;
}>;

type WriteResult = { state: "recorded" | "replay" | "stale" | "conflict"; revision: number };

function validRevision(revision: number, minimum = 0) {
  return Number.isSafeInteger(revision) && revision >= minimum && revision < Number.MAX_SAFE_INTEGER;
}

function validTimezone(zone: string) {
  try {
    return zone.length <= 80 && new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

function appleDefinition(metric: DailyHealthMetric): string | undefined {
  return appleDailyDefinitions[metric as keyof typeof appleDailyDefinitions];
}

function assertPolicy(policy: DailyHealthOwnershipPolicy) {
  garminDocumentId(policy.version);
  if (!day(policy.effectiveFrom) || !validTimezone(policy.zone) || !validHealthInstant(policy.approvedAt) ||
      (policy.goalVersion !== undefined && !opaque(policy.goalVersion)) ||
      (policy.supersedes !== undefined && !opaque(policy.supersedes)) ||
      Object.entries(policy.metricOwners).some(([metric, owner]) => !isDailyHealthMetric(metric) ||
        typeof owner?.supported !== "boolean" || (owner.provider !== "garmin" &&
          (owner.provider !== "apple" || !appleDefinition(metric))))) throw new GarminFailure("input");
}

function boundedData(value: object, max: number) {
  const data = garminFirestoreData(value);
  if (Buffer.byteLength(JSON.stringify(data)) > max) throw new GarminFailure("budget");
  return data;
}

function equivalent(previous: VerifiedMeasurement | null | undefined, current: VerifiedMeasurement) {
  // Endpoint identity and acquisition time are provenance. They cannot produce
  // another measurement revision when the selected value and window agree.
  return previous && previous.value === current.value && previous.state === current.state &&
    previous.completeness === current.completeness && previous.qualification === current.qualification &&
    isDeepStrictEqual(garminFirestoreData(previous.window), garminFirestoreData(current.window));
}

function observationDigest(value: object) {
  // Map keys are unordered. Array order and nulls are data, while undefined
  // optional map fields are absent under the existing Firestore contract.
  function canonical(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.entries(item).filter(([, field]) => field !== undefined)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, field]) => [key, canonical(field)]));
    }
    return item;
  }
  return garminDigest(canonical(value));
}

function compareCoverage(previous: VerifiedMeasurement, current: VerifiedMeasurement) {
  const before = previous.window.clocks;
  const after = current.window.clocks;
  if (!before) return after ? "wider" : "equivalent";
  if (!after) return "insufficient";
  if (before.startAt === after.startAt && before.endAt === after.endAt &&
      previous.completeness === current.completeness) return "equivalent";
  if (after.startAt <= before.startAt && after.endAt >= before.endAt &&
      (previous.completeness !== "complete" || current.completeness === "complete")) return "wider";
  return "insufficient";
}

function garminCell(date: string, metric: DailyHealthMetric, head?: ObservationHead): ResolvedDailyHealthCell {
  const [unit, definition] = garminDailyMetrics[metric];
  const measurement = head?.verified?.qualified ? head.verified.measurement : undefined;
  if (measurement && (measurement.metric !== metric || measurement.sourceDate !== date ||
      head?.verified?.metric !== metric || head.verified.sourceDate !== date ||
      head.verified.definition !== definition || head.verified.unit !== unit || head.verified.sourceProvider !== "garmin")) {
    throw new GarminFailure("state");
  }
  const latest = head?.latest;
  const metadata = {
    sourceDate: date,
    sourceProvider: "garmin" as const,
    unit,
    definition,
    civilDay: measurement?.civilDay ?? latest?.civilDay ?? "unknown",
    completeness: measurement?.completeness ?? "unknown",
    window: measurement?.window ?? garminHealthWindow(metric),
    observedAt: measurement?.observedAt,
    lastCheckedAt: latest?.observedAt,
    observationRevision: head?.verified?.qualified ? head.verified.revision : undefined,
    sourceUpdatedAt: measurement?.sourceUpdatedAt,
    qualification: measurement?.qualification,
  } as const;
  if (!measurement) {
    const state = latest?.state;
    return { ...metadata, state: state === "missing" || state === "failed" ? state : "pending" };
  }
  if (head?.staleSince !== undefined) {
    return { ...metadata, state: "stale", value: measurement.value, staleSince: head.staleSince };
  }
  return { ...metadata, state: measurement.state, value: measurement.value };
}

/**
 * Disabled fixture persistence adapter. No Admin SDK initializer, env switch,
 * credential source, or application caller. The transaction port is injected.
 */
export function createDailyHealthStore(config: {
  fixture: true;
  firestore: Pick<Firestore, "doc" | "runTransaction">;
  owner: Owner;
  scope: Scope;
  now(): number;
  // Trusted fixture acquisition port, scoped independently of the submitted
  // measurement. The persistence API never takes provider rows from a writer.
  readEvidence?(ref: string, binding: Scope & { uid: string }): Promise<BoundDailyHealthEvidence | undefined>;
  // Synthetic correction authority only. No provider adapter is qualified to issue these receipts.
  readWithdrawal?(ref: string, binding: Scope & { uid: string }): Promise<Readonly<Scope & {
    uid: string; metric: DailyHealthMetric; date: string; expectedRevision: number; sourceUpdatedAt: number;
  }> | undefined>;
  // Optional bounded, transaction-consistent read of an explicitly authorized
  // historical snapshot. A mixed or unknown-lineage healthMetrics row cannot enter here.
  readAppleSnapshot?(tx: Transaction, date: string): Promise<AppleSnapshot | undefined>;
}) {
  if (config.fixture !== true || !isAuthorizedTrainingUser(config.owner.email, config.owner.emailVerified) ||
      !opaque(config.scope.accountKey) || !opaque(config.scope.namespace)) throw new GarminFailure("owner");
  const { firestore, now, readAppleSnapshot, readEvidence } = config;
  const uid = garminDocumentId(config.owner.uid);
  const { accountKey, namespace } = config.scope;
  const privateDoc = (path: string) => firestore.doc("garminPrivate/" + uid + "/" + path);
  const policyIndex = privateDoc("syncState/dailyHealthPolicies");
  const policyRef = (version: string) => privateDoc("policies/" + garminDocumentId(version));
  const observationPath = (date: string, metric: DailyHealthMetric) =>
    "observations/" + garminDigest(["garmin", uid, accountKey, namespace, date, metric, garminDailyMetrics[metric][1]]);
  const sleepAssignmentRef = (key: string) => privateDoc("observations/" + key);
  const sleepKeyFor = (measurement: VerifiedMeasurement) => {
    const clocks = measurement.window.clocks;
    if (!clocks) throw new GarminFailure("state");
    return garminDigest(["garmin", uid, accountKey, namespace, "main-sleep", clocks.startAt, clocks.endAt]);
  };

  async function hasOverlappingNight(tx: Transaction, date: string, key: string, measurement: VerifiedMeasurement) {
    const window = measurement.window.clocks;
    if (!window) throw new GarminFailure("state");
    // Sleep windows are at most 24 hours. The maximum difference in local
    // offsets is 26 hours, so an overlapping interval's wake date is within three labels.
    const nearby = [-3, -2, -1, 1, 2, 3].map(offset =>
      new Date(Date.parse(date) + offset * 86_400_000).toISOString().slice(0, 10)).filter(day);
    const heads = await tx.getAll(...nearby.map(key => privateDoc(observationPath(key, "sleepHours"))));
    for (const [index, snapshot] of heads.entries()) {
      const head = snapshot.data() as ObservationHead | undefined;
      const clock = head?.verified?.qualified && head.verified.measurement?.window.clocks;
      if (!clock || !head?.sleepKey || head.sleepKey === key || clock.startAt >= window.endAt || clock.endAt <= window.startAt) continue;
      const assignment = (await tx.get(sleepAssignmentRef(head.sleepKey))).data() as SleepAssignment | undefined;
      if (assignment?.date === nearby[index] && assignment.active !== false) return true;
    }
    return false;
  }

  async function qualify(write: Extract<ObservationWrite, { measurement: GarminDailyMeasurement }>) {
    const { measurement, evidenceRef } = write;
    const { metric, sourceDate, observedAt, civilDay, sourceUpdatedAt, endpoints, state } = measurement;
    const measured = state === "measured" || state === "measuredZero";
    if (!["measured", "measuredZero", "missing", "pending", "failed"].includes(state) ||
        !["open", "closed", "unknown"].includes(civilDay) || !Array.isArray(endpoints) ||
        endpoints.length === 0 || endpoints.length > 8 || new Set(endpoints).size !== endpoints.length ||
        !endpoints.every(endpoint => isGarminDailyEndpoint(endpoint) && garminEndpointSupportsMetric(endpoint, metric)) ||
        (sourceUpdatedAt !== undefined && (!measured || !validHealthInstant(sourceUpdatedAt) || sourceUpdatedAt > observedAt))) {
      throw new GarminFailure("input");
    }
    const [unit, definition] = garminDailyMetrics[metric];
    if (("unit" in measurement && measurement.unit !== unit) ||
        ("definition" in measurement && measurement.definition !== definition)) throw new GarminFailure("input");
    if (!measured && evidenceRef === undefined && !("value" in measurement)) {
      return { measurement: { metric, sourceDate, observedAt, civilDay, state, endpoints: [...endpoints].sort() } as GarminDailyMeasurement };
    }
    if (typeof evidenceRef !== "string") throw new GarminFailure("input");
    garminDocumentId(evidenceRef);
    const evidence = await readEvidence?.(evidenceRef, { uid, accountKey, namespace });
    if (!evidence || evidence.uid !== uid || evidence.accountKey !== accountKey ||
        evidence.namespace !== namespace) throw new GarminFailure("owner");
    if (sourceDate !== evidence.sourceDate || observedAt !== evidence.observedAt || civilDay !== evidence.civilDay ||
        sourceUpdatedAt !== evidence.sourceUpdatedAt) throw new GarminFailure("input");
    const normalized = normalizeGarminHealthDay({ sourceDate, observedAt, civilDay, responses: evidence.responses });
    const selected = normalized.find(candidate => candidate.metric === metric);
    if (!selected || selected.state !== state || !isDeepStrictEqual(selected.endpoints, [...endpoints].sort()) ||
        ("value" in selected && (!("value" in measurement) ||
          selected.value !== measurement.value || selected.completeness !== measurement.completeness ||
          selected.qualification !== measurement.qualification ||
          !isDeepStrictEqual(garminFirestoreData(selected.window), garminFirestoreData(measurement.window)))) ||
        (!("value" in selected) && "value" in measurement)) throw new GarminFailure("input");
    const components = metric === "weightedMinutes" && measured ? normalized.filter(row =>
      row.metric === "moderateMinutes" || row.metric === "vigorousMinutes") : undefined;
    return { measurement: { ...selected, sourceUpdatedAt }, components,
      main: normalized.find(candidate => candidate.metric === "sleepHours") };
  }

  const projectionRef = (date: string) => firestore.doc("users/" + uid + "/resolvedHealthDays/" + date);

  async function readBasis(tx: Transaction, date: string) {
    const index = (await tx.get(policyIndex)).data() as PolicyIndex | undefined;
    const selected = index?.entries.reduce<PolicyIndex["entries"][number] | undefined>((latest, entry) =>
      entry.effectiveFrom <= date && (!latest || entry.effectiveFrom >= latest.effectiveFrom) ? entry : latest, undefined);
    if (!selected) return;
    const policy = (await tx.get(policyRef(selected.version))).data() as DailyHealthOwnershipPolicy | undefined;
    if (!policy || policy.version !== selected.version || policy.effectiveFrom !== selected.effectiveFrom) {
      throw new GarminFailure("state");
    }
    const metrics: Partial<Record<DailyHealthMetric, ResolvedDailyHealthCell>> = {};
    let components: Omit<NonNullable<ResolvedHealthDay["intensityBasis"]>, "projectionRevision"> | undefined;
    const stamps: unknown[] = ["qualified-daily-health-r6", policy.version];
    const owners = Object.entries(policy.metricOwners).sort(([a], [b]) => a.localeCompare(b)) as [DailyHealthMetric, Ownership][];
    const apple = owners.some(([, owner]) => owner.provider === "apple" && owner.supported)
      ? await readAppleSnapshot?.(tx, date) : undefined;
    if (apple && (apple.date !== date || !validRevision(apple.revision, 1))) throw new GarminFailure("state");
    const garmin = new Set(owners.filter(([, owner]) => owner.provider === "garmin" && owner.supported).map(([metric]) => metric));
    if (garmin.has("weightedMinutes")) {
      garmin.add("moderateMinutes");
      garmin.add("vigorousMinutes");
    }
    if ([...garmin].some(isMainSleepMetric)) garmin.add("sleepHours");
    const keyed = [...garmin].sort().map(metric => ({ metric, path: observationPath(date, metric) }));
    const heads = keyed.length ? await tx.getAll(...keyed.map(({ path }) => privateDoc(path))) : [];
    const byMetric = new Map(keyed.map(({ metric, path }, index) => {
      const head = heads[index].data() as ObservationHead | undefined;
      stamps.push([path, head?.latest.sequence, head?.verified?.revision]);
      return [metric, head] as const;
    }));
    const main = byMetric.get("sleepHours");
    const assignment = main?.sleepKey
      ? (await tx.get(sleepAssignmentRef(main.sleepKey))).data() as SleepAssignment | undefined : undefined;
    if (main?.verified?.qualified && main.verified.measurement && !assignment) throw new GarminFailure("state");
    const activeMain = assignment?.date === date && assignment.active !== false ? main?.verified : undefined;
    const clock = activeMain?.measurement?.window.clocks;
    const sleepMembership: ResolvedHealthDay["sleepMembership"] = !garmin.has("sleepHours") ? undefined :
      activeMain?.qualified && activeMain.measurement && clock ? {
        state: "assigned", startAt: clock.startAt, endAt: clock.endAt, endOffsetMinutes: clock.endOffsetMinutes,
        sleepSeconds: Math.round(activeMain.measurement.value * 3600), observationRevision: activeMain.revision, staleSince: main?.staleSince,
      } : { state: "vacant" };
    stamps.push([main?.sleepKey, assignment?.date, sleepMembership]);
    for (const [metric, owner] of owners) {
      const basis = garminCell(date, metric, byMetric.get(metric));
      if (owner.provider === "apple") {
        const definition = appleDefinition(metric) as string;
        const cell = owner.supported ? apple?.metrics[metric as keyof typeof appleDailyDefinitions] : undefined;
        if (cell && (cell.sourceDate !== date || cell.definition !== definition || cell.sourceProvider !== "apple" ||
            cell.unit !== basis.unit)) throw new GarminFailure("state");
        metrics[metric] = cell ?? { ...basis, sourceProvider: "apple", definition, state: owner.supported ? "pending" : "unsupported", value: undefined };
        stamps.push([metric, apple?.revision]);
      } else if (owner.supported && metric === "weightedMinutes") {
        const moderate = byMetric.get("moderateMinutes");
        const vigorous = byMetric.get("vigorousMinutes");
        const weighted = byMetric.get(metric);
        const confirmed = (head: ObservationHead | undefined) => head?.latest.sequence === weighted?.latest.sequence &&
          head?.latest.observedAt === weighted?.latest.observedAt && head?.latest.outcome === "corroborated" &&
          head.verified?.qualified && !!head.verified.measurement &&
          sameCoverage(head.verified.measurement, basis)
          ? head.verified.measurement.value : undefined;
        const moderateValue = confirmed(moderate);
        const vigorousValue = confirmed(vigorous);
        const fresh = moderateValue !== undefined && vigorousValue !== undefined && basis.value === weightedIntensity(moderateValue, vigorousValue) &&
          weighted?.verified?.intensityComponents?.moderate === moderateValue &&
          weighted.verified.intensityComponents.vigorous === vigorousValue &&
          policy.metricOwners.moderateMinutes?.supported !== false && policy.metricOwners.vigorousMinutes?.supported !== false;
        if (fresh && (basis.state === "measured" || basis.state === "measuredZero")) {
          components = { weightedRevision: weighted.verified.revision,
            moderateMinutes: garminCell(date, "moderateMinutes", moderate),
            vigorousMinutes: garminCell(date, "vigorousMinutes", vigorous) };
        }
        metrics[metric] = !fresh && (basis.state === "measured" || basis.state === "measuredZero")
          ? { ...basis, state: "stale", staleSince: Math.max(
            weighted?.latest.observedAt ?? 0, moderate?.latest.observedAt ?? 0, vigorous?.latest.observedAt ?? 0) } : basis;
      } else if (owner.supported && isMainSleepMetric(metric)) {
        const head = byMetric.get(metric);
        if (main?.sleepKey && assignment?.date !== date) {
          metrics[metric] = garminCell(date, metric);
        } else if (metric !== "sleepHours" && head?.verified?.measurement &&
            (!main?.verified?.measurement || head.sleepKey !== main.sleepKey ||
              head.verified.linkedSleepRevision !== main.verified.revision)) {
          metrics[metric] = garminCell(date, metric);
        } else {
          metrics[metric] = basis;
        }
      } else {
        metrics[metric] = owner.supported ? basis : { ...basis, state: "unsupported", value: undefined };
      }
    }
    return { policyVersion: policy.version, metrics, sleepMembership, components, basis: garminDigest(stamps) };
  }

  function resolvedProjection(inputs: NonNullable<Awaited<ReturnType<typeof readBasis>>>,
    date: string, projectionRevision: number, projectedAt: number) {
    const { policyVersion, metrics, sleepMembership, components } = inputs;
    return sanitizeDay(date, { date, projectionRevision, projectedAt, policyVersion, metrics, sleepMembership,
      intensityBasis: components && { ...components, projectionRevision } });
  }

  return {
    ownerUid: uid,

    /** Append a policy, using the latest recorded version as the write precondition. */
    appendPolicy(input: DailyHealthOwnershipPolicy) {
      const policy = structuredClone(input);
      assertPolicy(policy);
      return firestore.runTransaction(async tx => {
        const [policyDoc, headDoc] = await tx.getAll(policyRef(policy.version), policyIndex);
        const previous = (headDoc.data() as PolicyIndex | undefined)?.entries ?? [];
        if (policyDoc.exists) {
          if (!isDeepStrictEqual(policyDoc.data(), garminFirestoreData(policy))) throw new GarminFailure("state");
          return;
        }
        if (policy.supersedes !== previous.at(-1)?.version || previous.length >= 128) throw new GarminFailure("state");
        tx.create(policyRef(policy.version), boundedData(policy, 8_192));
        tx.set(policyIndex, boundedData({ entries: [...previous, { version: policy.version, effectiveFrom: policy.effectiveFrom }] }, 32_768));
      });
    },

    async recordObservation(input: ObservationWrite): Promise<WriteResult> {
      const write = structuredClone(input);
      const source = "measurement" in write ? write.measurement : write;
      const date = "measurement" in write ? write.measurement.sourceDate : write.date;
      const { metric, observedAt, sourceUpdatedAt } = source;
      if (!day(date) || !isDailyHealthMetric(metric) || !validHealthInstant(observedAt) || observedAt > now() ||
          !validRevision(write.sequence, 1) || !validRevision(write.expectedRevision)) throw new GarminFailure("input");
      const qualification = "measurement" in write ? await qualify(write) : undefined;
      const measurement = qualification?.measurement;
      const measured = measurement && "value" in measurement ? measurement : undefined;
      if ("measurement" in write ? write.correction !== undefined &&
          (write.correction !== "correct" || !validHealthInstant(sourceUpdatedAt) || !measured)
        : write.correction === "withdraw"
          ? !validHealthInstant(sourceUpdatedAt) || sourceUpdatedAt > observedAt || write.restoresRevision !== undefined
          : write.correction !== "restore" || !validRevision(write.restoresRevision ?? 0, 1) || sourceUpdatedAt !== undefined) {
        throw new GarminFailure("input");
      }
      let withdrawal: Awaited<ReturnType<NonNullable<typeof config.readWithdrawal>>>;
      if (!("measurement" in write) && write.correction === "withdraw") {
        if (!opaque(write.evidenceRef)) throw new GarminFailure("input");
        const receipt = await config.readWithdrawal?.(write.evidenceRef, { uid, accountKey, namespace });
        if (!receipt || receipt.uid !== uid || receipt.accountKey !== accountKey || receipt.namespace !== namespace ||
            receipt.date !== date || receipt.metric !== metric || receipt.expectedRevision !== write.expectedRevision ||
            receipt.sourceUpdatedAt !== sourceUpdatedAt) throw new GarminFailure("input");
        withdrawal = { uid, accountKey, namespace, date, metric, expectedRevision: receipt.expectedRevision,
          sourceUpdatedAt: receipt.sourceUpdatedAt };
      }
      const componentValue = (metric: "moderateMinutes" | "vigorousMinutes") => {
        const component = qualification?.components?.find(row => row.metric === metric);
        return component && "value" in component ? component.value : undefined;
      };
      const moderate = componentValue("moderateMinutes");
      const vigorous = componentValue("vigorousMinutes");
      const intensityComponents = moderate !== undefined && vigorous !== undefined ? { moderate, vigorous } : undefined;
      const digest = observationDigest({
        components: qualification?.components,
        withdrawal,
        parentSleep: isMainSleepMetric(metric) && metric !== "sleepHours" ? qualification?.main : undefined,
        sequence: write.sequence, expectedRevision: write.expectedRevision, correction: write.correction,
        ...(measurement ? { measurement } : {
          date, metric, observedAt, sourceUpdatedAt, restoresRevision: "restoresRevision" in write ? write.restoresRevision : undefined,
        }),
      });
      const [unit, definition] = garminDailyMetrics[metric];
      const revisionBase = { metric, sourceDate: date, sourceProvider: "garmin" as const, unit, definition,
        committedAt: observedAt, sourceUpdatedAt, qualified: true as const };
      const path = observationPath(date, metric);
      const ref = privateDoc(path);
      const sleep = isMainSleepMetric(metric);
      const mainMetric = metric === "sleepHours";
      return firestore.runTransaction(async tx => {
        const head = (await tx.get(ref)).data() as ObservationHead | undefined;
        const revision = head?.verified?.revision ?? 0;
        const main = sleep && !mainMetric
          ? (await tx.get(privateDoc(observationPath(date, "sleepHours")))).data() as ObservationHead | undefined : head;
        const candidateKey = sleep && measured ? sleepKeyFor(measured) : undefined;
        const priorAssignment = main?.sleepKey
          ? (await tx.get(sleepAssignmentRef(main.sleepKey))).data() as SleepAssignment | undefined : undefined;
        if (main?.sleepKey && !priorAssignment) throw new GarminFailure("state");
        const vacant = !!main?.sleepKey && !!priorAssignment &&
          (priorAssignment.date !== date || priorAssignment.active === false || main.verified?.measurement === null);
        const reuse = mainMetric && vacant && !!candidateKey && candidateKey !== main?.sleepKey;
        const sleepKey = reuse ? candidateKey : main?.sleepKey ?? candidateKey;
        const assignmentRef = sleepKey ? sleepAssignmentRef(sleepKey) : undefined;
        const assignment = sleepKey === main?.sleepKey ? priorAssignment :
          assignmentRef ? (await tx.get(assignmentRef)).data() as SleepAssignment | undefined : undefined;
        const anotherDate = assignment !== undefined && assignment.date !== date;
        if (head?.latest.sequence === write.sequence) {
          if (head.latest.digest !== digest) return { state: "conflict", revision };
          if (sleep && head.latest.outcome === "corroborated" &&
              (vacant || anotherDate || (!mainMetric && (head.sleepKey !== main?.sleepKey ||
                head.verified?.linkedSleepRevision !== main?.verified?.revision)))) return { state: "stale", revision };
          return { state: head.latest.result === "recorded" ? "replay" : head.latest.result, revision };
        }
        if (head && (write.sequence < head.latest.sequence || observedAt < head.latest.observedAt)) {
          return { state: "stale", revision };
        }
        if (revision !== write.expectedRevision) return { state: "conflict", revision };

        const orderedAt = mainMetric ? Math.max(head?.sourceWatermark ?? 0, assignment?.sourceWatermark ?? 0,
          priorAssignment?.sourceWatermark ?? 0) : head?.sourceWatermark ?? 0;
        const newerSource = sourceUpdatedAt !== undefined && sourceUpdatedAt > orderedAt;
        if (sourceUpdatedAt !== undefined && sourceUpdatedAt < orderedAt) return { state: "stale", revision };
        const move = mainMetric && !!measured && anotherDate && write.correction === "correct" && newerSource;

        let next = head?.verified;
        let state: Attempt["state"] = measurement?.state ?? "missing";
        let outcome: Attempt["outcome"] = measured ? "corroborated" : "unavailable";
        let result: Attempt["result"] = "recorded";
        const linkedSleepRevision = sleep && !mainMetric ? main?.verified?.revision : undefined;
        const canLinkSleep = mainMetric || !sleep || !!main?.verified?.measurement && main.staleSince === undefined &&
          !!priorAssignment && !vacant;
        if (measured) {
          const previous = next?.qualified ? next.measurement : undefined;
          const same = equivalent(previous, measured) && isDeepStrictEqual(next?.intensityComponents, intensityComponents);
          const coverage = previous ? compareCoverage(previous, measured) : undefined;
          const sameInterval = !sleep || head?.sleepKey === candidateKey;
          const narrower = !move && sameInterval && coverage === "insufficient";
          const widerSameValue = previous?.value === measured.value && coverage === "wider";
          const anchor = qualification?.main;
          const linked = !sleep || mainMetric || canLinkSleep && !!anchor && "value" in anchor &&
            equivalent(main?.verified?.measurement, anchor);
          if (next?.qualified && next.measurement === null && !newerSource && !move) return { state: "stale", revision };
          const overlapsExisting = mainMetric && candidateKey && candidateKey === sleepKey &&
            (!previous || move || reuse) && (!anotherDate || move) && await hasOverlappingNight(tx, date, candidateKey, measured);
          if ((candidateKey && candidateKey !== sleepKey) || (anotherDate && !move) || (reuse && !newerSource) || !linked || overlapsExisting ||
              (write.correction === "correct" && (!newerSource || (!previous && !move && !reuse))) ||
              (previous && !same && !newerSource && !(widerSameValue && orderedAt === 0) && !narrower)) {
            outcome = "conflict";
            result = "conflict";
          } else if (narrower && previous) {
            outcome = "insufficient";
            result = previous.value === measured.value ? "recorded" : "stale";
          } else if (move || !same || next?.linkedSleepRevision !== linkedSleepRevision) {
            next = { ...revisionBase, revision: revision + 1, priorRevision: revision || undefined, measurement: measured,
              linkedSleepRevision, intensityComponents, action: write.correction === "correct" ? "correct" : "measure" };
          }
        }
        if (!("measurement" in write)) {
          if (!next?.qualified || anotherDate || !canLinkSleep) return { state: "conflict", revision };
          if (write.correction === "withdraw" && !next.measurement) return { state: "conflict", revision };
          if (write.correction === "withdraw" && !newerSource) return { state: "stale", revision };
          const restoresRevision = write.restoresRevision;
          const archived = restoresRevision === undefined ? undefined :
            (await tx.get(privateDoc(path + "/versions/" + restoresRevision))).data() as ObservationRevision | undefined;
          if (restoresRevision !== undefined && (!archived?.qualified || !archived.measurement ||
              archived.revision !== restoresRevision || archived.metric !== metric || archived.sourceDate !== date ||
              (sleep && sleepKeyFor(archived.measurement) !== sleepKey) ||
              archived.linkedSleepRevision !== linkedSleepRevision)) {
            return { state: "conflict", revision };
          }
          if (archived?.measurement) sanitizeCell(metric, date, garminCell(date, metric, { ...head!, verified: archived, staleSince: undefined }));
          if (mainMetric && sleepKey && archived?.measurement &&
              await hasOverlappingNight(tx, date, sleepKey, archived.measurement)) return { state: "conflict", revision };
          next = { ...revisionBase, revision: revision + 1, priorRevision: revision, restoresRevision,
            linkedSleepRevision, intensityComponents: archived?.intensityComponents, measurement: archived?.measurement ?? null, action: write.correction };
          state = next.measurement?.state ?? "missing";
          outcome = next.measurement ? "corroborated" : "unavailable";
        }
        const latest = { sequence: write.sequence, digest, observedAt, state, sourceUpdatedAt, outcome, result,
          civilDay: measurement?.civilDay ?? next?.measurement?.civilDay ?? head?.latest.civilDay ?? "unknown" };
        const sourceWatermark = result === "recorded" && outcome !== "insufficient" ? sourceUpdatedAt ?? (orderedAt || undefined)
          : head?.sourceWatermark;
        const staleSince = outcome !== "corroborated" && next?.measurement ? head?.staleSince ?? observedAt : undefined;
        const nextSleepKey = sleep && outcome === "corroborated" ? sleepKey : head?.sleepKey;
        if (next && next.revision !== revision) tx.create(privateDoc(path + "/versions/" + next.revision), boundedData(next, 8_192));
        if (mainMetric && assignmentRef && nextSleepKey &&
            (outcome === "corroborated" || write.correction === "withdraw")) {
          tx.set(assignmentRef, boundedData({ date, active: write.correction !== "withdraw", sourceWatermark }, 8_192));
        }
        tx.set(ref, boundedData({ latest, verified: next, sourceWatermark, staleSince, sleepKey: nextSleepKey }, 8_192));
        return { state: result, revision: next?.revision ?? 0 };
      });
    },

    /** Re-read all eligible heads in the transaction. Whole-document replacement removes retired cells. */
    projectDay(date: string, expectedRevision: number): Promise<ResolvedHealthDay> {
      if (!day(date) || !validRevision(expectedRevision)) throw new GarminFailure("input");
      return firestore.runTransaction(async tx => {
        const ref = projectionRef(date);
        const old = (await tx.get(ref)).data() as StoredDay | undefined;
        const inputs = await readBasis(tx, date);
        if (!inputs || (old?.projectionRevision ?? 0) !== expectedRevision) throw new GarminFailure("state");
        const projection = resolvedProjection(inputs, date, expectedRevision + 1, now());
        tx.set(ref, boundedData({ ...projection, basis: inputs.basis }, 16_384));
        return projection;
      });
    },

    /** A missing or superseded projection exposes pending, even if a legacy row exists. */
    readDay(date: string): Promise<DailyHealthRead> {
      if (!day(date)) throw new GarminFailure("input");
      return firestore.runTransaction(async tx => {
        const inputs = await readBasis(tx, date);
        if (!inputs) return { state: "legacy" };
        const result = (await tx.get(projectionRef(date))).data() as StoredDay | undefined;
        if (!result || result.basis !== inputs.basis) return { state: "pending" };
        const day = sanitizeDay(date, result);
        const expected = resolvedProjection(inputs, date, day.projectionRevision, day.projectedAt);
        if (!isDeepStrictEqual(day, expected)) return { state: "pending" };
        return { state: "ready", day };
      });
    },
  };
}
