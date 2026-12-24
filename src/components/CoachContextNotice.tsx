/** What the existing Coach request sends. Presentation only: the server-side
 *  allowlist in app/api/coach decides the actual context. */
export function CoachContextNotice() {
  return (
    <dl className="grid gap-3 text-sm">
      <div>
        <dt className="font-semibold text-textPrimary">When you ask</dt>
        <dd className="mt-0.5 text-textSecondary">Your question is sent through AI Gateway when you ask Coach.</dd>
      </div>
      <div>
        <dt className="font-semibold text-textPrimary">May be added automatically</dt>
        <dd className="mt-0.5 text-textSecondary">Automatic context may include the active running plan’s week and scheduled distance, and the goal race’s date, distance and target pace.</dd>
      </div>
      <div>
        <dt className="font-semibold text-textPrimary">Not added automatically</dt>
        <dd className="mt-0.5 text-textSecondary">Recorded activities, health measurements, predictions and Garmin data are excluded from automatic context.</dd>
      </div>
    </dl>
  );
}
