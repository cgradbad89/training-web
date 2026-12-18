"use client";

import React, { useEffect, useMemo } from "react";
import Link from "next/link";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
  Legend,
} from "recharts";
import { Dumbbell } from "lucide-react";

import { type HealthWorkout } from "@/types/healthWorkout";
import {
  isPilatesActivity,
  isStrengthLikeActivity,
} from "@/utils/workoutPlanMatching";
import { toLocalIsoDate, weekStart as getWeekStart } from "@/utils/dates";
import { activityWeekHref } from "@/utils/reporting/activityWeek";

// ─── Card / section helpers (mirror PersonalInsightsPage styling) ───────────

function Card({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`bg-card rounded-2xl shadow-sm border border-border p-5 ${className}`}
    >
      {children}
    </div>
  );
}

function SectionHeader({ title }: { title: string }) {
  return (
    <div className="flex items-center gap-2 mb-4">
      <Dumbbell size={18} className="text-primary" />
      <h2 className="text-lg font-bold text-textPrimary">{title}</h2>
    </div>
  );
}

// ─── Frequency chart data ───────────────────────────────────────────────────

interface FrequencyDatum {
  label: string;
  weekStart: number; // ms epoch — sort key
  workout: number;
  pilates: number;
  durationSeconds: number;
  durationCount: number;
}

function buildFrequencyData(workouts: HealthWorkout[]): FrequencyDatum[] {
  const today = new Date();

  // 8 weeks back, anchored on the Monday of the current week
  const buckets: FrequencyDatum[] = [];
  for (let i = 7; i >= 0; i--) {
    const ws = getWeekStart(today);
    ws.setDate(ws.getDate() - i * 7);
    buckets.push({
      label: ws.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      }),
      weekStart: ws.getTime(),
      workout: 0,
      pilates: 0,
      durationSeconds: 0,
      durationCount: 0,
    });
  }

  for (const w of workouts) {
    if (w.isRunLike || w.startDate > today) continue;
    const ws = getWeekStart(w.startDate).getTime();
    const bucket = buckets.find((b) => b.weekStart === ws);
    if (!bucket) continue;
    if (isPilatesActivity(w)) {
      bucket.pilates += 1;
    } else if (isStrengthLikeActivity(w)) {
      bucket.workout += 1;
    }
    if (Number.isFinite(w.durationSeconds) && w.durationSeconds >= 0) {
      bucket.durationSeconds += w.durationSeconds;
      bucket.durationCount += 1;
    }
  }
  return buckets;
}

function durationLabel(seconds: number) {
  if (seconds > 0 && seconds < 60) return "<1 min";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function FrequencyTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { value: number; dataKey: string }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const total = payload.reduce((s, p) => s + (p.value || 0), 0);
  return (
    <div className="bg-card border border-border rounded-lg px-3 py-2 shadow-md text-sm">
      <p className="font-medium text-textPrimary">Week of {label}</p>
      <p className="text-textSecondary">
        {total} workout{total !== 1 ? "s" : ""} this week
      </p>
    </div>
  );
}

export interface WorkoutTrendsSectionProps {
  workouts: HealthWorkout[];
  completeHistory?: boolean;
  activityReady?: boolean;
  onWeekNavigate?: (focusKey: string) => void;
  onWeekListReady?: () => void;
}

