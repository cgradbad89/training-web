"use client";

import React, { useState, useEffect, useCallback, useId } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, CheckCircle, Circle, ChevronLeft, ChevronRight, Play } from "lucide-react";

import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { fetchPlan, mutatePlanInTransaction } from "@/services/plans";
import {
  type WorkoutPlan,
  type PlannedWorkoutEntry,
  type PlanExercise,
  type ExerciseItem,
  isWorkoutPlan,
  isDurationOnlyEntry,
  isExerciseItem,
  isSectionItem,
} from "@/types/plan";
import { applySessionCompletion } from "@/utils/workoutPlanCompletion";

// ─── Helpers ────────────────────────────────────────────────────────────────

function dayDate(startDate: string, weekIndex: number, weekday: number): Date {
  const [year, month, day] = startDate.split("-").map(Number);
  const start = new Date(year, month - 1, day);
  const offset = weekIndex * 7 + (weekday - 1);
  const d = new Date(start);
  d.setDate(start.getDate() + offset);
  return d;
}

const DAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// ─── Set logging state ──────────────────────────────────────────────────────

interface SetLog {
  reps: number;
  weight: number;
  done: boolean;
}

interface ExerciseLog {
  exerciseId: string;
  sets: SetLog[];
}

function initLogs(exercises: PlanExercise[]): ExerciseLog[] {
  return exercises.map((ex) => ({
    exerciseId: ex.id,
    sets: Array.from({ length: ex.sets }, () => ({
      reps: ex.reps,
      weight: ex.weight_lbs,
      done: false,
    })),
  }));
}

// ─── Page ───────────────────────────────────────────────────────────────────

