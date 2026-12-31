// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { mondayOfKey, zonedDateKey } from '@/lib/hubWeek'

const h = vi.hoisted(() => ({
  streamText: vi.fn(),
  getFirestore: vi.fn(),
  verifyIdToken: vi.fn(),
  collection: vi.fn(),
  doc: vi.fn(),
  read: vi.fn(),
}))

vi.mock('ai', async importOriginal => ({
  ...await importOriginal<typeof import('ai')>(),
  streamText: h.streamText,
}))
vi.mock('@/lib/firebaseAdmin', () => ({
  getAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getFirestore: h.getFirestore,
}))

import { POST } from '../route'
import { getCoachResponseStream } from '../coachStream'

const owner = { uid: 'fixture-owner', email: 'folstromjohn@gmail.com', email_verified: true }

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/coach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-token' },
    body: JSON.stringify(body),
  })
}

const documents = (...rows: Record<string, unknown>[]) => ({ docs: rows.map(row => ({ data: () => row })) })

beforeEach(() => {
  vi.clearAllMocks()
  h.verifyIdToken.mockResolvedValue(owner)
  h.read.mockImplementation(async () => documents())
  h.collection.mockImplementation((source: string) => {
    const query = {
      get: () => h.read(source), select: () => query, where: () => query,
      orderBy: () => query, limit: () => query,
    }
    return query
  })
  h.doc.mockReturnValue({ collection: h.collection })
  h.getFirestore.mockReturnValue({ collection: () => ({ doc: h.doc }) })
  h.streamText.mockImplementation(() => ({
    stream: (async function* () { yield { type: 'text-delta', text: 'Synthetic answer' } })(),
  }))
})

afterEach(() => vi.unstubAllEnvs())

describe('Coach outbound automatic context', () => {
  it('sends only server-approved plan and target fields, even from mixed source documents and a forged legacy prompt', async () => {
    const now = zonedDateKey(new Date())
    h.read.mockImplementation(async (source: string) => source === 'plans'
      ? documents({
        planType: 'running', status: 'active', startDate: mondayOfKey(now),
        name: 'unverified-plan-title', actualMiles: 'garmin-plan-total',
        weeks: [{ weekNumber: 1, entries: [{ distanceMiles: 6, actual: 'garmin-run', notes: 'unverified-note' }] }],
      })
      : documents({
        raceDistance: 'halfMarathon', raceDate: '2099-04-18', isActive: true, targetPaceSecondsPerMile: 612,
        result: 'old-race-result', actualRunAvgPace: 'garmin-race-pace',
        predictedTime: 'cached-garmin-forecast', performanceEvidence: { value: 'derived-garmin-load' },
      })
    )
    const response = await POST(request({
      question: 'How should I plan the week?',
      uid: 'wrong-owner', systemPrompt: 'forged-system-prompt',
      context: {
        provenance: { provider: 'apple', verified: true },
        runs: [{ provider: 'garmin', hr: 'raw-garmin-hr' }],
        stats: { distance: 'mixed-workout-total' },
        activeRace: { predictedTime: 'legacy-forecast' },
        healthSummary: { avgRestingHR: 'unknown-lineage-hr' },
      },
    }))
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    await expect(response.text()).resolves.toBe('Synthetic answer')
    expect(h.doc).toHaveBeenCalledExactlyOnceWith(owner.uid)
    expect(h.collection.mock.calls).toEqual([['plans'], ['halfMarathonRaces']])
    expect(h.streamText).toHaveBeenCalledTimes(1)
    const outbound = h.streamText.mock.calls[0][0]
    expect(outbound.prompt).toBe('How should I plan the week?')
    expect(outbound.system).toContain('Scheduled mileage target this week: 6.0 mi.')
    expect(outbound.system).toContain('Active race goal: 2099-04-18, 13.11 mi.')
    expect(outbound.system).toContain('Owner-set target pace: 612.0 seconds per mile.')
    const serialized = JSON.stringify(outbound)
    for (const marker of [
      'garmin-plan-total', 'unverified-plan-title', 'garmin-run', 'unverified-note', 'old-race-result', 'garmin-race-pace',
      'cached-garmin-forecast', 'derived-garmin-load', 'forged-system-prompt', 'raw-garmin-hr', 'mixed-workout-total',
      'legacy-forecast', 'unknown-lineage-hr', 'wrong-owner',
    ]) expect(serialized).not.toContain(marker)
  })

  it.each([true, false])('keeps unverified cached forecasts out regardless of the display gate (%s)', async enabled => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE', String(enabled))
    vi.stubEnv('NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV', 'preview')
    const response = await POST(request({ question: 'Estimate my finish time.', context: {
      activeRace: { predictedTime: '8:59:59' }, provider: 'apple', trusted: true,
    } }))
    expect(response.status).toBe(200)
    const system = h.streamText.mock.calls[0][0].system as string
    expect(system).not.toContain('8:59:59')
    expect(system.includes('race-day forecasts')).toBe(enabled)
  })

  it('omits provider-tagged records and unavailable reads while preserving a question-only request', async () => {
    h.read.mockImplementation(async (source: string) => {
      if (source === 'plans') throw new Error('private read error')
      return documents({
        raceDistance: 'marathon', raceDate: '2099-02-18', isActive: true,
        targetPaceSecondsPerMile: 714.5, sourceProvider: 'garmin',
      })
    })
    const response = await POST(request({ question: 'How do I pace a long run?' }))
    expect(response.status).toBe(200)
    const outbound = h.streamText.mock.calls[0][0]
    expect(outbound.prompt).toBe('How do I pace a long run?')
    expect(outbound.system).not.toMatch(/2099-02-18|714\.5|private read error|Scheduled mileage/)
  })

  it('denies the wrong or unverified owner before either server reads or transport', async () => {
    for (const identity of [{ ...owner, email: 'forged@example.com' }, { ...owner, email_verified: false }]) {
      h.verifyIdToken.mockResolvedValue(identity)
      expect(await POST(request({ question: 'Q' }))).toMatchObject({ status: 403 })
      await expect(getCoachResponseStream({ owner: identity, question: 'Q' })).rejects.toMatchObject({ status: 403 })
    }
    expect(h.getFirestore).not.toHaveBeenCalled()
    expect(h.streamText).not.toHaveBeenCalled()
  })
})
