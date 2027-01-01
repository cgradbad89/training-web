import type { ReceiptPort, ReceiptScope } from "./receiptStore.ts";
import type { Slot } from "./executionReceipts.ts";
import type { Settlement } from "./scheduledObserver.ts";

export type Binding = {
  scope: ReceiptScope; slot: Slot; revision: string; instance: string;
  stop: AbortSignal; port: ReceiptPort;
  track(work: Promise<void>): void;
  // Independent after-settlement witness, not the job's response body.
  witness?(execution: string, stop: AbortSignal): Promise<Settlement | null>;
};

// No production registration. Neither URL, headers nor environment can
// supply a binding. Tests replace each resolver separately by object identity.
export function workerBinding(request: object): Binding | null { void request; return null; }
export function captureBinding(request: object): Binding | null { void request; return null; }
