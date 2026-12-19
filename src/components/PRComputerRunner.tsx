'use client'

import { guardedDerived,guardedWrites } from "@/services/workoutDerivedClient";
import { useLayoutEffect, useMemo, useRef } from 'react'
import { writeBatch, doc } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { useAuth } from '@/hooks/useAuth'
import { useAppData } from '@/contexts/AppDataContext'
import { fetchHealthWorkouts } from '@/services/healthWorkouts'
import { computeAllPRs, buildPRBadgeMap } from '@/utils/prComputation'
import { stableRevision } from '@/utils/aggregatedStats'
import { selectEffectiveWorkouts } from '@/utils/selectActiveWorkouts'
import { selectRuns } from '@/utils/runSelection'

const PR_THROTTLE_MS = 24 * 60 * 60 * 1000

function scheduleWhenIdle(callback: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(callback, { timeout: 5000 })
    return () => window.cancelIdleCallback(id)
  }
  const id = window.setTimeout(callback, 1500)
  return () => window.clearTimeout(id)
}

export default function PRComputerRunner() {
  const { user, sessionEpoch, isSessionCurrent } = useAuth()
  const {
    workouts, overrides, workoutsResolution, overridesResolution,
    workoutsHistoryComplete, trainingActivated, workoutsMutationVersion,
  } = useAppData()
  const uid = user?.uid
  const lastMutationVersion = useRef(workoutsMutationVersion)
  const pendingWrite = useRef<Promise<void> | null>(null)
  const committedBadges = useRef(new Map<string, string[]>())
  const revision = useMemo(() => stableRevision({
    workouts: workouts.map(w => [w.workoutId, w.isRunLike, w.distanceMiles, w.durationSeconds]),
    overrides: Object.fromEntries(Object.entries(overrides ?? {}).map(([id, value]) => [
      id, [value.isExcluded, value.distanceMilesOverride, value.durationSecondsOverride],
    ])),
    workoutsHistoryComplete,
  }), [workouts, overrides, workoutsHistoryComplete])

  useLayoutEffect(() => {
    if (!uid || !trainingActivated || workoutsResolution !== 'success' || overridesResolution !== 'success') return

    const throttleKey = `pr_last_computed:${uid}`
    const manualChange = lastMutationVersion.current !== workoutsMutationVersion
    lastMutationVersion.current = workoutsMutationVersion
    try {
      const last = window.localStorage.getItem(throttleKey)
      if (last && !manualChange) {
        const [previousRevision, timestamp] = last.split(':')
        if (previousRevision === revision && Date.now() - Number(timestamp) < PR_THROTTLE_MS) return
      }
    } catch {
      // PR badges can still be reconciled without localStorage.
    }

    let cancelled = false
    const isCurrent = () => !cancelled && (!isSessionCurrent || isSessionCurrent(sessionEpoch))

    async function run() {
      try {
        if (!uid || !isCurrent()) return
        const source = workoutsHistoryComplete ? workouts : await fetchHealthWorkouts(uid, { serverOnly: true })
        if (pendingWrite.current) await pendingWrite.current.catch(() => undefined)
        if (!isCurrent()) return
        const winners = buildPRBadgeMap(computeAllPRs(selectRuns(selectEffectiveWorkouts(source, overrides))))
        const batch = writeBatch(db)
        const changed = new Map<string, string[]>()

        // Compare every source row so excluded and displaced holders lose old badges.
        for (const workout of source) {
          if(workout.sourceProvider==="garmin")continue;
          const key = `${uid}/${workout.workoutId}`
          const stored = workout.prBadges ?? []
          const committed = committedBadges.current.get(key)
          if (committed && [...stored].sort().join('|') === [...committed].sort().join('|')) {
            committedBadges.current.delete(key)
          }
          const before = committed ?? stored
          const after = winners.get(workout.workoutId) ?? []
          if ([...before].sort().join('|') === [...after].sort().join('|')) continue
          if(guardedWrites()){
            if(!isCurrent())return;
            await guardedDerived(uid,workout.workoutId,"badges",{prBadges:after});
            committedBadges.current.set(key,after);
            continue;
          }
          batch.update(doc(db, 'users', uid, 'healthWorkouts', workout.workoutId), { prBadges: after })
          changed.set(key, after)
        }
        if (changed.size) {
          const write = batch.commit().then(() => {
            for (const [key, badges] of changed) committedBadges.current.set(key, badges)
          })
          pendingWrite.current = write
          try {
            await write
          } finally {
            if (pendingWrite.current === write) pendingWrite.current = null
          }
        }

        if (isCurrent()) window.localStorage.setItem(throttleKey, `${revision}:${Date.now()}`)
      } catch (err) {
        console.error('[PRComputerRunner] error:', err)
      }
    }

    const cancelIdle = scheduleWhenIdle(() => void run())
    return () => {
      cancelled = true
      cancelIdle()
    }
  }, [uid, revision, workouts, overrides, workoutsHistoryComplete, workoutsResolution,
      overridesResolution, trainingActivated, workoutsMutationVersion, sessionEpoch, isSessionCurrent])

  return null
}
