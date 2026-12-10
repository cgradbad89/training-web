// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  pathname: '/coach',
  query: '',
  uid: 'fixture-owner',
  sessionEpoch: 1,
  current: true,
  getIdToken: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => h.pathname,
  useSearchParams: () => new URLSearchParams(h.query),
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: h.uid ? { uid: h.uid } : null,
    sessionEpoch: h.sessionEpoch,
    isSessionCurrent: (epoch: number) => h.current && epoch === h.sessionEpoch,
  }),
}))
vi.mock('firebase/auth', () => ({
  getAuth: () => ({ currentUser: h.uid ? { uid: h.uid, getIdToken: h.getIdToken } : null }),
}))

import CoachPage from '../page'

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root

async function mount() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await rerender()
}

async function rerender() {
  await act(async () => { root.render(<CoachPage />) })
}

async function click(label: string) {
  const button = [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  if (!button) throw new Error(`Missing button: ${label}`)
  await act(async () => button.click())
}


beforeEach(() => {
  h.pathname = '/coach'
  h.query = ''
  h.uid = 'fixture-owner'
  h.sessionEpoch = 1
  h.current = true
  h.getIdToken.mockReset().mockResolvedValue('fixture-token')
  h.fetch.mockReset().mockImplementation(async () => new Response('Start with an easy run.'))
  vi.stubGlobal('fetch', h.fetch)
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  vi.unstubAllGlobals()
})

describe('Coach question-only client', () => {
  it('sends an ordinary question and renders the existing streamed response', async () => {
    await mount()
    expect(container.querySelector('select')).toBeNull()
    await click('How can I improve my long run performance?')

    await vi.waitFor(() => expect(container.textContent).toContain('Start with an easy run.'))
    expect(h.fetch).toHaveBeenCalledExactlyOnceWith('/api/coach', expect.objectContaining({
      body: '{"question":"How can I improve my long run performance?"}',
      headers: expect.objectContaining({ Authorization: 'Bearer fixture-token' }),
    }))
  })

  it('shows an inbound suggestion without automatically sending URL-supplied text', async () => {
    h.query = 'q=How%20should%20I%20pace%20my%20easy%20runs%3F'
    await mount()
    expect(container.querySelector('textarea')?.value).toBe('How should I pace my easy runs?')
    expect(h.fetch).not.toHaveBeenCalled()
    await click('Ask')
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1))
  })

  it('cancels an in-flight question when Coach is retained under a different pathname', async () => {
    h.fetch.mockImplementation(() => new Promise(() => undefined))
    await mount()
    await click('How can I improve my long run performance?')
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1))
    const signal = h.fetch.mock.calls[0][1].signal as AbortSignal
    h.pathname = '/dashboard'
    await rerender()
    expect(signal.aborted).toBe(true)
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('does not dispatch after synchronous invalidation while asking for a token', async () => {
    let resolveToken: (token: string) => void = () => undefined
    h.getIdToken.mockImplementation(() => new Promise<string>(resolve => { resolveToken = resolve }))
    await mount()
    await click('How can I improve my long run performance?')
    await vi.waitFor(() => expect(h.getIdToken).toHaveBeenCalled())
    h.current = false
    h.sessionEpoch++
    await act(async () => { resolveToken('retired-token') })
    await rerender()
    expect(h.fetch).not.toHaveBeenCalled()
  })
})
