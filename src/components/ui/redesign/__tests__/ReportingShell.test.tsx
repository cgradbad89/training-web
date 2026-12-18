import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReportingShell } from "../ReportingShell";

describe("mobile More navigation", () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(window, "matchMedia").mockImplementation((media) => Object.assign(new EventTarget(), {
      media, matches: false, onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function render(pathname: string) {
    return act(async () => {
      root.render(<ReportingShell pathname={pathname}>Report</ReportingShell>);
    });
  }

  async function openMore() {
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    const dialog = container.querySelector<HTMLDialogElement>("dialog")!;
    trigger.focus();
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.open).toBe(true);
    return { trigger, dialog };
  }

  function expectClosed(trigger: HTMLButtonElement, dialog: HTMLDialogElement) {
    expect(dialog.open).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  }

  it("dismisses after an external route change and stays closed when the original pathname returns", async () => {
    await render("/dashboard");
    const { trigger, dialog } = await openMore();
    const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    close.focus();
    expect(document.activeElement).toBe(close);

    await render("/dashboard");
    expect(dialog.open).toBe(true);
    await render("/health");
    expectClosed(trigger, dialog);
    expect(trigger.dataset.active).toBe("true");

    await render("/dashboard");
    expectClosed(trigger, dialog);
  });

  it("dismisses on Escape and restores focus to More", async () => {
    await render("/dashboard");
    const { trigger, dialog } = await openMore();
    dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.focus();
    // The browser presents Escape to a modal dialog as a cancel event.
    const cancel = new Event("cancel", { cancelable: true });
    await act(async () => { dialog.dispatchEvent(cancel); });

    expect(cancel.defaultPrevented).toBe(true);
    expectClosed(trigger, dialog);
  });

  it("dismisses on link selection before the route update and restores focus to More", async () => {
    await render("/dashboard");
    const { trigger, dialog } = await openMore();
    const link = dialog.querySelector<HTMLAnchorElement>('a[href="/settings"]')!;
    link.addEventListener("click", (event) => event.preventDefault());
    link.focus();
    await act(async () => link.click());

    expectClosed(trigger, dialog);
    await render("/settings");
    expectClosed(trigger, dialog);
    expect(link.getAttribute("aria-current")).toBe("page");
  });
});
