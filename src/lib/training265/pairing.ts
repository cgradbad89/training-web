import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const TRAINING_SUMMARY_SCOPE = "training-summary:read";
export const PAIRING_LIFETIME_MS = 15 * 60_000;
export const CREDENTIAL_LIFETIME_MS = 90 * 24 * 60 * 60_000;

export const INSTALLATION_RETENTION_MS = 7 * 24 * 60 * 60_000;
const codeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const pairingCodePattern = /^[2-9A-HJ-NP-Z]{8}$/;
export const installationIdPattern = /^[A-Za-z0-9_-]{22}$/;
export const claimSecretPattern = /^[A-Za-z0-9_-]{43}$/;
const credentialPattern = /^tw265_([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

type Approval = { uid: string; installationId: string; expectedVersion: number };
type ClaimReceipt = { version: number };
type Pairing = {
  attemptId: string;
  claimSecretHash: string;
  expiresAt: number;
  keyVersion: string;
  approval?: Approval;
  claimed?: ClaimReceipt;
};
export type Installation = {
  id: string;
  installationLabel: string;
  uid: string;
  version: number;
  scope: string;
  credentialHash: string;
  issuedAt: number;
  expiresAt: number;
  revokedAt?: number;
};

export interface PairingTransaction {
  attempt(id: string): Pairing | undefined;
  attemptByCode(codeHash: string): Pairing | undefined;
  createAttempt(codeHash: string, attempt: Pairing): void;
  saveAttempt(attempt: Pairing): void;
  prune(now: number): void;
  canCreateAttempt(): boolean;
  installation(id: string): Installation | undefined;
  installations(uid: string): Installation[];
  canCreateInstallation(): boolean;
  saveInstallation(installation: Installation): void;
}

export interface PairingStore {
  /** Serializable across attempts and installations, including exceptions and replacement races. */
  readInstallation(id: string): Promise<Installation | undefined>;
  transact<T>(work: (transaction: PairingTransaction) => T): Promise<T>;
}

export type PairingErrorCode = "invalid_code" | "expired_code" | "already_approved" | "invalid_claim" |
  "expired_attempt" | "pending_approval" | "replacement_conflict" | "installation_not_found" | "capacity";

export class PairingError extends Error {
  constructor(readonly code: PairingErrorCode) {
    super(code);
  }
}

export interface ListedInstallation {
  id: string;
  installationLabel: string;
  issuedAt: string;
  expiresAt: string;
}

function publicInstallation(row: Installation): ListedInstallation {
  return {
    id: row.id, installationLabel: row.installationLabel, issuedAt: new Date(row.issuedAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
  };
}

function randomDisplayCode(length: number): string {
  return Array.from({ length }, () => codeAlphabet[randomInt(codeAlphabet.length)]).join("");
}

function newInstallationLabel(tx: PairingTransaction, uid: string): string {
  const existing = new Set(tx.installations(uid).map((row) => row.installationLabel));
  for (let tries = 0; tries < 5; tries += 1) {
    const label = `Watch ${randomDisplayCode(6)}`;
    if (!existing.has(label)) return label;
  }
  throw new PairingError("capacity");
}

function claimResponse(row: Installation, credential: string) {
  return {
    credential, scope: TRAINING_SUMMARY_SCOPE, installationLabel: row.installationLabel,
    expiresAt: new Date(row.expiresAt).toISOString(),
  };
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hashMatches(value: string, expectedHash: string): boolean {
  const expected = Buffer.from(expectedHash, "hex");
  return expected.length === 32 && timingSafeEqual(Buffer.from(hash(value), "hex"), expected);
}

function isActive(row: Installation | undefined, now: number): row is Installation {
  return row !== undefined && row.revokedAt === undefined && row.expiresAt > now;
}

export type Training265Keyring = { active: string; keys: ReadonlyMap<string, Buffer> };

export class Training265Pairing {
  private readonly keyring: Training265Keyring;
  constructor(
    private readonly store: PairingStore,
    keyring: Buffer | Training265Keyring,
    private readonly clock: () => number = Date.now,
  ) {
    this.keyring = Buffer.isBuffer(keyring) ? { active: "fixture", keys: new Map([["fixture", keyring]]) } : keyring;
    if (!this.keyring.keys.has(this.keyring.active) || [...this.keyring.keys.values()].some((key) => key.length < 32)) {
      throw new TypeError("Invalid Training 265 keyring");
    }
  }

  private codeHash(code: string, key: Buffer): string {
    return createHmac("sha256", key).update("pairing-code\0").update(code).digest("hex");
  }

  private findAttempt(tx: PairingTransaction, code: string) {
    for (const key of this.keyring.keys.values()) {
      const attempt = tx.attemptByCode(this.codeHash(code, key));
      if (attempt) return attempt;
    }
  }

  private credential(approval: Approval, attemptId: string, secret: string, key: Buffer): string {
    const value = createHmac("sha256", key)
      .update(JSON.stringify(["training-265-credential", approval.installationId, attemptId, secret]))
      .digest("base64url");
    return `tw265_${approval.installationId}.${value}`;
  }

  createAttempt() {
    return this.store.transact((tx) => {
      const now = this.clock();
      tx.prune(now);
      if (!tx.canCreateAttempt()) throw new PairingError("capacity");
      for (let tries = 0; tries < 5; tries += 1) {
        const code = randomDisplayCode(8);
        const keyVersion = this.keyring.active;
        const codeHash = this.codeHash(code, this.keyring.keys.get(keyVersion)!);
        const attemptId = randomBytes(16).toString("base64url");
        if (this.findAttempt(tx, code) || tx.attempt(attemptId)) continue;
        const claimSecret = randomBytes(32).toString("base64url");
        const expiresAt = now + PAIRING_LIFETIME_MS;
        tx.createAttempt(codeHash, { attemptId, claimSecretHash: hash(claimSecret), expiresAt, keyVersion });
        return { attemptId, code, claimSecret, expiresAt: new Date(expiresAt).toISOString() };
      }
      throw new PairingError("capacity");
    });
  }

  approve(uid: string, code: string, replaceInstallationId?: string) {
    return this.store.transact((tx) => {
      const now = this.clock();
      const attempt = this.findAttempt(tx, code);
      if (!attempt) throw new PairingError("invalid_code");
      if (attempt.expiresAt <= now) throw new PairingError("expired_code");
      if (attempt.approval) throw new PairingError("already_approved");

      const installationId = replaceInstallationId ?? attempt.attemptId;
      const current = tx.installation(installationId);
      if (replaceInstallationId && (!isActive(current, now) || current.uid !== uid)) {
        throw new PairingError("installation_not_found");
      }
      if (!replaceInstallationId && current) throw new PairingError("replacement_conflict");
      tx.saveAttempt({ ...attempt, approval: { uid, installationId, expectedVersion: current?.version ?? 0 } });
      return { status: "approved" as const };
    });
  }

  claim(attemptId: string, secret: string) {
    return this.store.transact((tx) => {
      const now = this.clock();
      const attempt = tx.attempt(attemptId);
      if (!attempt || !hashMatches(secret, attempt.claimSecretHash)) throw new PairingError("invalid_claim");
      if (attempt.expiresAt <= now) throw new PairingError("expired_attempt");
      const approval = attempt.approval;
      if (!approval) throw new PairingError("pending_approval");

      const current = tx.installation(approval.installationId);
      const key = this.keyring.keys.get(attempt.keyVersion);
      if (!key) throw new Error("Training 265 issuance key unavailable");
      const credential = this.credential(approval, attemptId, secret, key);
      if (attempt.claimed) {
        if (!isActive(current, now) || current.uid !== approval.uid || current.scope !== TRAINING_SUMMARY_SCOPE ||
            attempt.claimed.version !== current.version || !hashMatches(credential, current.credentialHash)) {
          throw new PairingError("replacement_conflict");
        }
        return claimResponse(current, credential);
      }

      if (approval.expectedVersion > 0) {
        if (!isActive(current, now) || current.uid !== approval.uid || current.version !== approval.expectedVersion) {
          throw new PairingError("replacement_conflict");
        }
      } else {
        if (current) throw new PairingError("replacement_conflict");
        tx.prune(now);
        if (!tx.canCreateInstallation()) throw new PairingError("capacity");
      }

      const version = approval.expectedVersion + 1;
      const row: Installation = {
        id: approval.installationId, uid: approval.uid, version, scope: TRAINING_SUMMARY_SCOPE,
        installationLabel: current?.installationLabel ?? newInstallationLabel(tx, approval.uid),
        credentialHash: hash(credential), issuedAt: now, expiresAt: now + CREDENTIAL_LIFETIME_MS,
      };
      tx.saveInstallation(row);
      tx.saveAttempt({ ...attempt, claimed: { version } });
      return claimResponse(row, credential);
    });
  }

  async authorize(credential: string | null) {
    const match = credential && credentialPattern.exec(credential);
    if (!match) return null;
    const row = await this.store.readInstallation(match[1]);
    if (!isActive(row, this.clock()) || row.scope !== TRAINING_SUMMARY_SCOPE ||
        !hashMatches(credential, row.credentialHash)) return null;
    return { uid: row.uid, installationId: row.id };
  }

  list(uid: string) {
    return this.store.transact((tx) => {
      const now = this.clock();
      tx.prune(now);
      return { installations: tx.installations(uid).filter((row) => isActive(row, now)).map(publicInstallation) };
    });
  }

  revoke(uid: string, installationId: string) {
    return this.store.transact((tx) => {
      tx.prune(this.clock());
      const current = tx.installation(installationId);
      if (!current || current.uid !== uid) throw new PairingError("installation_not_found");
      if (current.revokedAt === undefined) tx.saveInstallation({ ...current, revokedAt: this.clock() });
      return { status: "revoked" as const };
    });
  }
}

export interface PairingState {
  attempts: Record<string, Pairing>;
  codes: Record<string, string>;
  devices: Record<string, Installation>;
}

export function changePairingState<T>(previous: PairingState, work: (tx: PairingTransaction) => T) {
  const attempts = new Map(Object.entries(previous.attempts));
  const codes = new Map(Object.entries(previous.codes));
  const devices = new Map(Object.entries(previous.devices));
  let attemptsChanged = false;
  let devicesChanged = false;
  const result = work({
    attempt: (id) => attempts.get(id),
    attemptByCode: (code) => attempts.get(codes.get(code) ?? ""),
    createAttempt: (code, attempt) => {
      attempts.set(attempt.attemptId, attempt);
      codes.set(code, attempt.attemptId);
      attemptsChanged = true;
    },
    saveAttempt: (attempt) => {
      attempts.set(attempt.attemptId, attempt);
      attemptsChanged = true;
    },
    installation: (id) => devices.get(id),
    installations: (uid) => [...devices.values()].filter((row) => row.uid === uid),
    saveInstallation: (row) => {
      devices.set(row.id, row);
      devicesChanged = true;
    },
    canCreateAttempt: () => attempts.size < 256,
    canCreateInstallation: () => devices.size < 32,
    prune(now) {
      for (const [code, id] of codes) {
        const attempt = attempts.get(id);
        if (attempt && attempt.expiresAt + PAIRING_LIFETIME_MS <= now) {
          attempts.delete(id);
          codes.delete(code);
          attemptsChanged = true;
        }
      }
      for (const [id, row] of devices) {
        if ((row.revokedAt ?? row.expiresAt) + INSTALLATION_RETENTION_MS <= now) {
          devices.delete(id);
          devicesChanged = true;
        }
      }
    },
  });
  return {
    result,
    attempts: attemptsChanged ? { attempts: Object.fromEntries(attempts), codes: Object.fromEntries(codes) } : undefined,
    devices: devicesChanged ? { devices: Object.fromEntries(devices) } : undefined,
  };
}

/** Process-local fixture store. A failed transaction leaves all records unchanged. */
export class SyntheticPairingStore implements PairingStore {
  private state: PairingState = { attempts: {}, codes: {}, devices: {} };

  async readInstallation(id: string) {
    return Object.hasOwn(this.state.devices, id) ? this.state.devices[id] : undefined;
  }

  async transact<T>(work: (transaction: PairingTransaction) => T): Promise<T> {
    const { result, attempts, devices } = changePairingState(this.state, work);
    this.state = { ...this.state, ...attempts, ...devices };
    return result;
  }
}
