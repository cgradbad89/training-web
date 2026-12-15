"use client";

import { ActionDialog } from "@/components/ui/redesign/ActionDialog";
import React, { useState, useEffect } from "react";
import { X, Download, AlertCircle } from "lucide-react";
import { type HealthWorkout } from "@/types/healthWorkout";
import {
  type TimeRange,
  filterByTimeRange,
  generateWorkoutsCsv,
  generateRunsCsv,
  downloadCsv,
} from "@/utils/exportCsv";
import { fetchSplitsForRuns } from "@/services/bulkExport";

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  type: "runs" | "workouts";
  data: HealthWorkout[];
  week?: string;
  uid: string | null;
  maxHr: number;
  restingHr: number;
}

const OPTIONS: { value: TimeRange; label: string }[] = [
  { value: "all_time", label: "Current selection" },
  { value: "30_days", label: "Last 30 Days" },
  { value: "90_days", label: "Last 90 Days" },
  { value: "6_months", label: "Last 6 Months" },
  { value: "ytd", label: "Year to Date" },
];

export function ExportModal({
  isOpen,
  onClose,
  type,
  data,
  week,
  uid,
  maxHr,
  restingHr,
}: ExportModalProps) {
  const [selectedRange, setSelectedRange] = useState<TimeRange>("all_time");
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [totalToProcess, setTotalToProcess] = useState(0);

  // Lock body scroll when open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
      // Reset state when closed
      setSelectedRange("all_time");
      setIsExporting(false);
      setProgress(0);
      setTotalToProcess(0);
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleExport = async () => {
    setIsExporting(true);
    setProgress(0);
    setTotalToProcess(0);

    try {
      const filteredData = week ? data : filterByTimeRange(data, selectedRange);
      const filename = `${type}_export_${week ?? selectedRange}.csv`;

      if (type === "workouts") {
        const csv = generateWorkoutsCsv(filteredData, maxHr, restingHr, false);
        downloadCsv(filename, csv);
      } else {
        if (!uid) throw new Error("User not authenticated");

        // Fetch splits for runs
        const splitsMap = await fetchSplitsForRuns(
          filteredData,
          uid,
          (completed, total) => {
            setProgress(completed);
            setTotalToProcess(total);
          }
        );

        const csv = generateRunsCsv(filteredData, splitsMap, maxHr, restingHr, false);
        downloadCsv(filename, csv);
      }
      onClose();
    } catch (error) {
      console.error("Export failed:", error);
      alert("Failed to export data. Please try again.");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <ActionDialog title={type === "runs" ? "Export Runs" : "Export Workouts"} busy={isExporting}
      onClose={onClose} dismissOnBackdrop>
      <div
        className="w-full max-w-sm rounded-2xl bg-card p-6 shadow-xl border border-border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-textPrimary">
            Export {type === "runs" ? "Runs" : "Workouts"}
          </h2>
          {!isExporting && (
            <button
              onClick={onClose}
              aria-label="Close export"
              className="p-1.5 text-textSecondary hover:bg-surface rounded-lg transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="mb-6 space-y-3">
          {week ? (
            <p className="text-sm text-textSecondary">
              Export {data.length} {data.length === 1 ? type.slice(0, -1) : type} from the week of {week}.
            </p>
          ) : <>
            <p className="text-sm text-textSecondary">
              Export the current selection or choose a shorter time frame.
            </p>
            <div className="space-y-2">
              {OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                    selectedRange === opt.value
                      ? "border-primary bg-primary/5"
                      : "border-border hover:bg-surface"
                  } ${isExporting ? "opacity-50 cursor-not-allowed" : ""}`}
                >
                  <input
                    type="radio"
                    name="timeRange"
                    value={opt.value}
                    checked={selectedRange === opt.value}
                    onChange={() => setSelectedRange(opt.value)}
                    disabled={isExporting}
                    className="w-4 h-4 text-primary bg-surface border-border focus:ring-primary focus:ring-2"
                  />
                  <span className="text-sm font-medium text-textPrimary">
                    {opt.label}
                  </span>
                </label>
              ))}
            </div>

            {type === "runs" && selectedRange === "all_time" && (
              <div className="flex items-start gap-2 mt-4 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
                <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  Fetching pace and heart rate splits for the selected runs may take a moment.
                </p>
              </div>
            )}
          </>}
        </div>

        {isExporting && type === "runs" && totalToProcess > 0 && (
          <div className="mb-6 space-y-2">
            <div className="flex justify-between text-xs text-textSecondary font-medium">
              <span>Fetching run details...</span>
              <span>
                {progress} / {totalToProcess}
              </span>
            </div>
            <div className="h-2 bg-surface rounded-full overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-300 ease-out"
                style={{
                  width: `${(progress / totalToProcess) * 100}%`,
                }}
              />
            </div>
          </div>
        )}

        <button
          onClick={handleExport}
          disabled={isExporting}
          className="w-full flex items-center justify-center gap-2 py-2.5 bg-primary text-white text-sm font-bold rounded-xl hover:bg-primary/90 disabled:opacity-50 transition-colors"
        >
          {isExporting ? (
            <span className="flex items-center gap-2">
              <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              Generating...
            </span>
          ) : (
            <>
              <Download className="w-4 h-4" />
              Export CSV
            </>
          )}
        </button>
      </div>
    </ActionDialog>
  );
}
