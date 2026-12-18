import type { InsightSession } from "@/utils/reporting/planInsightSessions";
import { insightSessionKey, reviewPlanSessions } from "@/utils/reporting/planInsightSessions";

function ReviewRows({ sessions, onSelect }: {
  sessions: InsightSession[];
  onSelect: (session: InsightSession) => void;
}) {
  return (
    <ul className="divide-y divide-border">
      {sessions.map((session) => (
        <li key={insightSessionKey(session.weekIndex, session.row)}>
          <button type="button" onClick={() => onSelect(session)}
            className="flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-left text-sm text-primary hover:underline">
            <span>{session.row.dateLabel} · {session.row.label}</span>
            {session.reasons.length > 0 && <span className="text-xs text-textSecondary">{session.reasons.join(" · ")}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function SessionsToReview({ review, completeHistory, activityReady, earlierOpen, onToggleEarlier, onSelect }: {
  review: ReturnType<typeof reviewPlanSessions>;
  completeHistory: boolean;
  activityReady: boolean;
  earlierOpen: boolean;
  onToggleEarlier: (open: boolean) => void;
  onSelect: (session: InsightSession) => void;
}) {
  return (
    <section aria-labelledby="sessions-to-review" className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-4">
      <h2 id="sessions-to-review" className="text-lg font-bold text-textPrimary">Sessions to Review</h2>
      {!activityReady && <p className="text-sm text-textSecondary">Run evidence is unavailable while activity records or corrections are unresolved.</p>}
      {activityReady && !completeHistory && <p className="text-sm text-textSecondary">Based on loaded history. A session without a match is not marked missed.</p>}
      <div>
        <h3 className="text-sm font-semibold text-textPrimary">Current week</h3>
        {review.current.length > 0 ? <ReviewRows sessions={review.current} onSelect={onSelect} />
          : <p className="mt-1 text-sm text-textSecondary">{!activityReady ? "Current exceptions are unavailable." : completeHistory ? "No current exceptions." : "No current exceptions identified in the available evidence."}</p>}
      </div>
      {review.earlier.length > 0 && (
        <details open={earlierOpen} onToggle={(event) => onToggleEarlier(event.currentTarget.open)} className="border-t border-border pt-3">
          <summary className="cursor-pointer text-sm font-semibold text-textPrimary">Earlier exceptions ({review.earlier.length})</summary>
          <ReviewRows sessions={review.earlier} onSelect={onSelect} />
        </details>
      )}
      {review.pending.length > 0 && <div>
        <h3 className="text-sm font-semibold text-textPrimary">{activityReady ? "Pending today" : "Scheduled today"}</h3>
        <ReviewRows sessions={review.pending} onSelect={onSelect} />
      </div>}
      {review.upcomingLongRuns.length > 0 && <div>
        <h3 className="text-sm font-semibold text-textPrimary">Upcoming long runs</h3>
        <ReviewRows sessions={review.upcomingLongRuns} onSelect={onSelect} />
      </div>}
    </section>
  );
}
