import { daysBetweenKeys, mondayOfKey, zonedDateKey } from '@/lib/hubWeek'
import { isRacePerformanceDisplayEnabled, RACE_PERFORMANCE_UNAVAILABLE_REASON } from '@/lib/racePerformanceGate'
import { isAuthorizedTrainingUser } from '@/lib/trainingAuthorization'
import { derivePlanStatus } from '@/types/plan'
import { RACE_DISTANCE_MILES } from '@/types/race'

export type CoachOwner = { uid: string; email?: string; email_verified?: boolean }

export function isCoachOwner(owner: CoachOwner): boolean {
  return typeof owner.uid === 'string' && owner.uid.trim() === owner.uid && owner.uid.length > 0 &&
    !owner.uid.includes('/') && isAuthorizedTrainingUser(owner.email, owner.email_verified)
}

const MAX_PLANS = 60
const MAX_UPCOMING_RACES = 20
const READ_TIMEOUT_MS = 1_500

type DocumentFields = Record<string, unknown>

function civilDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return
  const date = new Date(value + 'T00:00:00Z')
  if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(value + 'T')) return value
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function ownerPlanningFields(row: DocumentFields): boolean {
  // The approved collection/field paths below are written for plans and goals.
  // A provider-tagged or revisioned document does not qualify for this allowlist.
  return row.sourceProvider === undefined && row.activeGeneration === undefined &&
    row.publicationRevision === undefined
}

function planInputs(rows: DocumentFields[], today: string): string | undefined {
  if (rows.length > MAX_PLANS) return
  const active = rows.filter(row => (row.planType === undefined || row.planType === 'running') &&
    derivePlanStatus({
      status: typeof row.status === 'string' ? row.status : undefined,
      isActive: row.isActive === true,
    }) === 'active')
  if (active.length !== 1 || !ownerPlanningFields(active[0])) return
  const { weeks, startDate } = active[0]
  const start = civilDate(startDate)
  if (!start || !Array.isArray(weeks) || weeks.length === 0 || weeks.length > 52) return
  const weekIndex = Math.floor(daysBetweenKeys(start, mondayOfKey(today)) / 7)
  if (weekIndex < 0 || weekIndex >= weeks.length) return
  const week = weeks.find(value => value?.weekNumber === weekIndex + 1)
  if (!Array.isArray(week?.entries) || week.entries.length > 28) return
  const distances = week.entries.map((entry: { distanceMiles?: unknown } | null) => entry?.distanceMiles)
  if (distances.some((value: unknown) => value !== 0 && positive(value) === undefined)) return
  const miles = distances.reduce((sum: number, value: number) => sum + value, 0)
  if (!Number.isFinite(miles)) return
  return `Active running plan: week ${weekIndex + 1} of ${weeks.length}. Scheduled mileage target this week: ${miles.toFixed(1)} mi.`
}

function raceInputs(rows: DocumentFields[], today: string): string | undefined {
  if (rows.length > MAX_UPCOMING_RACES) return
  const row = rows.find(race => race.isActive === true)
  if (!row || !ownerPlanningFields(row)) return
  const date = civilDate(row.raceDate)
  if (!date || date < today) return
  const type = row.raceDistance
  const distance = type === 'custom' ? positive(row.customDistanceMiles)
    : typeof type === 'string' && Object.hasOwn(RACE_DISTANCE_MILES, type)
      ? RACE_DISTANCE_MILES[type as keyof typeof RACE_DISTANCE_MILES]
      : undefined
  if (distance === undefined) return
  const target = positive(row.targetPaceSecondsPerMile)
  return `Active race goal: ${date}, ${distance.toFixed(2)} mi.` +
    (target ? ` Owner-set target pace: ${target.toFixed(1)} seconds per mile.` : '')
}

/** A slow or unavailable source does not block a general coaching answer. The
 * field-mask queries have bounded result sizes even if they finish later. */
async function withinReadBudget<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return
  let onAbort: () => void = () => undefined
  const stop = new Promise<undefined>(resolve => {
    onAbort = () => resolve(undefined)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([read(), stop])
  } catch {
    return undefined
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** The only automatic inputs come from fresh, owner-scoped planning reads.
 * Workout, health, prediction, result and enrichment fields have no verified
 * Garmin-free lineage at this boundary and are not read or formatted here. */
export async function trustedCoachPrompt(owner: CoachOwner, abortSignal?: AbortSignal): Promise<string> {
  const instructions = [
    'You are a running coach. Answer the runner’s question with practical, concise guidance.',
    'Use the runner’s question and any verified planning inputs below. Say when personal training or health measurements are unavailable. Do not invent measurements or assume a planned target was achieved.',
  ]
  if (isRacePerformanceDisplayEnabled()) {
    instructions.push('Numerical current-capability estimates, race-day forecasts, prediction confidence intervals, and per-run finish-time credits are withheld. Do not invent or infer them. An owner-set target is a goal.',
      RACE_PERFORMANCE_UNAVAILABLE_REASON)
  }
  if (!isCoachOwner(owner)) return instructions.join('\n')
  const deadline = AbortSignal.timeout(READ_TIMEOUT_MS)
  const signal = abortSignal ? AbortSignal.any([deadline, abortSignal]) : deadline
  const sources = await withinReadBudget(async () => {
    const { getFirestore } = await import('@/lib/firebaseAdmin')
    return getFirestore().collection('users').doc(owner.uid)
  }, signal)
  if (!sources) return instructions.join('\n')

  const today = zonedDateKey(new Date())
  const markers = ['sourceProvider', 'activeGeneration', 'publicationRevision'] as const
  const [plans, races] = await Promise.all([
    withinReadBudget(() => sources.collection('plans')
      .select('planType', 'startDate', 'status', 'isActive', 'weeks', ...markers).limit(MAX_PLANS + 1).get(), signal),
    withinReadBudget(() => sources.collection('halfMarathonRaces')
      .where('raceDate', '>=', today).orderBy('raceDate')
      .select('raceDate', 'raceDistance', 'customDistanceMiles', 'targetPaceSecondsPerMile', 'isActive', ...markers)
      .limit(MAX_UPCOMING_RACES + 1).get(), signal),
  ])
  const plan = plans && planInputs(plans.docs.map(doc => doc.data()), today)
  const race = races && raceInputs(races.docs.map(doc => doc.data()), today)
  return [...instructions, plan, race].filter(Boolean).join('\n')
}
