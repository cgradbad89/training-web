import type { RunningLive } from "./runningVo2Authority.server";
import { runningVo2ReadEnabled } from "./runningVo2Gate";
import type { verifyHubOwner } from "../hubOwnerAuth";
import type { runningJournal, RunningAccess } from "./runningVo2Journal.server";

export type RunningStore = {
  db: Parameters<typeof runningJournal>[0];
  access: RunningAccess;
  current(): boolean;
  live?: RunningLive;
};
export type RunningWeb = RunningStore & {
  origin: string;
  auth: NonNullable<Parameters<typeof verifyHubOwner>[1]>;
};


type Private = { access: RunningAccess; live: RunningLive };
type Binding = {
  worker: Private;
  web: Private & {
    db: RunningStore["db"]; current(): boolean;
    verifyIdToken(token: string, checkRevoked: true): Promise<{
      uid: string; email?: string; email_verified?: boolean;
    }>;
  };
};

// Provision outside the application. Bind already authorized principals and
// read-only Web handles only. No fallback to the ordinary Admin credential.
const release: Readonly<Partial<Binding>> = Object.freeze({});
export function installedRunning<K extends keyof Binding>(role: K): Binding[K] | undefined {
  return release[role];
}

export function bindRunningWeb(source: Binding["web"]): RunningWeb | undefined {
  if (!runningVo2ReadEnabled() || source.live.role !== "read" || !source.current()) return;
  return {
    origin: "https://training-web-rho.vercel.app", db: source.db, access: source.access,
    live: source.live, current: () => source.current() === true,
    auth: async () => ({ verifyIdToken: token => source.verifyIdToken(token, true) }),
  };
}

export function registeredRunningWeb(): RunningWeb | undefined {
  if (!runningVo2ReadEnabled()) return;
  const source = installedRunning("web");
  return source && bindRunningWeb(source);
}
