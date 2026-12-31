// ─── Plan status ─────────────────────────────────────────────────────────────

/**
 * Lifecycle state of a plan.
 *   - "active"    — the one in-progress plan of its type (≤1 per type)
 *   - "completed" — finished; reversible via Reopen (Session B)
 *   - "draft"     — not active and not completed
 *
 * `status` is the in-app source of truth. The legacy `isActive` boolean is kept
 * in sync on every write (the iOS app reads it) — see derivePlanStatus /
 * isActiveFromStatus and the dual-write rule in services/plans.ts.
 */
export type PlanStatus = "active" | "completed" | "draft";

/**
 * Derive a plan's status from a raw Firestore doc. Explicit status wins; legacy
 * docs (status absent) fall back to the isActive mirror. A legacy isActive flag
 * never yields "completed" — completion is a new state set only by the app.
 */
export function derivePlanStatus(raw: { status?: string; isActive?: boolean }): PlanStatus {
  if (raw.status === "active" || raw.status === "completed" || raw.status === "draft") {
    return raw.status;
  }
  return raw.isActive ? "active" : "draft";
}

/** The isActive mirror for a given status — true only when active. */
export function isActiveFromStatus(status: PlanStatus): boolean {
  return status === "active";
}

// ─── Running plan types (existing — unchanged) ──────────────────────────────

export type PlanRunType = "outdoor" | "treadmill" | "otf" | "longRun" | "rest";

/**
 * Machine-readable heart-rate target, in ABSOLUTE bpm (independent of HR zones).
 * cap = { minBpm: null, maxBpm: 135 }; range = { minBpm: 146, maxBpm: 155 };
 * floor = { minBpm: 140, maxBpm: null }. At least one bound is non-null.
 * See src/utils/hrTarget.ts.
 */
export interface TargetHeartRate {
  minBpm: number | null;
  maxBpm: number | null;
}

export interface PlannedRunEntry {
  id: string;
  weekIndex: number;   // 0-based week index into the plan
  weekday: number;     // 1=Mon, 2=Tue, … 7=Sun
  dayOfWeek: number;   // 0=Mon … 6=Sun (legacy alias, weekday - 1)
  distanceMiles: number;
  paceTarget?: string; // e.g. "10:30"
  /** Pace target expressed as seconds per mile. Optional companion to paceTarget. */
  targetPaceSecondsPerMile?: number;
  runType?: PlanRunType;
  description?: string;
  notes?: string;
  /** LEGACY plain HR cap in bpm. Kept for older readers; read through
   *  `resolveHrTarget` (src/utils/hrTarget.ts), which prefers `targetHr`. */
  targetHeartRate?: number | null;
  /** Structured HR target (cap / range / floor). When the target is a plain cap
   *  the legacy `targetHeartRate` is dual-written; for a range it stays null. */
  targetHr?: TargetHeartRate | null;
  /** Optional time of day, 24h "HH:MM" (e.g. "07:00"). Used for calendar export. */
  scheduledTime?: string;
  workoutType?: "easy" | "tempo" | "long" | "race" | "rest" | "cross";
}

export interface PlanWeek {
  weekNumber: number; // 1-based
  entries: PlannedRunEntry[];
  notes?: string;
}

