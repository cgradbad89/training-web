'use client'

import { buildDeployment } from '@/lib/deployment'
import { useCallback, useEffect, useState, useRef } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { useAuth } from '@/hooks/useAuth'
import { CoachContextNotice } from '@/components/CoachContextNotice'
import { BotMessageSquare, Send, Loader2, ChevronRight } from 'lucide-react'

// ── Suggested questions ──────────────────────────────────────────────────────

const SUGGESTED_QUESTIONS = [
  'What distance is planned this week?',
  'What is my race pace target?',
  'How can I improve my long run performance?',
  'How should I compare easy and tempo runs?',
]

export default function CoachPage() {
  const { user, sessionEpoch, isSessionCurrent } = useAuth()
  const pathname = usePathname()
  if (!user?.uid || pathname !== '/coach') return null
  if (buildDeployment() === 'preview') return (
    <section>
      <h1 className="text-2xl font-bold">AI Coach</h1>
      <p className="mt-2 text-textSecondary">Coach requests are disabled in this read-only preview.</p>
    </section>
  )
  return <CoachPrompt
    key={`${user.uid}:${sessionEpoch}`}
    uid={user.uid}
    sessionEpoch={sessionEpoch}
    isSessionCurrent={isSessionCurrent}
  />
}

type CoachSession = {
  uid: string
  sessionEpoch: number
  isSessionCurrent: (epoch: number) => boolean
}

function CoachPrompt(session: CoachSession) {
  const prefilledQuestion = useSearchParams().get('q') ?? ''
  return <CoachChat key={prefilledQuestion} {...session} prefilledQuestion={prefilledQuestion} />
}

function CoachChat({ uid, sessionEpoch, isSessionCurrent, prefilledQuestion }: CoachSession & { prefilledQuestion: string }) {
  const [question, setQuestion] = useState(prefilledQuestion)
  const [response, setResponse] = useState('')
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasAsked, setHasAsked] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const questionRef = useRef<HTMLTextAreaElement>(null)
  const responseRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => { abortRef.current?.abort() }, [])

  useEffect(() => {
    if (responseRef.current) responseRef.current.scrollTop = responseRef.current.scrollHeight
  }, [response])

  const handleAsk = useCallback(async (questionToAsk: string) => {
    if (!questionToAsk.trim() || abortRef.current || !isSessionCurrent(sessionEpoch)) return

    const controller = new AbortController()
    abortRef.current = controller
    const isCurrent = () => !controller.signal.aborted && isSessionCurrent(sessionEpoch)
    setQuestion(questionToAsk)
    setAsking(true)
    setResponse('')
    setError(null)
    setCancelled(false)
    setHasAsked(true)

    try {
      const { getAuth } = await import('firebase/auth')
      const currentUser = getAuth().currentUser
      const idToken = currentUser?.uid === uid ? await currentUser.getIdToken() : null
      if (!isCurrent()) return
      if (!idToken) throw new Error('You must be signed in to use AI Coach.')

      const res = await fetch('/api/coach', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`,
        },
        body: JSON.stringify({ question: questionToAsk }),
        signal: controller.signal,
      })

      if (!res.ok) {
        const err = await res.json()
        throw new Error(err.error ?? 'Failed to get response')
      }

      const reader = res.body?.getReader()
      if (!reader) throw new Error('No response stream')
      const decoder = new TextDecoder()
      try {
        while (isCurrent()) {
          const { done, value } = await reader.read()
          if (!isCurrent()) break
          if (done) {
            const finalText = decoder.decode()
            if (finalText) setResponse(prev => prev + finalText)
            return
          }
          const text = decoder.decode(value, { stream: true })
          setResponse(prev => prev + text)
        }
        await reader.cancel()
      } finally {
        reader.releaseLock()
      }
    } catch (err: unknown) {
      if (isCurrent()) setError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        if (isCurrent()) setAsking(false)
      }
    }
  }, [uid, sessionEpoch, isSessionCurrent])

  function cancelAsk() {
    const controller = abortRef.current
    if (!controller) return
    abortRef.current = null
    controller.abort()
    setAsking(false)
    setCancelled(true)
    questionRef.current?.focus()
  }

  return (
    <div className="mx-auto flex min-w-0 max-w-5xl flex-col gap-4">
      <header className="flex min-w-0 items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary" aria-hidden="true">
          <BotMessageSquare className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">AI Coach</h1>
          <p className="mt-1 text-sm text-textSecondary">Ask about planning, pacing or general training.</p>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)] lg:items-start">
        <section aria-label="Ask Coach" className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-[min(1rem,16px)] sm:p-5">
          <h2 className="text-base font-semibold text-textPrimary">Training questions</h2>
          {!hasAsked && (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-textSecondary">
                Suggested Questions
              </p>
              <div className="flex flex-wrap gap-2">
                {SUGGESTED_QUESTIONS.map(q => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => {
                      setQuestion(q)
                      questionRef.current?.focus()
                    }}
                    disabled={asking}
                    className="group inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-[min(1.5rem,22px)] border border-border bg-surface px-[min(0.875rem,14px)] py-1 text-left text-sm text-textPrimary transition-colors hover:border-primary/40 hover:bg-primary/5 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <ChevronRight className="size-[min(0.875rem,16px)] shrink-0 text-primary" aria-hidden="true" />
                    <span className="min-w-0 wrap-anywhere">{q}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {hasAsked && (
            <div
              ref={responseRef}
              aria-live="polite"
              aria-busy={asking}
              className="min-h-32 max-h-[500px] overflow-y-auto rounded-xl border border-border bg-surface p-4"
            >
              {asking && !response && (
                <div className="flex items-center gap-2 text-textSecondary">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span className="text-sm">Preparing your answer…</span>
                </div>
              )}
              {response && (
                <div className="prose prose-sm max-w-none whitespace-pre-wrap text-sm leading-relaxed text-textPrimary">
                  {response}
                </div>
              )}
              {cancelled && <p role="status" className="text-sm text-textSecondary">Response stopped.</p>}
              {error && (
                <p role="alert" className="text-sm text-danger">{error}</p>
              )}
            </div>
          )}

          <div className="rounded-xl border border-border bg-card p-3 focus-within:ring-2 focus-within:ring-primary/20">
            <textarea
              ref={questionRef}
              aria-label="Question"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleAsk(question)
                }
              }}
              placeholder="Ask anything about your training…"
              rows={3}
              className="w-full resize-none bg-transparent text-sm text-textPrimary outline-none placeholder:text-textSecondary"
            />
            <p className="mt-1 text-xs text-textSecondary">
              Press Enter to send · Shift+Enter for new line
            </p>
          </div>
          {asking ? <button type="button" onClick={cancelAsk}
            className="flex min-h-11 w-full items-center justify-center rounded-xl border border-border px-3 text-sm font-semibold text-textPrimary hover:bg-surface focus-visible:outline-2">
            Stop response
          </button> : <button type="button"
            onClick={() => void handleAsk(question)}
            disabled={!question.trim() || asking}
            className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-semibold text-[color:var(--tw-card)] transition-colors hover:bg-primary/90 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            Ask
          </button>}
        </section>
        <aside aria-label="Included context" className="min-w-0 rounded-2xl border border-border bg-card p-[min(1rem,16px)] sm:p-5">
          <h2 className="mb-3 text-base font-semibold text-textPrimary">Included context</h2>
          <CoachContextNotice />
        </aside>
      </div>
    </div>
  )
}
