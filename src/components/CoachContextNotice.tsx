export function CoachContextNotice() {
  return (
    <div className="space-y-1 text-sm text-textSecondary">
      <p>Your question is sent through AI Gateway when you ask Coach.</p>
      <p>Automatic context may include the active running plan’s week and scheduled distance, and the goal race’s date, distance and target pace.</p>
      <p>Recorded activities, health measurements, predictions and Garmin data are excluded from automatic context.</p>
    </div>
  );
}
