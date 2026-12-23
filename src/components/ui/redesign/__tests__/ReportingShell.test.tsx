import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SECONDARY_MOBILE_ITEMS } from "@/components/layout/navItems";
import { ReportingShell } from "../ReportingShell";

describe("mobile More navigation", () => {
  let root: Root;
  let container: HTMLDivElement;
  let breakpoint: EventTarget & { matches: boolean };
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    breakpoint = Object.assign(new EventTarget(), {
      media: "(min-width: 64rem)", matches: false, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(),
    });
    vi.spyOn(window, "matchMedia").mockReturnValue(breakpoint as MediaQueryList);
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

  it("dismisses on selection and focuses the destination main after the route changes", async () => {
    await render("/dashboard");
    const { trigger, dialog } = await openMore();
    const link = dialog.querySelector<HTMLAnchorElement>('a[href="/settings"]')!;
    // React handles the click before the default browser navigation. The
    // fixture drives the resulting pathname independently.
    container.parentElement!.addEventListener("click", (event) => event.preventDefault(), { once: true });
    link.focus();
    await act(async () => link.click());

    expectClosed(trigger, dialog);
    await render("/settings");
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(container.querySelector("main"));
    expect(link.getAttribute("aria-current")).toBe("page");
  });

  it("dismisses an already current link without handing focus to main", async () => {
    await render("/health");
    const { trigger, dialog } = await openMore();
    container.parentElement!.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await act(async () => dialog.querySelector<HTMLAnchorElement>('a[aria-current="page"]')!.click());
    expectClosed(trigger, dialog);
  });

  it("dismisses only clicks on the backdrop and can immediately reopen", async () => {
    await render("/dashboard");
    const { trigger, dialog } = await openMore();
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 250, 390, 400));
    const click = (x: number, y: number) => act(async () => {
      dialog.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: y, bubbles: true }));
    });
    await click(100, 300);
    expect(dialog.open).toBe(true);
    await click(100, 200);
    expectClosed(trigger, dialog);
    await openMore();
    await click(100, 200);
    expectClosed(trigger, dialog);
  });

  it("focuses Close first, then follows the inventory order and wraps at both ends", async () => {
    await render("/workout/fixture/0/1");
    const { dialog } = await openMore();
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>("button, a[href]"));
    expect(controls.map((element) => element.getAttribute("href")))
      .toEqual([null, ...SECONDARY_MOBILE_ITEMS.map(({ href }) => href)]);
    expect(document.activeElement).toBe(controls[0]);
    expect(dialog.querySelector("a[aria-current=location]")?.getAttribute("href")).toBe("/plans");
    const tab = (shiftKey: boolean) => act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Tab", shiftKey, bubbles: true, cancelable: true,
      }));
    });
    await tab(true);
    expect(document.activeElement).toBe(controls.at(-1));
    await tab(false);
    expect(document.activeElement).toBe(controls[0]);
  });

  it("closes when crossing lg and does not reopen on return to the mobile width", async () => {
    await render("/dashboard");
    const { trigger, dialog } = await openMore();
    expect(window.matchMedia).toHaveBeenCalledWith("(min-width: 64rem)");
    const resize = (desktop: boolean) => act(async () => {
      breakpoint.matches = desktop;
      breakpoint.dispatchEvent(new Event("change"));
    });
    await resize(true);
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(container.querySelector("main"));
    await resize(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(dialog.open).toBe(false);
  });

  it("keeps native history traversal separate from a pending More selection", async () => {
    await render("/dashboard");
    const { trigger, dialog } = await openMore();
    container.parentElement!.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await act(async () => dialog.querySelector<HTMLAnchorElement>('a[href="/health"]')!.click());
    window.dispatchEvent(new Event("popstate"));
    await render("/health");
    expectClosed(trigger, dialog);
  });

  it("offers a skip link before navigation and preserves URL and history when activated", async () => {
    await render("/runs/example");
    const skip = container.querySelector<HTMLAnchorElement>("a")!;
    const main = container.querySelector("main")!;
    const url = location.href;
    const length = history.length;
    expect(skip.textContent).toBe("Skip to main content");
    expect(skip.hash).toBe("#main-content");
    expect(main.tabIndex).toBe(-1);
    await act(async () => skip.click());
    expect(document.activeElement).toBe(main);
    expect(location.href).toBe(url);
    expect(history.length).toBe(length);
  });
});
