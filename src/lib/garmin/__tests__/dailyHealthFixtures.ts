import type { DailyHealthMetric } from "@/types/dailyHealth";
import type { GarminDailyResponse } from "../dailyHealthEndpoints";
import { normalizeGarminHealthDay } from "../dailyHealthNormalization";
import type { createDailyHealthStore } from "../dailyHealthStore";

type EvidenceReader = NonNullable<Parameters<typeof createDailyHealthStore>[0]["readEvidence"]>;
type Evidence = NonNullable<Awaited<ReturnType<EvidenceReader>>>;
type Binding = Parameters<EvidenceReader>[1];

export function dailyHealthEvidence(binding: Binding) {
  const records = new Map<string, Evidence>();
  type WithdrawalReader = NonNullable<Parameters<typeof createDailyHealthStore>[0]["readWithdrawal"]>;
  type Withdrawal = NonNullable<Awaited<ReturnType<WithdrawalReader>>>;
  const withdrawals = new Map<string, Withdrawal>();
  function authorizeWithdrawal(input: Omit<Withdrawal, keyof Binding>) {
    const evidenceRef = "fixture-withdrawal-" + withdrawals.size;
    withdrawals.set(evidenceRef, { ...binding, ...input });
    return evidenceRef;
  }
  function provide(input: Omit<Evidence, keyof Binding>, metric: DailyHealthMetric) {
    const evidenceRef = "fixture-evidence-" + records.size;
    records.set(evidenceRef, { ...binding, ...input });
    const normalized = normalizeGarminHealthDay(input).find(candidate => candidate.metric === metric);
    if (!normalized) throw new Error("Fixture lacks requested metric");
    return { evidenceRef, measurement: { ...normalized, sourceUpdatedAt: input.sourceUpdatedAt } };
  }

  function wellness(input: {
    sourceDate: string;
    observedAt: number;
    metric?: DailyHealthMetric;
    value: number;
    completeness?: "complete" | "partial" | "unknown";
    endpoint?: "wellnessV1" | "wellnessV2";
    sourceUpdatedAt?: number;
    intensity?: { moderate: number; vigorous: number };
  }) {
    const { sourceDate, observedAt, value, completeness = "complete", sourceUpdatedAt, intensity,
      endpoint = "wellnessV1", metric = "activeKcal" } = input;
    const start = sourceDate + "T00:00:00";
    const end = completeness === "complete"
      ? new Date(Date.parse(sourceDate) + 86_400_000).toISOString().slice(0, 19)
      : sourceDate + "T12:00:00";
    const clock = completeness === "unknown" ? {} : {
      wellnessStartTimeGmt: start, wellnessStartTimeLocal: start, wellnessEndTimeGmt: end, wellnessEndTimeLocal: end,
    };
    const row = endpoint === "wellnessV1" ? {
      calendarDate: sourceDate, activeKilocalories: value, ...clock,
      moderateIntensityMinutes: intensity?.moderate, vigorousIntensityMinutes: intensity?.vigorous,
    } : {
      calendarDate: sourceDate, calories: { burnedActive: value },
      wellnessChronology: completeness === "unknown" ? undefined : {
        startTimestampGmt: start, startTimestampLocal: start, endTimestampGmt: end, endTimestampLocal: end,
      },
    };
    return provide({ sourceDate, observedAt, civilDay: completeness === "partial" ? "open" : "closed", sourceUpdatedAt,
      responses: [{ query: { endpoint, startDate: sourceDate, endDate: sourceDate }, rows: [row] }] }, metric);
  }

  return { provide, wellness, authorizeWithdrawal,
    readWithdrawal: (async ref => structuredClone(withdrawals.get(ref))) satisfies WithdrawalReader, readEvidence: (async ref => structuredClone(records.get(ref))) satisfies EvidenceReader };
}

export function sleepResponse(sourceDate: string, start: number, end: number, startOffset: number, endOffset: number,
  confirmation: boolean | undefined = true): GarminDailyResponse {
  return { query: { endpoint: "sleepDay", startDate: sourceDate, endDate: sourceDate },
    rows: [{ dailySleepDTO: { calendarDate: sourceDate, sleepFromDevice: true, sleepWindowConfirmed: confirmation,
      sleepTimeSeconds: 7 * 3_600, awakeSleepSeconds: 3_600,
      sleepStartTimestampGMT: start, sleepEndTimestampGMT: end,
      sleepStartTimestampLocal: start + startOffset * 60_000, sleepEndTimestampLocal: end + endOffset * 60_000,
    } }] };
}
