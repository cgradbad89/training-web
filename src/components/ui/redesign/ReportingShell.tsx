"use client";

import { useEffect, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  NAV_ITEMS,
  PRIMARY_MOBILE_ITEMS,
  SECONDARY_MOBILE_ITEMS,
  type NavItem,
} from "@/components/layout/navItems";
import { ReportingDialog } from "./ReportingPrimitives";
import styles from "./reporting.module.css";

type Appearance = "light" | "dark" | "system";
type LinkProps = {
  item: NavItem;
  current: boolean;
  onSelect?: () => void;
};
type NavigationProps = {
  pathname: string;
  renderLink?: (props: LinkProps) => ReactNode;
};

function isCurrent(pathname: string, item: NavItem) {
  return pathname === item.href || pathname.startsWith(item.href + "/");
}

/** Link injection lets the owning layout keep its existing router and instrumentation. */
function NavigationItems({
  items,
  pathname,
  renderLink,
  onSelect,
}: NavigationProps & { items: NavItem[]; onSelect?: () => void }) {
  return items.map((item) => {
    const Icon = item.icon;
    const current = isCurrent(pathname, item);
    return (
      <li key={item.href}>
        {renderLink ? renderLink({ item, current, onSelect }) : (
          <a href={item.href} aria-current={current ? "page" : undefined} onClick={onSelect}>
            <span aria-hidden="true"><Icon size={19} /></span>
            <span>{item.label}</span>
          </a>
        )}
      </li>
    );
  });
}

function DesktopNavigation(props: NavigationProps) {
  return (
    <aside className={styles.rail}>
      <div className={styles.brand}>Training Web</div>
      <nav aria-label="Primary">
        <ul><NavigationItems {...props} items={NAV_ITEMS} /></ul>
      </nav>
    </aside>
  );
}

function MobileNavigation(props: NavigationProps) {
  const [more, setMore] = useState(false);
  const activeInMore = SECONDARY_MOBILE_ITEMS.some((item) => isCurrent(props.pathname, item));

  useEffect(() => {
    if (!more) return;
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setMore(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    closeOnDesktop();
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [more]);

  return (
    <>
      <nav className={styles.mobile} aria-label="Primary">
        <ul>
          <NavigationItems {...props} items={PRIMARY_MOBILE_ITEMS} />
          <li>
            <button type="button" aria-haspopup="dialog" aria-expanded={more} data-active={activeInMore}
              onClick={() => setMore(true)}>
              <MoreHorizontal size={22} aria-hidden="true" /> More
            </button>
          </li>
        </ul>
      </nav>
      <ReportingDialog open={more} onClose={() => setMore(false)} title="More navigation" placement="sheet">
        <nav className={styles.more} aria-label="More">
          <ul><NavigationItems {...props} items={SECONDARY_MOBILE_ITEMS} onSelect={() => setMore(false)} /></ul>
        </nav>
      </ReportingDialog>
    </>
  );
}

export function ReportingShell({
  appearance = "system",
  toolbar,
  children,
  ...navigation
}: NavigationProps & { appearance?: Appearance; toolbar?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.surface} data-appearance={appearance}>
      <DesktopNavigation {...navigation} />
      <div className={styles.body}>
        {toolbar && <div className={styles.toolbar}>{toolbar}</div>}
        <main className={styles.container}>{children}</main>
      </div>
      <MobileNavigation {...navigation} />
    </div>
  );
}
