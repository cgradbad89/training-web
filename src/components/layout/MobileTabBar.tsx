"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MoreHorizontal } from "lucide-react";
import { flushSync } from "react-dom";
import {
  PRIMARY_MOBILE_ITEMS,
  SECONDARY_MOBILE_ITEMS,
  currentNavItem,
} from "@/components/layout/navItems";
import { NavigationLinks, type NavigationProps } from "@/components/ui/redesign/NavigationLinks";
import { ReportingDialog } from "@/components/ui/redesign/ReportingPrimitives";
import styles from "@/components/ui/redesign/reporting.module.css";

const desktopBreakpoint = "(min-width: 64rem)";

// The measured border box includes the bottom safe area. Use the same value
// for normal document clearance and native focus/scroll placement.
function useMobileClearance(bar: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    const root = document.documentElement;
    const measure = () => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) root.style.setProperty("--tw-nav-height", `${height}px`);
      else root.style.removeProperty("--tw-nav-height");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element, { box: "border-box" });
    return () => {
      observer.disconnect();
      root.style.removeProperty("--tw-nav-height");
    };
  }, [bar]);
}

export function MobileTabBar({ pathname, renderLink, main }: NavigationProps & {
  main: RefObject<HTMLElement | null>;
}) {
  const bar = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pendingDestination = useRef<string | null>(null);
  const desktopDismissal = useRef(false);
  const [openPathname, setOpenPathname] = useState<string | null>(null);
  const open = openPathname === pathname;
  if (openPathname !== null && !open) setOpenPathname(null);

  const active = currentNavItem(pathname);
  const activeInMore = active && SECONDARY_MOBILE_ITEMS.includes(active) ? active : undefined;
  useMobileClearance(bar);

  useEffect(() => {
    const clear = () => { pendingDestination.current = null; };
    window.addEventListener("popstate", clear);
    return () => window.removeEventListener("popstate", clear);
  }, []);

  useEffect(() => {
    const destination = pendingDestination.current;
    pendingDestination.current = null;
    if (destination === pathname) main.current?.focus({ preventScroll: true });
  }, [pathname, main]);

  useEffect(() => {
    if (!open) {
      if (desktopDismissal.current) {
        desktopDismissal.current = false;
        main.current?.focus({ preventScroll: true });
      }
      return;
    }
    const desktop = window.matchMedia(desktopBreakpoint);
    const closeOnDesktop = () => {
      if (desktop.matches) {
        desktopDismissal.current = true;
        setOpenPathname(null);
      }
    };
    desktop.addEventListener("change", closeOnDesktop);
    closeOnDesktop();
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [open, main]);

  function selectDestination(href: string, following: boolean) {
    if (!following) {
      // Close the native sheet and restore More before the discard dialog
      // captures its opener. Otherwise Cancel targets the now-hidden link.
      flushSync(() => setOpenPathname(null));
      return;
    }
    if (href !== pathname) pendingDestination.current = href;
    setOpenPathname(null);
  }

  return (
    <>
      <nav ref={bar} className={styles.mobile} aria-label="Primary">
        <ul>
          <NavigationLinks pathname={pathname} renderLink={renderLink} items={PRIMARY_MOBILE_ITEMS} mobile />
          <li>
            <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open}
              aria-label={activeInMore ? `More, current section: ${activeInMore.label}` : undefined}
              data-active={!!activeInMore} onClick={() => setOpenPathname(pathname)}>
              <MoreHorizontal size={22} aria-hidden="true" /> More
            </button>
          </li>
        </ul>
      </nav>
      <ReportingDialog open={open} onClose={() => setOpenPathname(null)}
        title="More navigation" placement="sheet" restoreFocusTo={trigger}>
        <nav className={styles.more} aria-label="More">
          <ul>
            <NavigationLinks pathname={pathname} renderLink={renderLink}
              items={SECONDARY_MOBILE_ITEMS} onSelect={selectDestination} />
          </ul>
        </nav>
      </ReportingDialog>
    </>
  );
}
