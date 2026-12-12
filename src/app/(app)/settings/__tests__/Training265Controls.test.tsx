import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleTraining265, syntheticRateLimiter, type Training265Dependencies } from "@/lib/training265/http";
import { SyntheticPairingStore, Training265Pairing } from "@/lib/training265/pairing";
import { Training265Controls } from "../Training265Controls";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let deps: Training265Dependencies;
let now: number;
const origin = "http://localhost:3000";
const getIdToken = vi.fn(async () => "synthetic-owner-id-token");
const user = { getIdToken };
const fetchRequest = vi.fn();

beforeEach(() => {
  now = Date.parse("2026-12-10T15:00:00Z");
  deps = {
    pairing: new Training265Pairing(new SyntheticPairingStore(), Buffer.alloc(32, 8), () => now),
    rateLimit: syntheticRateLimiter(() => now),
    ownerOrigin: origin,
    verifyOwner: async (request) => request.headers.get("Authorization") === "Bearer synthetic-owner-id-token"
      ? { ok: true, uid: "fixture-owner" }
      : { ok: false, status: 401, error: "Unauthorized" },
    reader: {
      async readPlans() { return []; },
      async readMatchingInputs() { return { workouts: [], overrides: {} }; },
      async readRaces() { return []; },
    },
  };
  fetchRequest.mockReset().mockImplementation(async (url: string, init: RequestInit) => {
    const request = new Request(origin + url, init);
    if (init.method === "POST") request.headers.set("Origin", origin);
    return handleTraining265("installations", request, deps);
  });
  vi.stubGlobal("fetch", fetchRequest);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => { root.render(<Training265Controls user={user} />); });
}

async function approve(code: string) {
  const input = container.querySelector<HTMLInputElement>("#training-265-code")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, code);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
  await act(async () => { button.click(); });
}

describe("Training 265 Settings controls", () => {
  it("shows empty, approval, authorized listing and revoke states against the synthetic server", async () => {
    const attempt = await deps.pairing.createAttempt();
    await render();
    expect(container.textContent).toContain("No watches are paired.");
    await approve(attempt.code.toLowerCase());
    expect(container.querySelector("[role=status]")?.textContent).toContain("Installation approved.");
    const issued = await deps.pairing.claim(attempt.attemptId, attempt.claimSecret);
    await click("Refresh installations");
    expect(container.textContent).toContain(issued.installationLabel);
    expect(container.querySelector("select")?.textContent).toContain("Replace Watch");
    expect(container.querySelector("time")?.dateTime).toBe(issued.expiresAt);
    await click("Revoke");
    expect(container.querySelector("[role=status]")?.textContent).toBe("Installation revoked.");
    expect(container.textContent).toContain("No watches are paired.");
    expect(await deps.pairing.authorize(issued.credential)).toBeNull();
  });

  it("uses the two watches' claim labels to target replacement and revocation independently", async () => {
    const pairWatch = async () => {
      const attempt = await deps.pairing.createAttempt();
      await deps.pairing.approve("fixture-owner", attempt.code);
      return deps.pairing.claim(attempt.attemptId, attempt.claimSecret);
    };
    const first = await pairWatch();
    const second = await pairWatch();
    const replacement = await deps.pairing.createAttempt();
    await render();

    expect(first.installationLabel).not.toBe(second.installationLabel);
    const select = container.querySelector("select")!;
    const target = [...select.options].find((option) => option.text === `Replace ${second.installationLabel}`)!;
    await act(async () => {
      select.value = target.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await approve(replacement.code);
    const rotated = await deps.pairing.claim(replacement.attemptId, replacement.claimSecret);
    expect(rotated.installationLabel).toBe(second.installationLabel);
    expect(await deps.pairing.authorize(second.credential)).toBeNull();
    expect(await deps.pairing.authorize(first.credential)).not.toBeNull();

    await click("Refresh installations");
    const revoke = container.querySelector<HTMLButtonElement>(`button[aria-label="Revoke ${first.installationLabel}"]`)!;
    await act(async () => { revoke.click(); });
    expect(await deps.pairing.authorize(first.credential)).toBeNull();
    expect(await deps.pairing.authorize(rotated.credential)).not.toBeNull();
    expect(container.textContent).toContain(rotated.installationLabel);
    expect(container.textContent).not.toContain(first.installationLabel);
  });

  it("shows distinct invalid and expired code messages", async () => {
    const attempt = await deps.pairing.createAttempt();
    await render();
    await approve("!!!!!!!!");
    expect(container.querySelector("[role=alert]")?.textContent).toContain("pairing code is invalid");
    now = Date.parse(attempt.expiresAt);
    await approve(attempt.code);
    expect(container.querySelector("[role=alert]")?.textContent).toContain("pairing code has expired");
  });

  it("shows loading and a generic retryable error", async () => {
    let fail!: (reason: Error) => void;
    fetchRequest.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await render();
    expect(container.querySelector("[role=status]")?.textContent).toContain("Loading installations");
    await act(async () => { fail(new Error("synthetic internal details")); });
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Try again");
    expect(container.textContent).not.toContain("synthetic internal details");
    await click("Refresh installations");
    expect(container.textContent).toContain("No watches are paired.");
  });
});
