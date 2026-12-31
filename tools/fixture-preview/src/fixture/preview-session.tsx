"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Activity, LogOut } from "lucide-react";
import { buildDeployment } from "@/lib/deployment";
import { AuthProvider as GeneratedRecords, useAuthContext } from "./auth";
export { useAuthContext, auth, getAuth, getIdToken, getIdTokenResult } from "./auth";

const flag = "training:synthetic-session";

function Session({ children }: { children: ReactNode }) {
  const { start, user } = useAuthContext();
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    // Remember only the opt-in across same-tab refresh. No records or tokens.
    let resume = false;
    try { resume = sessionStorage.getItem(flag) === "open"; } catch { /* storage blocked */ }
    if (resume) start();
  }, [start]);

  if (user) return children;
  return (
    <main className="mx-auto my-auto w-full max-w-md px-6 py-12 text-textPrimary">
      <div className="mb-6 flex items-center gap-2 text-sm font-semibold text-primary">
        <Activity aria-hidden="true" /> Training Web
      </div>
      <h1 className="text-3xl font-bold tracking-tight">Read-only preview</h1>
      <p className="mt-3 text-base leading-6 text-textSecondary">
        Explore a generated training week. No account is required. Changes cannot be saved.
      </p>
      <button type="button" className="mt-6 min-h-12 rounded-xl bg-primary px-5 text-sm font-semibold text-white"
        onClick={() => {
          try { sessionStorage.setItem(flag, "open"); } catch { /* memory only */ }
          start();
        }}>Start synthetic session</button>
    </main>
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  if (buildDeployment() !== "preview") return null;
  return <GeneratedRecords><Session>{children}</Session></GeneratedRecords>;
}

export function HubBanner() {
  const { end } = useAuthContext();
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-3 border-b border-border bg-card px-3 py-1 text-xs">
      <div>
        <strong className="text-primary">Synthetic preview · Read only</strong>
        <p className="text-textSecondary">Generated data. Integrations off.</p>
      </div>
      <button type="button" className="flex min-h-11 items-center gap-2 font-semibold"
        onClick={() => {
          try { sessionStorage.removeItem(flag); } catch { /* memory only */ }
          end();
        }}><LogOut size={16} aria-hidden="true" /> End preview</button>
    </header>
  );
}

export async function signInWithGoogle(): Promise<never> {
  throw new Error("Sign-in is disabled in Preview.");
}