export function WorkoutTrendsSection({
  workouts, completeHistory = false, activityReady = true, onWeekNavigate, onWeekListReady,
}: WorkoutTrendsSectionProps) {
  const frequencyData = useMemo(() => buildFrequencyData(workouts), [workouts]);
  const recordedWeeks = frequencyData.filter((week) => week.workout > 0 || week.pilates > 0);
  const sessions = recordedWeeks.reduce((sum, w) => sum + w.workout + w.pilates, 0);
  const durationCount = recordedWeeks.reduce((sum, w) => sum + w.durationCount, 0);
  const seconds = recordedWeeks.reduce((sum, w) => sum + w.durationSeconds, 0);
  useEffect(() => { onWeekListReady?.(); }, [onWeekListReady, frequencyData, activityReady]);

  return (
    <>
      <SectionHeader title="Workout Trends" />

      {activityReady && sessions > 0 && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-textPrimary">Recorded duration</h3>
            <span className="text-xs text-textSecondary">8 weeks · Current week in progress</span>
          </div>
          <dl aria-label="Workout totals" className="my-3 grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-textSecondary">Duration</dt>
              <dd className="text-lg font-semibold tabular-nums">{durationCount ? durationLabel(seconds) : "Unavailable"}</dd>
            </div>
            <div><dt className="text-textSecondary">Sessions</dt>
              <dd className="text-lg font-semibold tabular-nums">{sessions}</dd>
            </div>
          </dl>
          <p className="mb-3 text-xs text-textSecondary">
            {durationCount} of {sessions} with recorded duration. {!completeHistory && "Based on loaded workout history."}
          </p>
          {durationCount > 0 && (
            <ResponsiveContainer width="100%" height={164}>
              <BarChart data={frequencyData.map(week => ({
                label: week.label,
                minutes: week.durationCount ? week.durationSeconds / 60 : null,
              }))} margin={{ top: 4, right: 8, bottom: 0, left: 8 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--color-border)" />
                <XAxis dataKey="label" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} width={52} unit=" min" />
                <Tooltip formatter={value => durationLabel(Number(value) * 60)} />
                <Bar dataKey="minutes" name="Recorded duration" fill="var(--color-chart-secondary)" radius={[5, 5, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </Card>
      )}

      {/* ── A. Workout Frequency ─────────────────────────────────── */}
      <Card>
        <h3 className="text-sm font-semibold text-textPrimary mb-3">
          Workout Frequency
        </h3>
        {!activityReady ? (
          <p className="text-sm text-textSecondary">Workout recordings or corrections are unavailable.</p>
        ) : recordedWeeks.length > 0 ? (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart
              data={frequencyData}
              margin={{ top: 4, right: 8, bottom: 0, left: 8 }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke="var(--color-border)"
              />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                width={52}
              />
              <Tooltip content={<FrequencyTooltip />} cursor={{ fill: "rgba(0,0,0,0.04)" }} />
              <Legend
                wrapperStyle={{ fontSize: 11 }}
                formatter={(v) => (v === "workout" ? "Workout" : "Pilates")}
              />
              <Bar
                dataKey="workout"
                stackId="a"
                fill="var(--color-chart-secondary)"
                radius={[0, 0, 0, 0]}
              />
              <Bar
                dataKey="pilates"
                stackId="a"
                fill="var(--color-chart-teal)"
                radius={[6, 6, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <p className="text-sm text-textSecondary text-center py-6">
            {completeHistory ? "No non-running workouts logged in the last 8 weeks." : "No workouts in the loaded history for these weeks."}
          </p>
        )}
      </Card>

      {activityReady && recordedWeeks.length > 0 && (
        <Card>
          <h3 className="mb-2 text-sm font-semibold text-textPrimary">Recorded weeks</h3>
          {!completeHistory && <p className="text-xs text-textSecondary">Based on loaded workout history.</p>}
          <ul className="divide-y divide-border">
            {[...recordedWeeks].reverse().map((week) => {
              const date = new Date(week.weekStart);
              const focusKey = `insight-workouts:${toLocalIsoDate(date)}`;
              const total = week.workout + week.pilates;
              return (
                <li key={week.weekStart} className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2 text-sm">
                  <Link href={activityWeekHref("/workouts", date)} prefetch={false}
                    data-activity-return={focusKey} onNavigate={() => onWeekNavigate?.(focusKey)}
                    className="font-medium text-primary hover:underline">Week of {week.label}</Link>
                  <span className="text-textSecondary">
                    {total} {total === 1 ? "workout" : "workouts"} · {week.durationCount > 0
                      ? `${durationLabel(week.durationSeconds)} recorded (${week.durationCount}/${total})` : "duration unavailable"}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <Card>
        <h3 className="mb-2 text-sm font-semibold text-textPrimary">Performed strength trends</h3>
        <p className="text-sm text-textSecondary">Weight progression and workout volume are unavailable without verified performed sets, reps, and weights.</p>
      </Card>
    </>
  );
}