export interface RunningPlan {
  id: string;
  name: string;
  /** Discriminator. Existing docs without this field default to "running". */
  planType?: "running";
  startDate: string; // ISO date (Monday-normalized)
  weeks: PlanWeek[];
  /** In-app source of truth for lifecycle. Derived at read boundary for legacy docs. */
  status: PlanStatus;
  /** ISO timestamp; set only when status === "completed" (Session B). */
  completedAt?: string;
  /** Legacy mirror of status === "active". Kept in sync for the iOS reader. */
  isActive: boolean;
  isBuiltInDefault?: boolean;
  /** Optional link to a race in users/{uid}/halfMarathonRaces */
  linkedRaceId?: string;
  /** Run-reduction + travel migration version, e.g. "reduced-travel-v1" */
  travelRevision?: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Workout category ────────────────────────────────────────────────────────

export type WorkoutCategory =
  | 'strength'      // Strength Training
  | 'orangetheory'  // Orange Theory
  | 'cycling'       // Cycling
  | 'pilates'       // Pilates
  | 'yoga'          // Yoga
  | 'hiit'          // HIIT

export const WORKOUT_CATEGORY_LABELS: Record<WorkoutCategory, string> = {
  strength: 'Strength Training',
  orangetheory: 'Orange Theory',
  cycling: 'Cycling',
  pilates: 'Pilates',
  yoga: 'Yoga',
  hiit: 'HIIT',
}

/** HealthKit activityType strings that match each category (raw, mixed-case). */
export const WORKOUT_CATEGORY_HK_TYPES: Record<WorkoutCategory, string[]> = {
  strength: [
    // camelCase HKWorkoutActivityType identifiers
    'traditionalStrengthTraining',
    'functionalStrengthTraining',
    'coreTraining',
    'strengthTraining',
    // snake_case variants (some export pipelines normalise to this form)
    'traditional_strength_training',
    'functional_strength_training',
    'core_training',
    'strength_training',
  ],
  orangetheory: [], // AutoMatch considers remaining non-runs after strict categories
  cycling: ['cycling', 'indoorCycling'],
  pilates: ['pilates', 'mindAndBody', 'mind_and_body'],
  yoga: ['yoga'],
  hiit: [
    'highIntensityIntervalTraining',
    'crossTraining',
    'workout',
    // snake_case variants — the form manual activities and the Workouts page use
    'high_intensity_interval_training',
    'cross_training',
  ],
}

// ─── Workout plan types (unified — includes former Pilates) ─────────────────

/**
 * An individual exercise within a workout session.
 * The `notes` field holds per-exercise instructions (e.g. "Pause at bottom").
 */
export interface PlanExercise {
  id: string;
  name: string;
  sets: number;
  reps: number;
  weight_lbs: number;
  notes?: string;
}

/**
 * A section header that can be placed between exercises to visually group
 * them (e.g. "Warm Up", "Superset 1").
 */
export interface PlanSection {
  id: string;
  kind: "section";
  title: string;
}

/**
 * Discriminated union for items in a workout day's exercise list.
 * An exercise item has `kind: "exercise"` (or no `kind` for legacy docs).
 * A section header has `kind: "section"`.
 */
export type ExerciseItem =
  | (PlanExercise & { kind: "exercise" })
  | PlanSection;

/**
 * Normalize a raw Firestore item into ExerciseItem. Existing documents
 * written before the discriminated-union migration lack a `kind` field —
 * they are treated as plain exercises.
 */
export function normalizeExerciseItem(raw: Record<string, unknown>): ExerciseItem {
  const kind = (raw.kind as string | undefined) ?? "exercise";
  if (kind === "section") {
    return {
      id: (raw.id as string) ?? "",
      kind: "section",
      title: (raw.title as string) ?? "",
    };
  }
  return {
    id: (raw.id as string) ?? "",
    kind: "exercise",
    name: (raw.name as string) ?? "",
    sets: (raw.sets as number) ?? 0,
    reps: (raw.reps as number) ?? 0,
    weight_lbs: (raw.weight_lbs as number) ?? 0,
    notes: raw.notes as string | undefined,
  };
}

/** Type guard: true when item is an exercise, false for section headers. */
export function isExerciseItem(item: ExerciseItem): item is PlanExercise & { kind: "exercise" } {
  return item.kind === "exercise" || !("kind" in item) || (item as unknown as Record<string, unknown>).kind === undefined;
}

/** Type guard: true when item is a section header. */
export function isSectionItem(item: ExerciseItem): item is PlanSection {
  return item.kind === "section";
}

/**
 * A single planned workout day.
 *
 * Two modes:
 *   1. Exercise-based (`exercises` non-empty) — strength / HIIT / OTF.
 *      Auto-matches against any non-running, non-yoga-like HealthKit workout.
 *   2. Duration-only (`exercises` empty AND `duration_mins` present) —
 *      what used to be the separate Pilates plan type. Auto-matches against
 *      yoga/pilates/mind-body/flexibility HealthKit workouts.
 */
export interface PlannedWorkoutEntry {
  id: string;
  weekIndex: number;
  weekday: number;     // 1=Mon … 7=Sun
  dayOfWeek: number;
  type: "rest" | "workout";
  label?: string;          // e.g. "Upper Body", "Reformer Pilates"
  notes?: string;
  exercises?: ExerciseItem[];
  /** Duration for duration-only sessions (e.g. pilates, yoga, cardio). */
  duration_mins?: number;
  /** Category used for category-aware auto-matching. Optional for backward compat. */
  category?: WorkoutCategory;
  completed?: boolean;
  completedAt?: string;
  /** Actual healthWorkouts document that automatically completed this session.
   * Written only by automatic matching; absent for manual and legacy completions. */
  matchedWorkoutId?: string;
}

export interface PlanWorkoutWeek {
  weekNumber: number;
  entries: PlannedWorkoutEntry[];
  notes?: string;
}

export interface WorkoutPlan {
  id: string;
  name: string;
  planType: "workout";
  startDate: string;
  weeks: PlanWorkoutWeek[];
  /** In-app source of truth for lifecycle. Derived at read boundary for legacy docs. */
  status: PlanStatus;
  /** ISO timestamp; set only when status === "completed" (Session B). */
  completedAt?: string;
  /** Legacy mirror of status === "active". Kept in sync for the iOS reader. */
  isActive: boolean;
  /** Optional link to a race in users/{uid}/races */
  raceId?: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Legacy: orphaned Pilates plans ─────────────────────────────────────────

/**
 * Old Pilates plan shape kept ONLY so we can detect and display an
 * "unsupported, please delete" message for any orphaned documents in
 * Firestore. No code path creates or edits these anymore.
 */
export interface LegacyPilatesPlan {
  id: string;
  name: string;
  planType: "pilates";
  startDate: string;
  weeks: Array<{ weekNumber: number; entries: unknown[]; notes?: string }>;
  /** In-app source of truth for lifecycle. Derived at read boundary for legacy docs. */
  status: PlanStatus;
  /** ISO timestamp; set only when status === "completed" (Session B). */
  completedAt?: string;
  /** Legacy mirror of status === "active". Kept in sync for the iOS reader. */
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// ─── Discriminated union ─────────────────────────────────────────────────────

export type Plan = RunningPlan | WorkoutPlan | LegacyPilatesPlan;

export type PlanType = "running" | "workout";

/** Type guards for narrowing the discriminated union. */
export function isRunningPlan(plan: Plan): plan is RunningPlan {
  return plan.planType === undefined || plan.planType === "running";
}

export function isWorkoutPlan(plan: Plan): plan is WorkoutPlan {
  return plan.planType === "workout";
}

export function isLegacyPilatesPlan(plan: Plan): plan is LegacyPilatesPlan {
  return plan.planType === "pilates";
}

/**
 * Partition plans by lifecycle status into active / draft / completed buckets,
 * preserving each plan's original order within its bucket. Used by the left-bar
 * status sub-grouping. Pure — no sorting beyond input order.
 */
export function groupPlansByStatus<T extends { status: PlanStatus }>(
  plans: T[]
): { active: T[]; draft: T[]; completed: T[] } {
  const active: T[] = [];
  const draft: T[] = [];
  const completed: T[] = [];
  for (const p of plans) {
    if (p.status === "active") active.push(p);
    else if (p.status === "completed") completed.push(p);
    else draft.push(p);
  }
  return { active, draft, completed };
}

/** True when the session should be treated as duration-only (ex-Pilates). */
export function isDurationOnlyEntry(entry: PlannedWorkoutEntry): boolean {
  const exerciseCount = (entry.exercises ?? []).filter(
    (e) => !("kind" in e) || e.kind === "exercise"
  ).length;
  return exerciseCount === 0 && entry.duration_mins != null;
}
