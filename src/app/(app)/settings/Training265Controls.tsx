"use client";

import type { User } from "firebase/auth";
import React, { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import type { ListedInstallation } from "@/lib/training265/pairing";

const buttonClass = "rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-textPrimary disabled:opacity-50";
const isolatedOrigin = process.env.NEXT_PUBLIC_TRAINING_265_API_ORIGIN;
const installationsPath = "/api/training-265/installations";
const messages: Record<string, string> = {
  invalid_code: "That pairing code is invalid. Check the code on the watch.",
  expired_code: "That pairing code has expired. Request a new code on the watch.",
  already_approved: "This code was already approved. Continue on the watch.",
  installation_not_found: "That installation is unavailable. Refresh the list and try again.",
  rate_limited: "Too many requests. Wait before trying again.",
  unavailable: "Training 265 could not complete the request. Try again.",
};
type Command =
  | { action: "approve"; code: string; replaceInstallationId?: string }
  | { action: "revoke"; installationId: string };

export function Training265Controls({ user }: { user: Pick<User, "getIdToken"> }) {
  const [installations, setInstallations] = useState<ListedInstallation[]>();
  const [code, setCode] = useState("");
  const [replacement, setReplacement] = useState("");
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const active = useRef<AbortController | null>(null);

  const request = useCallback(async (command?: Command) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setFeedback(undefined);
    try {
      const origin = isolatedOrigin ? URL.parse(isolatedOrigin) : null;
      if (isolatedOrigin && (origin?.protocol !== "https:" || origin.origin !== isolatedOrigin)) {
        throw new Error("Invalid Training 265 origin");
      }
      const token = await user.getIdToken();
      controller.signal.throwIfAborted();
      const response = await fetch(origin ? origin.origin + installationsPath : installationsPath, {
        method: command ? "POST" : "GET", cache: "no-store", mode: origin ? "cors" : "same-origin",
        redirect: "error", referrerPolicy: "no-referrer",
        credentials: "omit", signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, ...(command && { "Content-Type": "application/json" }) },
        body: command ? JSON.stringify(command) : undefined,
      });
      const result = await response.json();
      controller.signal.throwIfAborted();
      if (!response.ok) {
        const message = typeof result?.error === "string" && Object.hasOwn(messages, result.error)
          ? messages[result.error] : messages.unavailable;
        setFeedback({ error: true, text: message });
      } else if (command?.action === "approve" && result?.status === "approved") {
        setCode("");
        setReplacement("");
        setFeedback({ error: false, text: "Installation approved. Finish pairing on the watch, then refresh the list." });
      } else if (command?.action === "revoke" && result?.status === "revoked") {
        setInstallations((current) => current?.filter(({ id }) => id !== command.installationId));
        setReplacement("");
        setFeedback({ error: false, text: "Installation revoked." });
      } else if (!command && Array.isArray(result?.installations)) {
        setInstallations(result.installations);
        setReplacement((current) => result.installations.some(({ id }: ListedInstallation) => id === current) ? current : "");
      } else {
        setFeedback({ error: true, text: messages.unavailable });
      }
    } catch {
      if (!controller.signal.aborted) setFeedback({ error: true, text: messages.unavailable });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }, [user]);

  useEffect(() => {
    void request();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [request]);

  function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void request({
      action: "approve", code: code.trim().toUpperCase(),
      ...(replacement ? { replaceInstallationId: replacement } : {}),
    });
  }

  return (
    <div className="space-y-4 text-sm">
      <form className="space-y-3" onSubmit={approve}>
        <div>
          <label htmlFor="training-265-code" className="mb-1 block font-medium text-textPrimary">Pairing code</label>
          <input id="training-265-code" className="input w-full uppercase sm:max-w-40"
            value={code} onChange={(event) => setCode(event.target.value)} required maxLength={8}
            autoComplete="off" autoCapitalize="characters" spellCheck={false}
            aria-describedby="training-265-code-hint" disabled={busy} />
          <p id="training-265-code-hint" className="mt-1 text-textSecondary">Enter the eight characters shown on your watch.</p>
        </div>
        {installations?.length ? (
          <div>
            <label htmlFor="training-265-replacement" className="mb-1 block font-medium text-textPrimary">Installation</label>
            <select id="training-265-replacement" className="input w-full sm:max-w-64" value={replacement}
              onChange={(event) => setReplacement(event.target.value)} disabled={busy}>
              <option value="">Add a watch</option>
              {installations.map((row) => <option value={row.id} key={row.id}>Replace {row.installationLabel}</option>)}
            </select>
          </div>
        ) : null}
        <button type="submit" className={buttonClass} disabled={busy || code.trim().length !== 8}>Approve installation</button>
      </form>

      <div>
        <h3 className="font-semibold text-textPrimary">Authorized installations</h3>
        {!installations && busy ? (
          <div role="status" className="mt-2 inline-flex items-center gap-2 text-textSecondary">
            <div aria-hidden="true"><LoadingSpinner size="sm" /></div> Loading installations…
          </div>
        ) : null}
        {installations?.length === 0 ? <p className="mt-2 text-textSecondary">No watches are paired.</p> : null}
        {installations?.length ? (
          <ul className="my-2 divide-y divide-border">
            {installations.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-textPrimary">
                  {row.installationLabel}
                  <span className="ml-2 text-textSecondary">
                    Expires <time dateTime={row.expiresAt}>{new Date(row.expiresAt).toLocaleDateString()}</time>
                  </span>
                </span>
                <button type="button" className={buttonClass} disabled={busy} aria-label={`Revoke ${row.installationLabel}`}
                  onClick={() => void request({ action: "revoke", installationId: row.id })}>Revoke</button>
              </li>
            ))}
          </ul>
        ) : null}
        <button type="button" className={`mt-2 ${buttonClass}`} disabled={busy}
          onClick={() => void request()}>Refresh installations</button>
      </div>
      {feedback ? <p role={feedback.error ? "alert" : "status"} className="text-textPrimary">{feedback.text}</p> : null}
    </div>
  );
}
