import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAVE_UNCONFIRMED as MESSAGE, useSaveWithFeedback } from "../useSaveWithFeedback";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<R>() {
  let resolve!: (value: R) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<R>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe("useSaveWithFeedback", () => {
  const save = vi.fn<(value: string) => Promise<number>>();
  const onSaved = vi.fn<(result: number, value: string) => void>();
  const rendered = vi.fn<(result: ReturnType<typeof useSaveWithFeedback<string, number>>) => void>();
  const latest = () => rendered.mock.lastCall![0];
  let root: Root;
  let logged: ReturnType<typeof vi.spyOn>;

  function Probe({ timeLimitMs }: { timeLimitMs?: number }) {
    rendered(useSaveWithFeedback<string, number>(save, { onSaved, message: MESSAGE, timeLimitMs }));
    return null;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    save.mockReset();
    onSaved.mockReset();
    rendered.mockReset();
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => {
    act(() => root.unmount());
    logged.mockRestore();
    vi.useRealTimers();
  });

  const mount = (timeLimitMs?: number) => act(() => root.render(<Probe timeLimitMs={timeLimitMs} />));
  const start = (value: string) => act(async () => { void latest().run(value); });

  it("reports saving, then passes the result and value to onSaved", async () => {
    const write = deferred<number>();
    save.mockReturnValue(write.promise);
    mount();
    await start("a");
    expect(latest().saving).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();

    await act(async () => write.resolve(7));
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(7, "a");
    expect(latest()).toMatchObject({ saving: false, error: null });
    expect(logged).not.toHaveBeenCalled();
  });

  it("shows only the fixed message after a rejection and logs the cause", async () => {
    const cause = new Error("Workout update unconfirmed");
    save.mockRejectedValue(cause);
    mount();
    await act(async () => { await expect(latest().run("a")).resolves.toBeUndefined(); });
    expect(latest()).toMatchObject({ saving: false, error: MESSAGE });
    expect(onSaved).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledExactlyOnceWith(cause);
  });

  it("ignores a second call while one is in flight", async () => {
    const write = deferred<number>();
    save.mockReturnValue(write.promise);
    mount();
    // Same tick, before the saving state can render, and again after it has.
    await act(async () => { void latest().run("a"); void latest().run("b"); });
    await start("c");
    expect(save.mock.calls).toEqual([["a"]]);
    await act(async () => write.resolve(1));
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(1, "a");
  });

  it("clears the error when a retry starts", async () => {
    const retry = deferred<number>();
    save.mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce(retry.promise);
    mount();
    await start("a");
    expect(latest().error).toBe(MESSAGE);
    await start("a");
    expect(latest()).toMatchObject({ saving: true, error: null });
    await act(async () => retry.resolve(2));
    expect(latest()).toMatchObject({ saving: false, error: null });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(2, "a");
  });

  it("releases the control at the time limit and accepts a late success of the newest run only", async () => {
    const first = deferred<number>();
    const second = deferred<number>();
    save.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mount(10_000);
    await start("a");
    await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
    expect(latest()).toMatchObject({ saving: true, error: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(latest()).toMatchObject({ saving: false, error: MESSAGE });

    await start("b");
    await act(async () => first.resolve(1));
    expect(latest()).toMatchObject({ saving: true, error: null });
    expect(onSaved).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(latest().error).toBe(MESSAGE);
    await act(async () => second.resolve(2));
    expect(latest()).toMatchObject({ saving: false, error: null });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(2, "b");
  });

  it("does nothing after unmount", async () => {
    const write = deferred<number>();
    save.mockReturnValue(write.promise);
    mount(10_000);
    await start("a");
    const before = rendered.mock.calls.length;
    act(() => root.unmount());
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); write.resolve(1); });
    expect(onSaved).not.toHaveBeenCalled();
    expect(rendered).toHaveBeenCalledTimes(before);
    root = createRoot(document.createElement("div"));
  });
});
