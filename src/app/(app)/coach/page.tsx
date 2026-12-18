'use client'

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
    <div className="min-w-0">

      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-2xl bg-primary/10 flex items-center
                        justify-center">
          <BotMessageSquare className="w-5 h-5 text-primary" />
        </div>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-textPrimary">AI Coach</h1>
          <p className="mt-1 text-sm text-textSecondary">Ask about planning, pacing or general training.</p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
        <section aria-label="Ask Coach" className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-4">
      {/* Suggested questions */}
      {!hasAsked && (
        <div>
          <p className="text-xs font-semibold text-textSecondary uppercase
                        tracking-wide mb-3">
            Suggested Questions
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {SUGGESTED_QUESTIONS.map(q => (
              <button
                key={q}
                type="button"
                onClick={() => {
                  setQuestion(q)
                  questionRef.current?.focus()
                }}
                disabled={asking}
                className="flex items-center gap-2 text-left p-3 rounded-xl
                           bg-surface border border-border text-sm
                           text-textSecondary hover:text-textPrimary
                           hover:border-primary/30 hover:bg-primary/5
                           transition-colors disabled:opacity-40 group"
              >
                <ChevronRight className="w-3.5 h-3.5 shrink-0 text-primary
                                         opacity-0 group-hover:opacity-100
                                         transition-opacity" />
                {q}
              </button>
            ))}
          </div>
        </div>
      )}
      {/* Response */}
      {hasAsked && (
        <div
          ref={responseRef}
          className="bg-card rounded-2xl border border-border p-5 mb-5
                     min-h-32 max-h-[500px] overflow-y-auto"
        >
          {asking && !response && (
            <div className="flex items-center gap-2 text-textSecondary">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span className="text-sm">Preparing your answer…</span>
            </div>
          )}
          {response && (
            <div className="prose prose-sm max-w-none text-textPrimary
                            whitespace-pre-wrap text-sm leading-relaxed">
              {response}
            </div>
          )}
          {cancelled && <p role="status" className="text-sm text-textSecondary">Response stopped.</p>}
          {error && (
            <p role="alert" className="text-danger text-sm">{error}</p>
          )}
        </div>
      )}

      {/* Question input */}
      <div className="bg-card rounded-2xl border border-border p-3 mb-5
                      focus-within:ring-2 focus-within:ring-primary/20">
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
          rows={2}
          className="w-full text-sm text-textPrimary bg-transparent resize-none
                     outline-none placeholder:text-textSecondary"
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-textSecondary">
            Press Enter to send · Shift+Enter for new line
          </p>
          {asking ? <button type="button" onClick={cancelAsk}
            className="min-h-11 rounded-xl border border-border px-3 text-sm font-semibold text-textPrimary focus-visible:outline-2">
            Stop response
          </button> : <button type="button"
            onClick={() => void handleAsk(question)}
            disabled={!question.trim() || asking}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl
                       min-h-11 bg-primary text-white text-sm font-semibold
                       hover:bg-primary/90 disabled:opacity-40
                       transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
            Ask
          </button>}
        </div>
      </div>

        </section>
        <aside aria-label="Included context" className="rounded-2xl border border-border bg-card p-4">
          <h2 className="mb-3 text-base font-semibold text-textPrimary">Included context</h2>
          <CoachContextNotice />
        </aside>
      </div>
    </div>
  )
}
