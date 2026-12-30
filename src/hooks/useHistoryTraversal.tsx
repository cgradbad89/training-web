"use client";

import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from "react";

// Local types for browsers exposing the Navigation API ahead of lib.dom.
interface Traversal extends Event {
  navigationType: string;
  destination: { sameDocument: boolean; key: string };
}
interface BrowserNavigation extends EventTarget {
  traverseTo(key: string): { finished: Promise<unknown> };
}

type PopGuard = (event: PopStateEvent) => void;
type RegisterGuard = (handler: PopGuard) => () => void;
const TraversalContext = createContext<RegisterGuard | null>(null);

/** Install at initial hydration, before the router subscribes. Some engines
 * dispatch window listeners in registration order even for capture handlers. */
export function HistoryTraversalProvider({ children }: { children: ReactNode }) {
  const guard = useRef<PopGuard | null>(null);
  const register = useCallback<RegisterGuard>((handler) => {
    guard.current = handler;
    return () => {
      if (guard.current === handler) guard.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const onPop = (event: PopStateEvent) => guard.current?.(event);
    window.addEventListener("popstate", onPop, true);
    return () => window.removeEventListener("popstate", onPop, true);
  }, []);
  return <TraversalContext.Provider value={register}>{children}</TraversalContext.Provider>;
}

/** Keep the current editor mounted until its existing discard dialog resolves.
 * No extra history entry on edit, save or cancellation. Hard navigations use
 * the separate beforeunload guard. */
export function useHistoryTraversal(
  dirty: boolean,
  saving: boolean,
  guard: (resume: () => void) => void,
) {
  const register = useContext(TraversalContext);
  const leaving = useRef(false);
  useLayoutEffect(() => {
    if (!dirty && !saving) return;
    const nav = (window as Window & { navigation?: BrowserNavigation }).navigation;
    const editorUrl = location.href;
    const editorState = history.state;

    function navigate(event: Event) {
      const { navigationType, destination } = event as Traversal;
      if (!nav || navigationType !== "traverse" || !destination.sameDocument ||
          !event.cancelable || event.defaultPrevented || leaving.current) return;
      event.preventDefault();
      if (!saving) guard(() => {
        void nav.traverseTo(destination.key).finished.catch(() => { leaving.current = false; });
      });
    }

    // Older engines and non-cancelable gestures reach popstate after the URL
    // changes. Restore the editor before the App Router sees the traversal.
    function pop(event: PopStateEvent) {
      if (leaving.current) {
        leaving.current = false;
        return;
      }
      if (location.href === editorUrl) return;
      event.stopImmediatePropagation();
      history.pushState(editorState, "", editorUrl);
      if (!saving) guard(() => history.back());
    }

    nav?.addEventListener("navigate", navigate);
    const unregister = register?.(pop);
    return () => {
      nav?.removeEventListener("navigate", navigate);
      unregister?.();
      leaving.current = false;
    };
  }, [dirty, saving, guard, register]);

  // Includes the page's Back button, which already asks before calling back().
  return (confirm: () => void) => {
    if (saving) return;
    leaving.current = true;
    confirm();
  };
}
