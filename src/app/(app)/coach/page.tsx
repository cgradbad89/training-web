'use client'

import { useCallback, useEffect, useState, useRef } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { useAuth } from '@/hooks/useAuth'
import { BotMessageSquare, Send, Loader2, ChevronRight } from 'lucide-react'

// ── Suggested questions ──────────────────────────────────────────────────────

const SUGGESTED_QUESTIONS = [
  'How am I tracking toward my race goal?',
  'Where am I falling short on my training plan?',
  'Should I increase my mileage this week?',
  'What does my pace trend suggest about my fitness?',
  'How can I improve my long run performance?',
  'What should I focus on in the next 2 weeks?',
  'How is my sleep affecting my running performance?',
  'Is my resting heart rate suggesting I need more recovery?',
  'How should my daily step count relate to my training load?',
  'How does my current fitness compare to my race goal?',
]

export default function CoachPage() {
  const { user, sessionEpoch, isSessionCurrent } = useAuth()
  const pathname = usePathname()
  if (!user?.uid || pathname !== '/coach') return null
  return <CoachChat
    key={`${user.uid}:${sessionEpoch}`}
    uid={user.uid}
    sessionEpoch={sessionEpoch}
    isSessionCurrent={isSessionCurrent}
  />
}

function CoachChat({ uid, sessionEpoch, isSessionCurrent }: {
  uid: string
  sessionEpoch: number
  isSessionCurrent: (epoch: number) => boolean
}) {
  const prefilledQuestion = useSearchParams().get('q')
  const [question, setQuestion] = useState(prefilledQuestion ?? '')
  const [response, setResponse] = useState('')
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasAsked, setHasAsked] = useState(false)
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
      abortRef.current = null
      if (isCurrent()) setAsking(false)
    }
  }, [uid, sessionEpoch, isSessionCurrent])

  return (
    <div className="p-6 mx-auto">

      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-2xl bg-primary/10 flex items-center
                        justify-center">
          <BotMessageSquare className="w-5 h-5 text-primary" />
        </div>
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-textPrimary">AI Coach</h1>
        </div>
      </div>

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
          {error && (
            <p className="text-danger text-sm">{error}</p>
          )}
        </div>
      )}

      {/* Question input */}
      <div className="bg-card rounded-2xl border border-border p-3 mb-5
                      focus-within:ring-2 focus-within:ring-primary/20">
        <textarea
          value={question}
          onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void handleAsk(question)
            }
          }}
          placeholder="Ask anything about your training…"
          rows={2}
          className="w-full text-sm text-textPrimary bg-transparent resize-none
                     outline-none placeholder:text-textSecondary"
        />
        <div className="flex items-center justify-between mt-2">
          <p className="text-xs text-textSecondary">
            Press Enter to send · Shift+Enter for new line
          </p>
          <button
            onClick={() => void handleAsk(question)}
            disabled={!question.trim() || asking}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl
                       bg-primary text-white text-xs font-semibold
                       hover:bg-primary/90 disabled:opacity-40
                       transition-colors"
          >
            {asking ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            {asking ? 'Thinking…' : 'Ask'}
          </button>
        </div>
      </div>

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
                onClick={() => void handleAsk(q)}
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
    </div>
  )
}