export default function WorkoutDetailPage() {
  const params = useParams();
  const requestedEntryId = useSearchParams()?.get("entry") ?? null;
  const router = useRouter();
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const { refreshPlans } = useAppData();

  const planId = params.planId as string;
  const weekIndex = parseInt(params.weekIndex as string, 10);
  const weekday = parseInt(params.weekday as string, 10);
  // Optional catch-all segment: undefined when the URL has no extra
  // segments (existing /workout/abc/0/3 links), or [N] when /workout/abc/0/3/N.
  // Fall back to 0 so the route remains backward compatible.
  const rawSessionIndex = params.sessionIndex;
  const sessionIndex = (() => {
    const seg = Array.isArray(rawSessionIndex) ? rawSessionIndex[0] : rawSessionIndex;
    if (typeof seg !== "string") return 0;
    const n = parseInt(seg, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  })();

  const [plan, setPlan] = useState<WorkoutPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  // Start Workout mode
  const [activeMode, setActiveMode] = useState(false);
  const [currentExIdx, setCurrentExIdx] = useState(0);
  const [indexOpen, setIndexOpen] = useState(false);
  const exerciseIndexId = useId();
  const [logs, setLogs] = useState<ExerciseLog[]>([]);
  const pendingFinish = React.useRef(false);
  const [finishing, setFinishing] = useState(false);
  const [finished, setFinished] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  useEffect(() => {
    if (!uid || !planId) return;
    setLoading(true);
    fetchPlan(uid, planId)
      .then((p) => {
        if (!p || !isWorkoutPlan(p)) {
          setNotFound(true);
          return;
        }
        setPlan(p);
      })
      .catch(() => setNotFound(true))
      .finally(() => setLoading(false));
  }, [uid, planId]);

  // Derive session — pick the Nth workout entry on this weekday.
  // Multi-session days are now possible, so resolve via filter+index.
  // If sessionIndex is out of bounds, fall back to the first session
  // (matches the documented backward-compat default of 0).
  const sessionsOnDay = (() => {
    if (!plan) return [];
    const week = plan.weeks[weekIndex];
    if (!week) return [];
    return week.entries.filter(
      (e) => e.weekday === weekday && e.type === "workout"
    );
  })();
  const session: PlannedWorkoutEntry | null = requestedEntryId === null
    ? sessionsOnDay[sessionIndex] ?? sessionsOnDay[0] ?? null
    : sessionsOnDay.find((entry) => entry.id === requestedEntryId) ?? null;

  // All items in the session (exercises + section headers).
  // Normalize legacy items that lack the `kind` discriminator.
  const allItems: ExerciseItem[] = (session?.exercises ?? []).map((raw) => {
    if ("kind" in raw && raw.kind != null) return raw;
    // Legacy exercise without kind — safe to cast after adding discriminator
    const legacy = raw as unknown as Record<string, unknown>;
    return {
      id: (legacy.id as string) ?? "",
      kind: "exercise" as const,
      name: (legacy.name as string) ?? "",
      sets: (legacy.sets as number) ?? 0,
      reps: (legacy.reps as number) ?? 0,
      weight_lbs: (legacy.weight_lbs as number) ?? 0,
      notes: legacy.notes as string | undefined,
    };
  });
  // Only actual exercises (for Start Workout mode navigation + counting)
  const exercises = allItems.filter(isExerciseItem) as (PlanExercise & { kind: "exercise" })[];
  const isDuration = session ? isDurationOnlyEntry(session) : false;
  const sessionDate = plan
    ? dayDate(plan.startDate, weekIndex, weekday)
    : null;

  // Build a map of exerciseId → section title for Start Workout subtitle
  const sectionForExercise = (() => {
    const map = new Map<string, string>();
    let currentSection = "";
    for (const item of allItems) {
      if (isSectionItem(item)) {
        currentSection = item.title;
      } else if (isExerciseItem(item)) {
        if (currentSection) map.set(item.id, currentSection);
      }
    }
    return map;
  })();

  // Start workout handler
  const handleStartWorkout = useCallback(() => {
    if (exercises.length === 0) return;
    setLogs(initLogs(exercises));
    setCurrentExIdx(0);
    setIndexOpen(false);
    setActiveMode(true);
  }, [exercises]);

  // Update a single set log
  function updateSetLog(
    exIdx: number,
    setIdx: number,
    patch: Partial<SetLog>
  ) {
    setLogs((prev) =>
      prev.map((exLog, i) =>
        i === exIdx
          ? {
              ...exLog,
              sets: exLog.sets.map((s, j) =>
                j === setIdx ? { ...s, ...patch } : s
              ),
            }
          : exLog
      )
    );
  }

  // Finish workout — mark completed in Firestore
  async function handleFinish() {
    if (!uid || !plan || !session || pendingFinish.current || finished) return;
    pendingFinish.current = true;
    setFinishing(true);
    setFinishError(null);
    try {
      const completedAt = new Date().toISOString();
      const result = await mutatePlanInTransaction(uid, plan.id, latest =>
        isWorkoutPlan(latest) ? applySessionCompletion(latest, weekIndex, session.id, completedAt) : null);
      if (result.status !== "saved" || !isWorkoutPlan(result.plan)) {
        setFinishError("This session is no longer in your plan, so it was not marked complete.");
        return;
      }
      const saved = result.plan.weeks[weekIndex].entries.find(e => e.id === session.id);
      // Only the completion mark goes on screen: a reordered newer plan could swap the session shown.
      setPlan(applySessionCompletion(plan, weekIndex, session.id, saved?.completedAt ?? completedAt));
      void Promise.resolve(refreshPlans({ afterMutation: true })).catch(() => undefined);
      setFinished(true);
      setTimeout(() => router.back(), 2000);
    } catch (err) {
      console.error("[WorkoutDetail] finish failed:", err);
      setFinishError("Could not finish updating this session. Try again.");
    } finally {
      pendingFinish.current = false;
      setFinishing(false);
    }
  }

  // ── Loading / not-found ─────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (notFound || !plan || !session) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <p className="text-textSecondary">Workout not found</p>
        <button
          onClick={() => router.back()}
          className="text-primary text-sm font-medium"
        >
          Go back
        </button>
      </div>
    );
  }

  // ── Finished state ──────────────────────────────────────────────────────

  if (finished) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-4">
        <CheckCircle className="w-12 h-12 text-success" />
        <p className="text-lg font-bold text-textPrimary">Workout complete!</p>
        <button
          onClick={() => router.back()}
          className="text-sm text-primary font-medium hover:underline"
        >
          Back to Plan
        </button>
      </div>
    );
  }

  // ── Start Workout mode ──────────────────────────────────────────────────

  if (activeMode && exercises.length > 0) {
    const ex = exercises[currentExIdx];
    const exLog = logs[currentExIdx];
    const isLast = currentExIdx === exercises.length - 1;
    const isFirst = currentExIdx === 0;
    const allSetsDone = exLog?.sets.every((s) => s.done) ?? false;

    return (
      <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-3">
        <header>
          <h1 className="text-lg font-bold text-textPrimary">{session.label || plan.name}</h1>
          <p className="text-sm text-textSecondary">{session.label && plan.name + " · "}Week {weekIndex + 1}{sessionDate && ` · ${DAY_NAMES[weekday]}, ${sessionDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`}</p>
          {session.notes && <p className="mt-2 text-sm text-textSecondary">{session.notes}</p>}
        </header>
        {/* Progress */}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setActiveMode(false);
              setCurrentExIdx(0);
            }}
            aria-label="Exit follow-along"
            className="flex min-h-11 items-center gap-1 rounded-xl border border-border bg-card px-3 text-sm font-semibold text-textPrimary hover:bg-surface"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden /> Exit
          </button>
          <span className="text-sm text-textSecondary font-semibold tabular-nums" aria-live="polite">
            Exercise {currentExIdx + 1} of {exercises.length}
          </span>
        </div>

        {/* Progress bar */}
        <div className="h-1.5 bg-surface rounded-full overflow-hidden border border-border">
          {/* TODO: review for dark mode — bg-purple-500 is workout plan brand accent color */}
          <div
            className="h-full bg-purple-500 rounded-full transition-all duration-300"
            style={{
              width: `${((currentExIdx + (allSetsDone ? 1 : 0.5)) / exercises.length) * 100}%`,
            }}
          />
        </div>

        <div className="grid min-w-0 flex-1 content-start gap-4 md:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
          <nav aria-label="Exercise index" className="self-start rounded-2xl border border-border bg-card p-2 md:p-3">
            <button type="button" aria-expanded={indexOpen} aria-controls={exerciseIndexId}
              onClick={() => setIndexOpen((shown) => !shown)}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-sm font-semibold text-textPrimary md:hidden">
              Exercise list
              <ChevronRight aria-hidden="true" className={indexOpen ? "size-4 rotate-90" : "size-4"} />
            </button>
            <h2 className="hidden px-2 pb-1 text-sm font-semibold text-textPrimary md:block">Exercise list</h2>
            <ol id={exerciseIndexId} className={indexOpen ? "grid gap-1" : "hidden gap-1 md:grid"}>
              {exercises.map((exercise, index) => (
                <li key={exercise.id}>
                  <button type="button" aria-current={index === currentExIdx ? "step" : undefined}
                    onClick={() => setCurrentExIdx(index)}
                    className="flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2 py-2 text-left text-sm text-textPrimary hover:bg-surface aria-[current=step]:bg-primary/10 aria-[current=step]:text-primary">
                    <span className="min-w-0">
                      {sectionForExercise.get(exercise.id) && (
                        <span className="block text-xs text-textSecondary">{sectionForExercise.get(exercise.id)}</span>
                      )}
                      <span className="block wrap-break-word font-medium">{exercise.name}</span>
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-textSecondary">
                      <span className="sr-only">Sets completed </span>
                      {logs[index]?.sets.filter((set) => set.done).length ?? 0}/{exercise.sets}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>

          <div className="flex min-w-0 flex-col gap-5 rounded-2xl border border-border bg-card p-4 sm:p-6">
            <div>
              {sectionForExercise.has(ex.id) && (
                <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-1">
                  {sectionForExercise.get(ex.id)}
                </p>
              )}
              <h2 className="text-xl font-bold text-textPrimary">{ex.name}</h2>
              <p className="mt-2 inline-flex flex-wrap items-center gap-x-1 rounded-lg bg-surface px-2 py-1 text-sm text-textPrimary">
                Prescribed: {ex.sets} sets × {ex.reps} reps
                {ex.weight_lbs > 0 && ` @ ${ex.weight_lbs} lbs`}
              </p>
              {ex.notes?.trim() && (
                <p className="text-xs text-textSecondary italic mt-1">
                  {ex.notes}
                </p>
              )}
            </div>

            <div>
              <h3 className="font-semibold text-textPrimary">Actual sets</h3>
              <p className="mt-1 rounded-lg border border-border bg-surface px-3 py-2 text-xs leading-5 text-textSecondary">Set entries are for this follow-along session only. Finish Workout records session completion. Sets are not saved, and are never filled in from Garmin or Apple recordings.</p>
            </div>
            {/* Set rows */}
            <div className="flex flex-col gap-2">
              {exLog?.sets.map((setLog, setIdx) => (
                <div
                  key={setIdx}
                  role="group"
                  aria-label={"Set " + (setIdx + 1)}
                  className={`grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 p-2 rounded-xl border transition-colors sm:flex sm:gap-3 sm:p-3 ${
                    setLog.done
                      ? "bg-success/5 border-success/20"
                      : "bg-surface border-border"
                  }`}
                >
                  <button
                    type="button"
                    aria-label={"Set " + (setIdx + 1) + " complete"}
                    aria-pressed={setLog.done}
                    onClick={() =>
                      updateSetLog(currentExIdx, setIdx, {
                        done: !setLog.done,
                      })
                    }
                    className="grid size-11 shrink-0 place-items-center rounded-lg"
                  >
                    {setLog.done ? (
                      <CheckCircle className="w-5 h-5 text-success" />
                    ) : (
                      <Circle className="w-5 h-5 text-border" />
                    )}
                  </button>
                  <span className="text-sm font-semibold text-textPrimary w-12 shrink-0">
                    Set {setIdx + 1}
                  </span>
                  <div className="col-span-2 grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,5rem)_auto_minmax(0,6rem)_auto] sm:justify-start">
                    <input
                      type="number"
                      aria-label={`Set ${setIdx + 1} reps`}
                      value={setLog.reps}
                      onChange={(e) =>
                        updateSetLog(currentExIdx, setIdx, {
                          reps: parseInt(e.target.value, 10) || 0,
                        })
                      }
                      className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-card px-1 text-center text-sm text-textPrimary"
                      min={0}
                    />
                    <span className="text-xs text-textSecondary">reps</span>
                    <input
                      type="number"
                      aria-label={`Set ${setIdx + 1} weight in pounds`}
                      value={setLog.weight}
                      onChange={(e) =>
                        updateSetLog(currentExIdx, setIdx, {
                          weight: parseFloat(e.target.value) || 0,
                        })
                      }
                      className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-card px-1 text-center text-sm text-textPrimary"
                      min={0}
                      step={2.5}
                    />
                    <span className="text-xs text-textSecondary">lbs</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {finishError && <p className="text-sm text-danger">Completion not saved. Retry with Finish Workout.</p>}
        {finishError && <p role="alert" className="text-sm text-danger">{finishError}</p>}
        {/* Navigation (static: a sticky bar would sit under the fixed mobile tab bar) */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setCurrentExIdx((i) => i - 1)}
            disabled={isFirst}
            className="flex min-h-11 items-center gap-1 px-4 text-sm border border-border rounded-xl text-textPrimary hover:bg-surface disabled:opacity-30"
          >
            <ChevronLeft className="w-4 h-4" />
            Previous
          </button>

          {isLast ? (
            <button
              type="button"
              onClick={handleFinish}
              disabled={finishing}
              className="min-h-11 px-6 text-sm font-semibold text-[color:var(--tw-card)] bg-[color:var(--color-success-ink-raw)] rounded-xl hover:bg-[color:var(--color-success-ink-raw)]/90 disabled:opacity-50"
            >
              {finishing ? "Saving…" : "Finish Workout"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setCurrentExIdx((i) => i + 1)}
              className="flex min-h-11 items-center gap-1 px-5 text-sm font-semibold text-white bg-primary rounded-xl hover:bg-primary/90"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    );
  }

  // ── Full view (default) ─────────────────────────────────────────────────

  const dateLabel = sessionDate
    ? `${DAY_NAMES[weekday]}, ${sessionDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · Week ${weekIndex + 1}`
    : null;

  return (
    <div className="max-w-2xl mx-auto p-4 lg:p-6 flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          aria-label="Back"
          onClick={() => router.back()}
          className="grid size-11 place-items-center rounded-xl border border-border hover:bg-surface transition-colors text-textSecondary"
        >
          <ArrowLeft size={20} />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-lg font-bold text-textPrimary [overflow-wrap:anywhere]">
            {plan.name}
            {session.label && ` · ${session.label}`}
          </h1>
          {dateLabel && (
            <p className="text-sm text-textSecondary">{dateLabel}</p>
          )}
        </div>
        {!isDuration && exercises.length > 0 && !session.completed && (
          <button
            type="button"
            onClick={handleStartWorkout}
            className="flex min-h-11 items-center justify-center gap-2 px-4 bg-primary text-white text-sm font-semibold rounded-xl hover:bg-primary/90 shrink-0 max-sm:w-full"
          >
            <Play className="w-4 h-4" />
            Start Workout
          </button>
        )}
      </div>

      {/* Completed badge */}
      {session.completed && (
        <div className="flex items-center gap-2 text-success bg-success/10 px-4 py-2 rounded-xl">
          <CheckCircle className="w-5 h-5" />
          <span className="text-sm font-medium">
            Completed
            {session.completedAt &&
              ` · ${new Date(session.completedAt).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
              })} at ${new Date(session.completedAt).toLocaleTimeString("en-US", {
                hour: "numeric",
                minute: "2-digit",
              })}`}
          </span>
        </div>
      )}

      {/* Duration-only session */}
      {isDuration && (
        <div className="bg-card rounded-2xl border border-border p-5">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-textPrimary">
              {session.label ?? "Session"}
            </span>
            {session.duration_mins != null && (
              <span className="text-sm text-textSecondary">
                · {session.duration_mins} min
              </span>
            )}
          </div>
          {session.notes && (
            <p className="text-sm text-textSecondary mt-3">{session.notes}</p>
          )}
        </div>
      )}

      {/* Exercise list (with section headers + per-exercise notes) */}
      {!isDuration && allItems.length > 0 && (() => {
        let exNum = 0;
        return (
          <section aria-labelledby="planned-exercises" className="bg-card rounded-2xl border border-border divide-y divide-border">
            <div className="px-4 py-3">
              <h2 id="planned-exercises" className="font-semibold text-textPrimary">Planned exercises</h2>
              <p className="text-xs text-textSecondary">From this plan. Start Workout to log sets for this visit; set entries are not saved.</p>
            </div>
            {allItems.map((item) => {
              if (isSectionItem(item)) {
                return (
                  // Section header (neutral surface tones work in light and dark)
                  <div
                    key={item.id}
                    className="px-4 py-2.5 bg-surface"
                  >
                    <p className="text-xs font-bold text-textSecondary uppercase tracking-wide">
                      {item.title}
                    </p>
                  </div>
                );
              }
              if (isExerciseItem(item)) {
                exNum += 1;
                return (
                  <div key={item.id} className="p-4">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-bold text-textSecondary w-6 shrink-0 text-center">
                        {exNum}
                      </span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-textPrimary">
                          {item.name}
                        </p>
                        <p className="text-xs text-textSecondary mt-0.5 tabular-nums">
                          {item.sets} × {item.reps}
                          {item.weight_lbs > 0 && ` @ ${item.weight_lbs} lbs`}
                        </p>
                        {item.notes?.trim() && (
                          <p className="text-xs text-textSecondary italic mt-1">
                            {item.notes}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                );
              }
              return null;
            })}
          </section>
        );
      })()}

      {/* Exercise-based but empty */}
      {!isDuration && exercises.length === 0 && (
        <div className="bg-card rounded-2xl border border-border p-5 text-center">
          <p className="text-sm text-textSecondary">
            No exercises added to this session yet.
          </p>
        </div>
      )}

      {/* Session notes */}
      {session.notes && !isDuration && (
        <div className="bg-card rounded-2xl border border-border p-5">
          <h3 className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-2">
            Notes
          </h3>
          <p className="text-sm text-textPrimary whitespace-pre-wrap">
            {session.notes}
          </p>
        </div>
      )}
    </div>
  );
}
