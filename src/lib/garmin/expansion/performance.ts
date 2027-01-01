import { integer, message, milliseconds, type Message } from "./sets";

export type MeasuredMass = {
  owner: string;
  source: "measured-scale";
  date: string;
  measuredAt: number;
  knownAt: number;
  unit: "kg" | "lb";
  value: number;
};

/** Proposed same-local-day comparison only. A date-only Apple weight, Garmin profile
 * setting or a subsequent measurement cannot be substituted for exercise-time evidence. */
export function reviewWattsPerKg(watts: number | undefined, startMs: number,
  zone: string | undefined, owner: string, mass?: MeasuredMass) {
  if (!owner || owner !== mass?.owner || watts === undefined || !integer(watts) || !zone || !mass || mass.source !== "measured-scale" ||
      !Number.isSafeInteger(startMs) || !Number.isSafeInteger(mass.measuredAt) ||
      !Number.isSafeInteger(mass.knownAt) || mass.measuredAt > mass.knownAt || mass.knownAt > startMs ||
      !Number.isFinite(mass.value) || mass.value <= 0 || !/^\d{4}-\d\d-\d\d$/.test(mass.date)) return;
  try {
    const formatter = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
    if (formatter.format(startMs) !== mass.date || formatter.format(mass.measuredAt) !== mass.date) return;
    const kg = mass.unit === "kg" ? mass.value : mass.unit === "lb" ? mass.value * 0.45359237 : NaN;
    if (kg > 0 && Number.isFinite(watts / kg)) return { value: watts / kg, date: mass.date, unit: mass.unit };
  } catch {
    return;
  }
}

function trainingEffect(n: unknown) {
  if (typeof n === "number" && integer(n * 10, 50)) return n;
}

function sessionPowerZones(messages: unknown, index: unknown, timerMs: number) {
  if (!integer(index, 4095) || !Array.isArray(messages) || messages.length > 1024) return;
  const matches = messages.filter((m): m is Message => message(m) && m.referenceMesg === 18 &&
    m.referenceIndex === index && m.timeInPowerZone !== undefined);
  if (matches.length !== 1) return;
  const { timeInPowerZone: values, powerZoneHighBoundary: bounds, pwrCalcType, functionalThresholdPower: ftp } = matches[0];
  // Only the explicitly modelled five-boundary profile, including a below-zone bucket.
  if (pwrCalcType !== 1 || !integer(ftp) || !ftp ||
      !Array.isArray(values) || values.length !== 6 || !Array.isArray(bounds) || bounds.length !== 5 ||
      !Array.from(bounds).every((value, i) => integer(value) && value > (i ? bounds[i - 1] : 0))) return;
  const durations = Array.from(values, milliseconds);
  if (!durations.every((value): value is number => value !== undefined)) return;
  const total = durations.reduce((sum, value) => sum + value, 0);
  if (!(total > 0 && total <= timerMs)) return;
  return { durations, highWatts: Array.from<number>(bounds), ftp, uncoveredMs: timerMs - total };
}

/** No Garmin value enters TW load, drift, readiness, FTP estimation or predictions. */
export function reviewPerformance(session: Message, zones: unknown, timerMs: number) {
  const { trainingLoadPeak, maxCadence, maxFractionalCadence = 0 } = session;
  const maxSpm = integer(maxCadence, 254) && typeof maxFractionalCadence === "number" &&
    integer(maxFractionalCadence * 128, 127) ? (maxCadence + maxFractionalCadence) * 2 : undefined;
  return {
    aerobic: trainingEffect(session.totalTrainingEffect),
    anaerobic: trainingEffect(session.totalAnaerobicTrainingEffect),
    exerciseLoad: typeof trainingLoadPeak === "number" && integer(trainingLoadPeak * 65536, 0x7ffffffe)
      ? trainingLoadPeak : undefined,
    maxSpm,
    zones: sessionPowerZones(zones, session.messageIndex, timerMs),
  };
}
