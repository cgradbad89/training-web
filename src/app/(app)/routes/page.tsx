"use client";

import { requiresPublishedDetail } from "@/utils/workoutAnalysisRevision";
import React, { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { ChevronDown, ChevronUp, Map as MapIcon, Plus, Trash2 } from "lucide-react";

import { EmptyState } from "@/components/ui/EmptyState";
import { RoutesSkeleton } from "./RoutesSkeleton";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import type { GeometryPoint } from "@/types/workoutDetail";
import { hasViewableRoute } from "@/utils/routeAvailability";
import { getRoutePoints } from "@/utils/routeCache";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type CreatedRoute } from "@/types/createdRoute";
import {
  fetchCreatedRoutes,
  saveCreatedRoute,
  updateCreatedRoute,
  deleteCreatedRoute,
} from "@/services/createdRoutes";
import { formatPace, formatDuration } from "@/utils/pace";
// Clustering now lives in src/utils/routeClustering.ts (extracted verbatim)
// so the Run Detail page reuses the exact same grouping.
import {
  clusterRoutesGeographic,
  type RouteCluster,
} from "@/utils/routeClustering";
import { toMatchedRunSummaries } from "@/utils/routePerformance";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import {
  readActivityReportReturn,
  rememberActivityReportReturn,
  restoreActivityReportPosition,
  type ActivityReportPosition,
} from "@/utils/reporting/activityReportReturn";
import { reportableRoutePace, reportRoutes, type ReportedRoute } from "@/utils/reporting/routeReporting";

import { CreatedRouteCanvas } from "@/components/CreatedRouteCanvas";
import { CreatedRouteDetailModal } from "@/components/CreatedRouteDetailModal";
import { keepActivityDialogFocus, useActivityDialogFocus } from "@/components/ui/redesign/weekly/useActivityDialogFocus";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import { Chip, Tile, TileGrid, cardClass, primaryButtonClass, secondaryButtonClass, segmentButtonClass, segmentGroupClass, selectClass } from "@/components/secondary/SurfacePrimitives";

const RunMap = dynamic(() => import("@/components/RunMap"), { ssr: false });
const RouteDrawModal = dynamic(() => import("@/components/RouteDrawModal"), { ssr: false });

// Recharts-backed route trend views are lazy-loaded (client-only) so the routes
// route ships less JS up front. The inline sparkline uses a short ChartSkeleton
// placeholder; the on-demand trend drawer is a modal, so it loads with no
// placeholder (nothing should occupy page flow before it opens).
const RouteTrendSparkline = dynamic(
  () =>
    import("@/components/routes/RouteTrendSparkline").then(
      (m) => m.RouteTrendSparkline,
    ),
  { ssr: false, loading: () => <ChartSkeleton height={48} /> },
);
const RouteTrendDrawer = dynamic(
  () =>
    import("@/components/routes/RouteTrendDrawer").then(
      (m) => m.RouteTrendDrawer,
    ),
  { ssr: false },
);

// ─── Distance Filter ─────────────────────────────────────────────────────────

type DistanceFilter = "all" | "<3" | "3-5" | "5-8" | "8-10" | "10+";
type RoutesTab = "recorded" | "created";
type RoutePanelIntent = { kind: "map" | "trend"; id: string };
type RoutesScope = { year: string; month?: string; filter: DistanceFilter; search?: string; openSimilar?: string; panel?: RoutePanelIntent };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Inclusive device-local reporting period for the recorded-year and month
 *  filters (TW-03B-10). A period that includes today is labelled partial. */
function routePeriodLabel(year: string, month: string, now = new Date()): string {
  if (year === "all") return "All recorded years";
  const y = Number(year);
  const m = month === "all" ? null : Number(month) - 1;
  const start = new Date(y, m ?? 0, 1);
  const end = m === null ? new Date(y, 11, 31) : new Date(y, m + 1, 0);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const format = (date: Date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  if (start > today) return `${format(start)} – ${format(end)} · future period`;
  return end > today ? `${format(start)} – ${format(today)} · through today` : `${format(start)} – ${format(end)}`;
}
type SelectedRoutePanel = { id: string; returnPosition?: ActivityReportPosition };

function paceLabel(seconds: number | null) {
  return seconds == null ? "—" : `${formatPace(seconds)} /mi`;
}

const FILTERS: { key: DistanceFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "<3", label: "Under 3mi" },
  { key: "3-5", label: "3\u20135mi" },
  { key: "5-8", label: "5\u20138mi" },
  { key: "8-10", label: "8\u201310mi" },
  { key: "10+", label: "10+ mi" },
];

