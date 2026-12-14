"use client";

import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { User } from "firebase/auth";
import type { AuthState } from "@/contexts/AuthContext";
import { setRouteCacheSession } from "@/utils/routeCache";
import { fixtureEmail, fixtureUid, unavailable } from "./records";
import { startRecords, stopRecords } from "./firestore";

export async function getIdToken(): Promise<never> { throw new Error(unavailable); }
export const getIdTokenResult = getIdToken;
const syntheticUser: User = {
  uid: fixtureUid, email: fixtureEmail, emailVerified: false, displayName: "Generated reviewer",
  providerId: "training-web-fixture", photoURL: null, phoneNumber: null, tenantId: null,
  isAnonymous: true, metadata: {}, providerData: [], refreshToken: "",
  delete: getIdToken, getIdToken, getIdTokenResult, reload: getIdToken,
  toJSON: () => ({}),
};
const Context = createContext<(AuthState & { start: () => void; end: () => void }) | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const active = useRef<number | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [user, setUser] = useState<User | null>(null);
  const session = useMemo(() => ({
    user, loading: false, authorizationStatus: user ? "authorized" as const : "signed-out" as const,
    authorizationError: null, sessionEpoch: epoch,
    isSessionCurrent: (value: number) => active.current === value,
    start() {
      if (active.current !== null) return;
      startRecords();
      active.current = epoch + 1;
      setEpoch(epoch + 1);
      setRouteCacheSession(fixtureUid);
      setUser(syntheticUser);
    },
    end() {
      active.current = null;
      stopRecords();
      setRouteCacheSession(null);
      setUser(null);
    },
  }), [epoch, user]);
  return <Context.Provider value={session}>{children}</Context.Provider>;
}

export function useAuthContext() {
  const value = useContext(Context);
  if (!value) throw new Error("Generated review requires its own session provider.");
  return value;
}

export function FixtureSignIn() {
  const { start } = useAuthContext();
  const router = useRouter();
  return (
    <main className="mx-auto max-w-md space-y-4 px-5 py-16">
      <h1 className="text-2xl font-bold">Training Web review</h1>
      <p>Explore the existing app with generated Apple and manual records. This review uses no account credentials.</p>
      <button className="rounded-lg bg-primary px-4 py-3 font-semibold text-white"
        onClick={() => { start(); router.replace("/dashboard"); }}>
        Start synthetic session
      </button>
    </main>
  );
}

export function HubBanner() {
  const { end } = useAuthContext();
  const router = useRouter();
  return (
    <header className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border bg-card px-3 py-1 text-xs">
      <div className="min-w-0">
        <strong>Generated data · Read only</strong>
        <details className="text-textSecondary">
          <summary>Review limits</summary>
          <p>Garmin, Training 265, Coach requests, Hub links, maps and weather are unavailable.</p>
        </details>
      </div>
      <button className="min-h-11 rounded-lg border border-border px-2 py-1 font-semibold"
        onClick={() => { end(); router.replace("/login"); }}>
        End synthetic session
      </button>
    </header>
  );
}

// Existing callers that expect a Firebase observer or token never receive an identity.
export const getAuth = () => ({ currentUser: null });
export const auth = { currentUser: null };
