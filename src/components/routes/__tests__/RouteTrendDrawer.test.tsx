import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RouteTrendDrawer } from "../RouteTrendDrawer";
import { activity } from "@/utils/reporting/__tests__/fixtures";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

it("shows scoped ranks and weighted pace while leaving unpaced runs navigable", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const opener = document.body.appendChild(document.createElement("button"));
  opener.focus();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const remember = vi.fn();
  const close = vi.fn();
  const date = new Date(2026, 4, 6, 9);
  const runs = [
    { runId: "fast", date: "2026-05-06", paceSeconds: 480, distanceMiles: 4, load: null },
    { runId: "slow", date: "2026-05-07", paceSeconds: 600, distanceMiles: 5, load: null },
  ];

  try {
    await act(async () => root.render(<RouteTrendDrawer distanceMiles={4} runs={runs}
      members={[activity("fast", date), activity("slow", date), activity("unpaced/raw", date)]}
      weightedPace={(4 * 480 + 5 * 600) / 9} onRunNavigate={remember} onClose={close} />));
    const drawer = host.querySelector('[role="dialog"]')!;
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
    expect(drawer.textContent).toContain("Weighted pace 9:07 /mi · Pace for 2 of 3 runs");
    const labels = [...drawer.querySelectorAll("button")].map((button) => button.textContent ?? "");
    expect(labels.find((label) => label.startsWith("#1"))).toContain("8:00 /mi");
    expect(labels.find((label) => label.startsWith("#2"))).toContain("10:00 /mi");
    expect(drawer.querySelector('a[href="/runs/unpaced%2Fraw"]')).toBeTruthy();

    const ranked = [...drawer.querySelectorAll("button")].find((button) => button.textContent?.startsWith("#1"))!;
    await act(async () => ranked.click());
    expect(remember).toHaveBeenCalledOnce();
    expect(navigation.push).toHaveBeenCalledWith("/runs/fast");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    expect(document.activeElement).toBe(opener);
    host.remove();
    opener.remove();
    vi.unstubAllGlobals();
  }
});