function matchesFilter(miles: number, filter: DistanceFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "<3":
      return miles < 3;
    case "3-5":
      return miles >= 3 && miles < 5;
    case "5-8":
      return miles >= 5 && miles < 8;
    case "8-10":
      return miles >= 8 && miles < 10;
    case "10+":
      return miles >= 10;
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatShortDate(d: Date): string {
  return new Date(d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

// ─── Route Card ──────────────────────────────────────────────────────────────

interface RouteCardProps {
  cluster: ReportedRoute;
  maxHr: number;
  restingHr: number;
  onViewMap: () => void;
  onOpenTrend: () => void;
  onOpenRun: (runId: string) => void;
  restoreSimilar: boolean;
}

function routeLabel(group: ReportedRoute) {
  return group.lastRun.customTitle?.trim() || group.lastRun.displayType?.trim() || "Recorded route";
}

function RouteCard({
  cluster,
  maxHr,
  restingHr,
  onViewMap,
  onOpenTrend,
  onOpenRun,
  restoreSimilar,
}: RouteCardProps) {
  const [showSimilar, setShowSimilar] = useState(restoreSimilar);
  const run = cluster.representativeRun;
  const otherRuns = cluster.allRuns.slice(1);

  // In-memory rows for the sparkline (already-loaded workouts — no new reads).
  const matchedSummaries = useMemo(
    () => toMatchedRunSummaries(cluster.allRuns.filter((member) => reportableRoutePace(member) !== null), maxHr, restingHr),
    [cluster, maxHr, restingHr]
  );

  return (
    <div data-route-group={cluster.id} className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card">
      {/* Card body opens the pace-trend drawer; View Map and the similar-runs
          expander keep their own actions. No preview GPS or tiles are loaded. */}
      <div className="p-4 flex flex-col gap-3 cursor-pointer" onClick={onOpenTrend}>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <h2 className="min-w-0 flex-[1_1_10rem] text-lg font-semibold text-textPrimary [overflow-wrap:break-word]">{routeLabel(cluster)}</h2>
          <Chip>{cluster.distanceMiles.toFixed(1)} mi</Chip>
        </div>
        <p className="-mt-2 text-sm text-textSecondary">
          {cluster.allRuns.length} {cluster.allRuns.length === 1 ? "run" : "runs"} · {cluster.totalMiles.toFixed(1)} mi total
        </p>
        <TileGrid columns={4}>
          <Tile label="Best Pace" value={paceLabel(reportableRoutePace(run))} />
          <Tile label="Weighted pace" value={paceLabel(cluster.weightedPaceSeconds)} />
          <Tile label="Best run HR" value={run.avgHeartRate ? `${Math.round(run.avgHeartRate)} bpm` : "—"} />
          <Tile label="Last Run" value={formatShortDate(cluster.lastRun.startDate)} />
        </TileGrid>

        {/* Pace trend sparkline (renders only with ≥3 runs in window) */}
        {matchedSummaries.length >= 3 ? <RouteTrendSparkline runs={matchedSummaries} /> : (
          <p className="text-xs text-textSecondary">Pace trend needs at least three paced runs.</p>
        )}
        {cluster.pacedCount < cluster.allRuns.length && (
          <p className="text-xs text-textSecondary">Pace available for {cluster.pacedCount} of {cluster.allRuns.length} runs.</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" data-activity-return={`route-trend:${cluster.id}`}
          onClick={(event) => {
            event.stopPropagation();
            event.currentTarget.focus({ preventScroll: true });
            onOpenTrend();
          }}
          className="min-h-11 rounded-lg px-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary">
          View pace trend and runs
        </button>

        <button
          type="button"
          data-activity-return={`route-map:${cluster.id}`}
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.focus({ preventScroll: true });
            onViewMap();
          }}
          className={secondaryButtonClass}
        >
          <MapIcon size={16} aria-hidden="true" />
          View Map
        </button>
        </div>

        {/* Similar runs */}
        {otherRuns.length > 0 && (
          <div className="border-t border-border pt-2">
            <button
              type="button"
              aria-expanded={showSimilar}
              onClick={(e) => {
                e.stopPropagation();
                setShowSimilar(!showSimilar);
              }}
              className="flex min-h-11 w-full items-center gap-1 rounded-lg text-sm text-textSecondary transition-colors hover:text-textPrimary"
            >
              {showSimilar ? (
                <ChevronUp size={14} />
              ) : (
                <ChevronDown size={14} />
              )}
              {otherRuns.length} similar{" "}
              {otherRuns.length === 1 ? "run" : "runs"}
            </button>
            {showSimilar && (
              <div className="mt-2 flex flex-col gap-1.5">
                {otherRuns.map((r) => (
                  <button
                    key={r.workoutId}
                    data-activity-return={`route-run:${r.workoutId}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenRun(r.workoutId);
                    }}
                    type="button"
                    className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-sm transition-colors hover:bg-surface"
                  >
                    <span className="text-textPrimary">
                      {formatShortDate(r.startDate)} · {activitySourceLabel(r)}
                    </span>
                    <span className="text-textSecondary tabular-nums">
                      {paceLabel(reportableRoutePace(r))}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Route Detail Modal ──────────────────────────────────────────────────────

interface RouteDetailModalProps {
  cluster: ReportedRoute;
  uid: string;
  onClose: () => void;
  onUseAsTemplate: (points: GeometryPoint[]) => void;
  onOpenRun: (runId: string, panel: HTMLElement | null) => void;
  returnPosition?: ActivityReportPosition;
}

function RouteDetailModal({ cluster, uid, onClose, onUseAsTemplate, onOpenRun, returnPosition }: RouteDetailModalProps) {
  const run = cluster.representativeRun;
  const [routePoints, setRoutePoints] = useState<GeometryPoint[]>([]);
  const [routeLoading, setRouteLoading] = useState(true);
  const [routeError, setRouteError] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const restored = useRef(false);
  useActivityDialogFocus(true, dialog);
  useEffect(() => {
    if (!returnPosition || routeLoading || restored.current) return;
    restored.current = true;
    restoreActivityReportPosition(returnPosition, closeButton.current);
  }, [returnPosition, routeLoading]);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const acquisition = requiresPublishedDetail(run)
      ? getRoutePoints(uid, run.workoutId, { workout: run, geometryOnly: true })
      : getRoutePoints(uid, run.workoutId);
    acquisition.then((pts) => { if (!cancelled) setRoutePoints(pts); })
      .catch(() => { if (!cancelled) setRouteError(true); })
      .finally(() => { if (!cancelled) setRouteLoading(false); });
    return () => { cancelled = true; };
  }, [uid, run]);

  const dateDisplay = new Date(run.startDate).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        ref={dialog}
        data-activity-report-scroll
        role="dialog"
        aria-modal="true"
        aria-label="Route Detail"
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          else keepActivityDialogFocus(event);
        }}
        className="bg-card rounded-2xl border border-border w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 bg-card border-b border-border px-2 py-1.5 flex flex-wrap items-center gap-x-2 z-10 rounded-t-2xl">
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-sm text-primary font-medium hover:bg-surface"
          >
            &larr; Close
          </button>
          <span className="min-w-0 flex-[1_1_8rem] text-center text-sm font-bold text-textPrimary">
            {cluster.distanceMiles.toFixed(1)} mi &middot; {dateDisplay}
          </span>
          <button
            type="button"
            onClick={() => {
              if (routePoints.length > 0) onUseAsTemplate(routePoints);
            }}
            disabled={routeLoading || routePoints.length === 0}
            className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-sm text-primary font-medium hover:bg-surface disabled:opacity-30"
          >
            Use as template →
          </button>
        </div>

        {/* Map */}
        <div className="overflow-hidden">
          {routeLoading ? (
            <div role="status" aria-label="Loading route map" className="h-[50vh] bg-surface animate-pulse" />
          ) : routeError ? (
            <div className="h-40 flex items-center justify-center p-4 text-center">
              <p role="alert" className="text-sm text-textSecondary">
                Unable to load route data. Close and reopen the map to try again.
              </p>
            </div>
          ) : routePoints.length > 0 ? (
            <RunMap points={routePoints} className="h-[50vh]" />
          ) : (
            <div className="h-40 flex items-center justify-center">
              <p className="text-sm text-textSecondary">
                Route data not available
              </p>
            </div>
          )}
        </div>

        {/* Stats */}
        <div className="p-4 grid grid-cols-4 gap-3 border-b border-border">
          <div className="flex flex-col">
            <span className="text-[10px] text-textSecondary uppercase tracking-wide">
              Distance
            </span>
            <span className="text-sm font-bold text-textPrimary tabular-nums">
              {run.distanceMiles.toFixed(2)} mi
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] text-textSecondary uppercase tracking-wide">
              Best Pace
            </span>
            <span className="text-sm font-bold text-textPrimary tabular-nums">
              {paceLabel(reportableRoutePace(run))}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] text-textSecondary uppercase tracking-wide">
              Avg HR
            </span>
            <span className="text-sm font-bold text-textPrimary tabular-nums">
              {run.avgHeartRate
                ? `${Math.round(run.avgHeartRate)} bpm`
                : "\u2014"}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-[10px] text-textSecondary uppercase tracking-wide">
              Duration
            </span>
            <span className="text-sm font-bold text-textPrimary tabular-nums">
              {formatDuration(run.durationSeconds)}
            </span>
          </div>
        </div>

        {/* Every member of this filtered route */}
        {cluster.allRuns.length > 0 && (
          <div className="p-4">
            <h3 className="text-xs font-semibold text-textSecondary uppercase tracking-widest mb-3">
              Runs on this route
            </h3>
            <div className="flex flex-col gap-2">
              {cluster.allRuns.map((r) => (
                <button
                  key={r.workoutId}
                  data-activity-return={`route-map-run:${r.workoutId}`}
                  onClick={() => onOpenRun(r.workoutId, dialog.current)}
                  className="flex items-center justify-between py-2 px-3 rounded-lg hover:bg-surface transition-colors text-sm"
                >
                  <span className="text-textPrimary">
                    {new Date(r.startDate).toLocaleDateString("en-US", {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                    })} · {activitySourceLabel(r)}
                  </span>
                  <span className="text-textSecondary tabular-nums">
                    {r.distanceMiles.toFixed(2)} mi · {paceLabel(reportableRoutePace(r))}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function RoutesPage() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const router = useRouter();
  const [saved] = useState(() => readActivityReportReturn<RoutesScope>("/routes", uid));

  const {
    workouts: rawWorkouts,
    workoutsLoading,
    workoutsResolution,
    overrides,
    overridesResolution,
    settingsResolution,
    maxHr: resolvedMaxHr,
    restingHr: resolvedRestingHr,
  } = useAppData();
  // Preserve the former query's coverage: newest 500 RAW records, then route
  // filtering. Filtering the shared 1000 first would admit older routed runs.
  const runs = useMemo(
    () => rawWorkouts.slice(0, 500).filter((w) => w.isRunLike && hasViewableRoute(w)),
    [rawWorkouts]
  );
  const loading = workoutsLoading || settingsResolution === "loading" || overridesResolution === "loading";
  const sourcesReady = workoutsResolution === "success" && settingsResolution === "success" &&
    overridesResolution === "success";
  const [tab, setTab] = useState<RoutesTab>("recorded");
  const [search, setSearch] = useState(saved?.scope.search ?? "");
  const [year, setYear] = useState(saved?.scope.year ?? "all");
  const [month, setMonth] = useState(saved?.scope.year && saved.scope.year !== "all" ? saved.scope.month ?? "all" : "all");
  const [filter, setFilter] = useState<DistanceFilter>(saved?.scope.filter ?? "all");
  const [expandedPanel, setExpandedCluster] = useState<SelectedRoutePanel | null>(() =>
    saved?.scope.panel?.kind === "map" ? { id: saved.scope.panel.id, returnPosition: saved.position } : null,
  );
  const [trendPanel, setTrendCluster] = useState<SelectedRoutePanel | null>(() =>
    saved?.scope.panel?.kind === "trend" ? { id: saved.scope.panel.id, returnPosition: saved.position } : null,
  );
  const [prepared, setPrepared] = useState<{ uid: string; runs: HealthWorkout[]; clusters: RouteCluster[] | null }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const restored = useRef(false);
  const [createdRoutes, setCreatedRoutes] = useState<CreatedRoute[]>([]);
  const [showDrawModal, setShowDrawModal] = useState(false);
  const [editingRoute, setEditingRoute] = useState<CreatedRoute | null>(null);
  const [selectedCreatedRoute, setSelectedCreatedRoute] =
    useState<CreatedRoute | null>(null);
  const [deleteRouteConfirm, setDeleteRouteConfirm] = useState<CreatedRoute | null>(null);
  /** Template waypoints from a GPS run route (downsampled for editability). */
  const [templateInitial, setTemplateInitial] = useState<{
    name: string;
    waypoints: { lat: number; lng: number }[];
  } | null>(null);

  useEffect(() => {
    if (!uid || !sourcesReady || runs.length === 0) return;
    let cancelled = false;
    clusterRoutesGeographic(runs, uid)
      .then((result) => {
        if (!cancelled) setPrepared({ uid, runs, clusters: result });
      })
      .catch(() => { if (!cancelled) setPrepared({ uid, runs, clusters: null }); });
    return () => { cancelled = true; };
  }, [runs, uid, sourcesReady]);

  // Fetch created routes
  useEffect(() => {
    if (!uid) return;
    fetchCreatedRoutes(uid).then(setCreatedRoutes).catch(console.error);
  }, [uid]);

  const handleSaveRoute = async (data: {
    name: string;
    waypoints: { lat: number; lng: number }[];
    snappedPath: { lat: number; lng: number }[];
    distanceMiles: number;
  }) => {
    if (!uid) return;
    if (editingRoute) {
      // Update the existing Firestore document in place.
      await updateCreatedRoute(uid, editingRoute.id, {
        name: data.name,
        waypoints: data.waypoints,
        snappedPath: data.snappedPath,
        distanceMiles: data.distanceMiles,
      });
      // Patch local state so the detail modal re-opens with fresh data.
      const updatedRoute: CreatedRoute = {
        ...editingRoute,
        name: data.name,
        waypoints: data.waypoints,
        snappedPath: data.snappedPath,
        distanceMiles: data.distanceMiles,
        updatedAt: new Date(),
      };
      setCreatedRoutes((prev) =>
        prev.map((r) => (r.id === editingRoute.id ? updatedRoute : r))
      );
      setEditingRoute(null);
      setSelectedCreatedRoute(updatedRoute);
      return;
    }
    await saveCreatedRoute(uid, data);
    const updated = await fetchCreatedRoutes(uid);
    setCreatedRoutes(updated);
    setShowDrawModal(false);
    setTab("created");
  };

  const handleEditRoute = (route: CreatedRoute) => {
    // Close the detail modal and open the draw modal in edit mode.
    setSelectedCreatedRoute(null);
    setEditingRoute(route);
  };

  /**
   * Called from RouteDetailModal "Use as template" button.
   * Downsamples the dense GPS points to ~25 editable waypoints and opens
   * RouteDrawModal in create mode with those pre-populated.
   */
  const handleUseAsTemplate = (points: GeometryPoint[], run: HealthWorkout) => {
    if (points.length === 0) return;

    // Downsample to ~25 evenly spaced waypoints
    const targetCount = 25;
    const step = Math.max(1, Math.floor(points.length / targetCount));
    const downsampled: { lat: number; lng: number }[] = [];
    for (let i = 0; i < points.length; i += step) {
      downsampled.push({ lat: points[i].lat, lng: points[i].lng });
    }
    // Always include the last point to close the route shape
    const last = points[points.length - 1];
    if (
      downsampled.length > 0 &&
      (downsampled[downsampled.length - 1].lat !== last.lat ||
        downsampled[downsampled.length - 1].lng !== last.lng)
    ) {
      downsampled.push({ lat: last.lat, lng: last.lng });
    }

    const dateLabel = run.startDate.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });

    // Close the detail modal and open the draw modal with template
    setExpandedCluster(null);
    setTab("created");
    setTemplateInitial({
      name: `Route from ${dateLabel}`,
      waypoints: downsampled,
    });
  };

  const handleDeleteRoute = async (routeId: string) => {
    if (!uid) return;
    await deleteCreatedRoute(uid, routeId);
    setCreatedRoutes((prev) => prev.filter((r) => r.id !== routeId));
    setDeleteRouteConfirm(null);
  };

  const currentPreparation = prepared && prepared.uid === uid && prepared.runs === runs ? prepared : undefined;
  const clusters = currentPreparation?.clusters ?? null;
  const clusteringLoading = sourcesReady && runs.length > 0 && !currentPreparation;
  const effectiveRuns = useMemo(() => selectEffectiveWorkouts(runs, overrides), [runs, overrides]);
  const years = [...new Set([...effectiveRuns.map((run) => run.startDate.getFullYear()), Number(year)])]
    .filter((value) => Number.isInteger(value) && value > 0).sort((a, b) => b - a);
  const filteredClusters = useMemo(() => {
    if (!clusters) return [];
    const eligible = new Map(effectiveRuns.filter((run) =>
      (year === "all" || (String(run.startDate.getFullYear()) === year &&
        (month === "all" || String(run.startDate.getMonth() + 1) === month))) &&
      matchesFilter(run.distanceMiles, filter)).map((run) => [run.workoutId, run]));
    const query = search.trim().toLowerCase();
    return reportRoutes(clusters, eligible).filter(group =>
      !query || routeLabel(group).toLowerCase().includes(query) ||
      group.distanceMiles.toFixed(1).includes(query) ||
      group.allRuns.some(member => member.customTitle?.toLowerCase().includes(query)));
  }, [clusters, effectiveRuns, year, month, filter, search]);
  const expandedCluster = filteredClusters.find((cluster) => cluster.id === expandedPanel?.id);
  const trendCluster = filteredClusters.find((cluster) => cluster.id === trendPanel?.id);
  const count = filteredClusters.reduce((sum, cluster) => sum + cluster.allRuns.length, 0);

  useEffect(() => {
    if (!saved || restored.current || loading || clusteringLoading) return;
    restored.current = true;
    if ((expandedCluster && expandedPanel?.returnPosition) || (trendCluster && trendPanel?.returnPosition)) return;
    restoreActivityReportPosition(saved.position, heading.current);
  }, [saved, loading, clusteringLoading, expandedCluster, expandedPanel, trendCluster, trendPanel]);

  function openRun(runId: string, focusKey: string, origin: Pick<RoutesScope, "openSimilar" | "panel">, scroller?: HTMLElement | null) {
    rememberActivityReportReturn(uid, { year, month, filter, search, ...origin }, focusKey, scroller);
    router.push(`/runs/${encodeURIComponent(runId)}`);
  }

  if (loading && tab === "recorded" && !showDrawModal) return <RoutesSkeleton />;

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-4">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">Routes</h1>
          <p className="mt-1 text-sm text-textSecondary">Recorded route groups and routes you created. Maps load only when you open one.</p>
        </div>
        <button type="button" onClick={() => setShowDrawModal(true)} className={primaryButtonClass}>
          <Plus size={16} aria-hidden="true" />
          New Route
        </button>
      </header>
      <div role="group" className={`${segmentGroupClass} sm:self-start`} aria-label="Route views">
        {(["recorded", "created"] as const).map((view) => (
          <button key={view} type="button" aria-pressed={tab === view}
            onClick={() => setTab(view)}
            className={`${segmentButtonClass} sm:min-w-32`}>
            {view === "recorded" ? "Recorded" : "Created"}
          </button>
        ))}
      </div>

      {tab === "recorded" && (
        <section aria-label="Recorded routes" className="grid gap-4">
          <div className={`${cardClass} @container grid gap-3`}>
          {/* Search, then Year and Month; each pair stacks when the card is narrow (TW-03B-10). */}
          <div className="grid items-end gap-x-3 gap-y-2 @min-[44rem]:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
            <label className="grid min-w-0 gap-1 text-sm text-textSecondary">
              Search recorded routes
              <input type="search" value={search} onChange={event => setSearch(event.currentTarget.value)}
                placeholder="Run name or distance" className="min-h-11 min-w-0 rounded-lg border border-border bg-card px-3 text-textPrimary" />
            </label>
            <div className="grid min-w-0 items-end gap-2 @min-[20rem]:grid-cols-2">
              <label className="grid min-w-0 gap-1 text-sm text-textSecondary">
                Recorded year
                <select value={year} onChange={(event) => {
                  const next = event.currentTarget.value;
                  setYear(next);
                  if (next === "all") setMonth("all");
                }}
                  className={`${selectClass} w-full`}>
                  <option value="all">All years</option>
                  {years.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label className="grid min-w-0 gap-1 text-sm text-textSecondary">
                Month
                <select value={month} disabled={year === "all"} onChange={(event) => setMonth(event.currentTarget.value)}
                  aria-describedby="routes-month-hint" className={`${selectClass} w-full`}>
                  <option value="all">All months</option>
                  {MONTHS.map((name, index) => <option key={name} value={String(index + 1)}>{name}</option>)}
                </select>
              </label>
            </div>
          </div>
          <div role="group" className="flex flex-wrap gap-1" aria-label="Route distance">
            {FILTERS.map(({ key, label }) => (
              <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
                className={`rounded-full min-h-11 px-3.5 text-sm font-semibold transition-colors ${filter === key ? "bg-primary/10 text-primary" : "text-textSecondary hover:bg-surface hover:text-textPrimary"}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-border pt-2.5">
            {sourcesReady && !clusteringLoading && (
              <p aria-label="Filtered route totals" className="text-sm font-semibold text-textPrimary">
                {filteredClusters.length} {filteredClusters.length === 1 ? "route" : "routes"} · {count} {count === 1 ? "run" : "runs"}
              </p>
            )}
            <p aria-label="Reporting period" className="text-xs text-textSecondary">{routePeriodLabel(year, month)}</p>
          </div>
          <p id="routes-month-hint" className="-mt-1.5 text-xs text-textSecondary">
            {year === "all" ? "Choose a year to filter by month. " : ""}Approximate groups by start location and recorded distance. Names reflect the latest run.
          </p>
          </div>
          {rawWorkouts.length >= 500 && (
            <p role="note" className="rounded-xl border border-warning/30 bg-warning/5 px-3 py-2 text-sm text-textPrimary">This report uses the newest 500 workout candidates. Older runs may be outside its coverage.</p>
          )}
          {!sourcesReady || currentPreparation?.clusters === null ? (
            <EmptyState title="Routes unavailable" description="Workout metadata, corrections, settings or route starts could not be loaded." />
          ) : clusteringLoading ? (
            <p role="status" className="text-xs text-textSecondary">Grouping routes by location…</p>
          ) : filteredClusters.length === 0 ? (
            <EmptyState title="No recorded routes in this selection" />
          ) : (
            <>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {filteredClusters.map((cluster) => (
                  <RouteCard key={cluster.id} cluster={cluster} maxHr={resolvedMaxHr} restingHr={resolvedRestingHr}
                    restoreSimilar={saved?.scope.openSimilar === cluster.id}
                    onViewMap={() => setExpandedCluster({ id: cluster.id })} onOpenTrend={() => setTrendCluster({ id: cluster.id })}
                    onOpenRun={(runId) => openRun(runId, `route-run:${runId}`, { openSimilar: cluster.id })} />
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {tab === "created" && <section aria-label="Created routes" className="grid gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold text-textPrimary">
            Created Routes
          </h2>
          <p className="text-sm text-textSecondary">{createdRoutes.length} {createdRoutes.length === 1 ? "route" : "routes"} · drawn by you, not recorded runs</p>
        </div>

        {createdRoutes.length === 0 ? (
          <div className={`${cardClass} p-8 text-center`}>
            <MapIcon className="w-10 h-10 text-textSecondary mx-auto mb-3" />
            <p className="text-sm font-medium text-textPrimary mb-1">
              No created routes yet
            </p>
            <p className="text-xs text-textSecondary max-w-xs mx-auto">
              Click &ldquo;New Route&rdquo; to draw a custom route on the map.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {createdRoutes.map((route) => (
              <div
                key={route.id}
                onClick={() => setSelectedCreatedRoute(route)}
                className="min-w-0 cursor-pointer overflow-hidden rounded-2xl border border-border bg-card transition-colors hover:border-primary/40"
              >
                <CreatedRouteCanvas
                  waypoints={route.waypoints}
                  className="h-40 w-full"
                  onClick={() => setSelectedCreatedRoute(route)}
                />
                <div className="p-4 flex flex-col gap-2">
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <h3 className="min-w-0 flex-[1_1_10rem] text-base font-semibold text-textPrimary [overflow-wrap:break-word]">
                      {route.name}
                    </h3>
                    <Chip>{route.distanceMiles.toFixed(2)} mi</Chip>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-textSecondary">
                      {new Date(route.createdAt).toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })}
                    </span>
                    <button
                      type="button"
                      aria-label={`Delete ${route.name}`}
                      title="Delete route"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteRouteConfirm(route);
                      }}
                      className="inline-flex size-11 items-center justify-center rounded-xl text-textSecondary transition-colors hover:bg-danger/10 hover:text-danger"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>}

      {/* Route Draw Modal — create mode */}
      {showDrawModal && !editingRoute && !templateInitial && (
        <RouteDrawModal
          onSave={handleSaveRoute}
          onClose={() => setShowDrawModal(false)}
        />
      )}

      {/* Route Draw Modal — create from GPS template */}
      {templateInitial && !editingRoute && (
        <RouteDrawModal
          onSave={(data) => {
            // Clear template state, then save as new
            setTemplateInitial(null);
            handleSaveRoute(data);
          }}
          onClose={() => setTemplateInitial(null)}
          initial={templateInitial}
        />
      )}

      {/* Route Draw Modal — edit mode */}
      {editingRoute && (
        <RouteDrawModal
          onSave={handleSaveRoute}
          onClose={() => setEditingRoute(null)}
          initial={{
            name: editingRoute.name,
            waypoints: editingRoute.waypoints,
          }}
        />
      )}

      {/* Pace-trend drawer (card-body click) */}
      {tab === "recorded" && trendCluster && (
        <RouteTrendDrawer
          distanceMiles={trendCluster.distanceMiles}
          runs={toMatchedRunSummaries(
            trendCluster.allRuns.filter((run) => reportableRoutePace(run) !== null),
            resolvedMaxHr,
            resolvedRestingHr
          )}
          members={trendCluster.allRuns}
          weightedPace={trendCluster.weightedPaceSeconds}
          returnPosition={trendPanel?.returnPosition}
          onRunNavigate={(runId, scroller) => rememberActivityReportReturn(uid,
            { year, filter, search, panel: { kind: "trend", id: trendCluster.id } },
            `route-trend-run:${runId}`, scroller)}
          onClose={() => setTrendCluster(null)}
        />
      )}

      {/* Expanded route modal */}
      {tab === "recorded" && expandedCluster && uid && (
        <RouteDetailModal
          key={expandedCluster.representativeRun.workoutId}
          cluster={expandedCluster}
          uid={uid}
          onClose={() => setExpandedCluster(null)}
          returnPosition={expandedPanel?.returnPosition}
          onOpenRun={(runId, scroller) => {
            openRun(runId, `route-map-run:${runId}`, { panel: { kind: "map", id: expandedCluster.id } }, scroller);
            setExpandedCluster(null);
          }}
          onUseAsTemplate={(points) =>
            handleUseAsTemplate(points, expandedCluster.representativeRun)
          }
        />
      )}

      {/* Created route detail modal */}
      <CreatedRouteDetailModal
        route={selectedCreatedRoute}
        onClose={() => setSelectedCreatedRoute(null)}
        onEditRoute={handleEditRoute}
        onRouteUpdated={(routeId, snappedPath, distanceMiles) => {
          setCreatedRoutes((prev) =>
            prev.map((r) =>
              r.id === routeId
                ? { ...r, snappedPath, distanceMiles }
                : r
            )
          );
          setSelectedCreatedRoute((prev) =>
            prev && prev.id === routeId
              ? { ...prev, snappedPath, distanceMiles }
              : prev
          );
        }}
      />

      {/* Delete route confirm */}
      <ConfirmDialog
        isOpen={!!deleteRouteConfirm}
        title="Delete this route?"
        message="This will permanently delete the route. This cannot be undone."
        confirmLabel="Delete Route"
        confirmVariant="danger"
        onConfirm={() => deleteRouteConfirm && handleDeleteRoute(deleteRouteConfirm.id)}
        onCancel={() => setDeleteRouteConfirm(null)}
      />
    </div>
  );
}
