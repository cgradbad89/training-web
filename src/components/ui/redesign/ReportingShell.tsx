"use client";

import { useRef, type ReactNode } from "react";
import { Activity } from "lucide-react";
import { NAV_ITEMS } from "@/components/layout/navItems";
import { MobileTabBar } from "@/components/layout/MobileTabBar";
import { NavigationLinks, type NavigationProps } from "./NavigationLinks";
import styles from "./reporting.module.css";

function DesktopNavigation({ profile, ...props }: NavigationProps & { profile?: ReactNode }) {
  return (
    <aside className={styles.rail}>
      <div className={styles.brand}><Activity size={21} aria-hidden="true" /> Training Web</div>
      <nav aria-label="Primary">
        <ul><NavigationLinks {...props} items={NAV_ITEMS} /></ul>
      </nav>
      {profile && <footer className={styles.profile}>{profile}</footer>}
    </aside>
  );
}

export function ReportingShell({
  appearance = "system",
  application = false,
  profile,
  toolbar,
  children,
  ...navigation
}: NavigationProps & { appearance?: "light" | "dark" | "system"; application?: boolean; profile?: ReactNode; toolbar?: ReactNode; children: ReactNode }) {
  const main = useRef<HTMLElement>(null);
  return (
    <div className={styles.surface} data-appearance={appearance} data-application={application || undefined}>
      <a href="#main-content" className={styles.skip} onClick={(event) => {
        const target = main.current;
        if (!target) return;
        event.preventDefault();
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "start", behavior: "instant" });
      }}>Skip to main content</a>
      <DesktopNavigation {...navigation} profile={profile} />
      <div className={styles.body}>
        {toolbar && <div className={styles.toolbar}>{toolbar}</div>}
        <main ref={main} id="main-content" tabIndex={-1} className={styles.container}>{children}</main>
      </div>
      <MobileTabBar {...navigation} main={main} />
    </div>
  );
}
