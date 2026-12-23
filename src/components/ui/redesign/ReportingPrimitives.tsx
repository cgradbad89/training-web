"use client";

import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import type { MeasurementCoverage, WithheldMeasurement } from "@/utils/reporting/contracts";
import styles from "./reporting.module.css";

export function ReportingHeading({ title, description, controls }: {
  title: string;
  description?: ReactNode;
  controls?: ReactNode;
}) {
  return (
    <header className={styles.heading}>
      <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
      {controls && <div className={styles.controls}>{controls}</div>}
    </header>
  );
}

export function ReportingSection({ title, description, children }: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={styles.card} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {description && <p>{description}</p>}
      {children}
    </section>
  );
}

export function ReportingPeriodSelector<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className={styles.selector}>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => {
        const selected = options.find((option) => option.value === event.currentTarget.value);
        if (selected) onChange(selected.value);
      }}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  );
}

const availability = {
  measured: "Measured",
  stale: "Stale",
  missing: "Missing",
  pending: "Pending",
  unsupported: "Unsupported",
  unqualified: "Unqualified",
  failed: "Failed",
  withdrawn: "Withdrawn",
} as const;

export type ReportingAvailability = WithheldMeasurement | "measured" | "stale";

export function SourceIndicator({ source, status }: { source?: string; status: ReportingAvailability }) {
  return (
    <span className={styles.indicator} data-status={status}>
      {source && <span>{source}</span>}
      <span>{availability[status]}</span>
    </span>
  );
}

/** Inline evidence for compact lists and summaries. The caller owns qualification. */
export function MeasurementValue({ measurement, coverage }: {
  measurement:
    | { status: "measured" | "stale"; value: ReactNode }
    | { status: WithheldMeasurement };
  coverage?: MeasurementCoverage;
}) {
  return (
    <span data-status={measurement.status}>
      {"value" in measurement && measurement.value}
      {measurement.status === "stale" && " · Stale"}
      {measurement.status === "pending" && <span role="status">Loading…</span>}
      {measurement.status === "failed" && <span role="alert">Unable to load</span>}
      {measurement.status === "missing" && "No observation"}
      {["unqualified", "unsupported", "withdrawn"].includes(measurement.status) && availability[measurement.status]}
      {coverage && <span className="block text-xs font-normal text-textSecondary">
        {coverage.measured < coverage.expected && "Partial · "}{coverage.measured}/{coverage.expected} days
      </span>}
    </span>
  );
}

export function MetricCard({ label, measurement, source, note, compact }: {
  label: string;
  measurement:
    | { status: "measured" | "stale"; value: string | number; unit?: string }
    | { status: WithheldMeasurement };
  source?: string;
  note?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={compact ? styles.compact : styles.card}>
      <div className={styles.metricLabel}>{label}</div>
      {"value" in measurement && (
        <div className={styles.metricValue}>{measurement.value}{measurement.unit && <small> {measurement.unit}</small>}</div>
      )}
      {(source || measurement.status !== "measured") && <SourceIndicator source={source} status={measurement.status} />}
      {note && <p>{note}</p>}
    </div>
  );
}

const statusRole = { loading: "status", empty: undefined, error: "alert", partial: "status" } as const;

export function ReportingStatus({ state, title, description, action }: {
  state: keyof typeof statusRole;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={styles.status} data-state={state} role={statusRole[state]}>
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}

export function ReportingDisclosure({ title, children }: { title: string; children: ReactNode }) {
  return <details className={styles.disclosure}><summary>{title}</summary>{children}</details>;
}

export function ReportingTable({ caption, columns, rows }: {
  caption: string;
  columns: readonly string[];
  rows: readonly { id: string; label: string; cells: readonly ReactNode[] }[];
}) {
  return (
    <div className={styles.tableScroll} role="region" aria-label={caption} tabIndex={0}>
      <table>
        <caption>{caption}</caption>
        <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.id}>
            <th scope="row">{row.label}</th>
            {row.cells.map((cell, index) => <td key={index}>{cell}</td>)}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function ReportingChart({ title, description, chart, table }: {
  title: string;
  description: ReactNode;
  chart: ReactNode;
  table: ReactNode;
}) {
  const id = useId();
  return (
    <figure className={styles.chart} aria-labelledby={id} aria-describedby={`${id}-summary`}>
      <figcaption id={id}>{title}</figcaption>
      <p id={`${id}-summary`}>{description}</p>
      <div className={styles.chartViewport}>{chart}</div>
      <ReportingDisclosure title="View chart data">{table}</ReportingDisclosure>
    </figure>
  );
}

export function ReportingDialog({ title, open, onClose, children, placement = "detail", restoreFocusTo }: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  placement?: "detail" | "sheet";
  restoreFocusTo?: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const sheet = placement === "sheet";

  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;

    const trigger = restoreFocusTo?.current ?? document.activeElement;
    element.showModal();
    if (sheet) element.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        if (sheet) trigger.focus({ preventScroll: true });
        else trigger.focus();
      }
    };
  }, [open, restoreFocusTo, sheet]);

  return (
    <dialog ref={dialog} aria-labelledby={id} className={styles.dialog} data-placement={placement}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={sheet ? (event) => {
        if (event.target !== event.currentTarget) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) onClose();
      } : undefined}
      onKeyDown={sheet ? (event) => {
        if (event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("button, a[href]");
        const first = controls[0];
        const last = controls[controls.length - 1];
        const edge = event.shiftKey ? first : last;
        if (document.activeElement === edge) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      } : undefined}>
      <header>
        <h2 id={id}>{title}</h2>
        <button type="button" aria-label="Close" onClick={onClose}><X size={20} aria-hidden="true" /></button>
      </header>
      <div className={styles.dialogContent}>{children}</div>
    </dialog>
  );
}
