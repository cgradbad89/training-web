/** A source that failed to load. It must not read as an empty one. */
export interface LoadErrorNoticeProps {
  message: string;
  /** Pass only when the source can be reloaded safely. */
  onRetry?: () => void;
}

export function LoadErrorNotice({ message, onRetry }: LoadErrorNoticeProps) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger/5 px-4 py-3">
      <p className="min-w-0 flex-[1_1_12rem] text-sm text-danger">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry}
          className="min-h-11 rounded-lg border border-border bg-card px-4 text-sm font-medium text-textPrimary hover:bg-surface">
          Retry
        </button>
      )}
    </div>
  );
}
