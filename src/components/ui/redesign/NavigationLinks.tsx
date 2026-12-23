import type { ReactNode } from "react";
import { currentNavItem, type NavItem } from "@/components/layout/navItems";
import styles from "./reporting.module.css";

export type RenderNavigationLink = (props: {
  item: NavItem;
  current: "page" | "location" | undefined;
  children: ReactNode;
  onSelect?: (following: boolean) => void;
}) => ReactNode;

export type NavigationProps = {
  pathname: string;
  renderLink?: RenderNavigationLink;
};

export function NavigationLinks({
  items,
  pathname,
  renderLink,
  onSelect,
  mobile = false,
}: NavigationProps & {
  items: NavItem[];
  onSelect?: (href: string, following: boolean) => void;
  mobile?: boolean;
}) {
  const active = currentNavItem(pathname);
  return items.map((item) => {
    const Icon = item.icon;
    const current = active === item ? (pathname === item.href ? "page" : "location") : undefined;
    const select = onSelect && ((following: boolean) => onSelect(item.href, following));
    const children = (
      <>
        <span aria-hidden="true"><Icon size={19} /></span>
        {mobile && item.mobileLabel ? (
          <>
            <span className={styles.fullLabel}>{item.mobileLabel}</span>
            <span className={styles.shortLabel}>{item.shortLabel}
              <span className={styles.visuallyHidden}> ({item.mobileLabel})</span>
            </span>
          </>
        ) : <span>{item.label}</span>}
      </>
    );
    return (
      <li key={item.href}>
        {renderLink ? renderLink({ item, current, children, onSelect: select }) : (
          <a href={item.href} aria-current={current} onClick={(event) => {
            if (!event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) select?.(true);
          }}>
            {children}
          </a>
        )}
      </li>
    );
  });
}
