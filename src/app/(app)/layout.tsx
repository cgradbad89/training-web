"use client";

import { RoutineGarminControls } from "./settings/RoutineGarminControls";
import React from "react";
import "leaflet/dist/leaflet.css";
import Link from "next/link";
import { PlanNavigationContext, type PlanLeaveGuard } from "@/contexts/PlanNavigationContext";
import { usePathname, useRouter } from "next/navigation";
import { UserRound } from "lucide-react";
import { AuthGuard } from "@/components/layout/AuthGuard";
import { HubBanner } from "@/components/layout/HubBanner";
import AutoMatchRunner from "@/components/AutoMatchRunner";
import PRComputerRunner from "@/components/PRComputerRunner";
import WeatherBackfillRunner from "@/components/WeatherBackfillRunner";
import { ReportingShell } from "@/components/ui/redesign/ReportingShell";
import { AppDataProvider } from "@/contexts/AppDataContext";
import { ShoeDataProvider } from "@/contexts/ShoeDataContext";
import { RunningVo2Provider } from "@/components/insights/RunningVo2Provider";
import { HealthDataProvider } from "@/contexts/HealthDataContext";
import { startClientNavigationPerformance } from "@/utils/clientPerformanceStore";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const planGuard = React.useRef<PlanLeaveGuard | null>(null);

  // Next can commit the destination before history.pushState. Stop the Link
  // itself and defer both navigation and its instrumentation until confirmed.
  function shellNavigation(href: string, onSelect?: (following: boolean) => void, metricPath = href) {
    return (event: { preventDefault: () => void }) => {
      const guard = planGuard.current;
      if (guard) {
        event.preventDefault();
        if (href === pathname) {
          onSelect?.(false);
          return;
        }
        // The plan confirmation must be usable outside the native More dialog.
        onSelect?.(false);
        guard(() => {
          startClientNavigationPerformance(metricPath);
          onSelect?.(href !== pathname);
          router.push(href);
        });
        return;
      }
      startClientNavigationPerformance(metricPath);
      onSelect?.(href !== pathname);
    };
  }

  const isHealthRoute =
    pathname === "/health" || pathname.startsWith("/health/");

  const isAnnualRoute = pathname === "/annual-insights";
  const backgroundTrainingActive = !isHealthRoute && !isAnnualRoute;

  return (
    <AuthGuard>
      {({ user, sessionEpoch, isSessionCurrent }) => (
        <AppDataProvider
          uid={user.uid}
          sessionEpoch={sessionEpoch}
          isSessionCurrent={isSessionCurrent}
          trainingActive={!isHealthRoute}
          historyFallback={pathname === "/settings" ?
            <RoutineGarminControls key={user.uid+"-"+sessionEpoch} user={user} enabled historyUnavailable refresh={async () => {}} /> :
            <Link href="/settings">Garmin settings</Link>}
        >
          <HealthDataProvider
            uid={user.uid}
            sessionEpoch={sessionEpoch}
            isSessionCurrent={isSessionCurrent}
            healthActive={isHealthRoute}
          >
            {backgroundTrainingActive && (
              <>
                <AutoMatchRunner />
                <PRComputerRunner />
                <WeatherBackfillRunner />
              </>
            )}
            <ShoeDataProvider key={`${user.uid}:${sessionEpoch}`} uid={user.uid} active={backgroundTrainingActive} sessionEpoch={sessionEpoch} isSessionCurrent={isSessionCurrent}>
              <ReportingShell
                application
                pathname={pathname}
                toolbar={<HubBanner />}
                profile={
                  <Link href="/settings?tab=athlete-profile"
                    onNavigate={shellNavigation("/settings?tab=athlete-profile", undefined, "/settings")}>
                    <UserRound size={17} aria-hidden="true" /> Athlete profile
                  </Link>
                }
                renderLink={({ item, current, onSelect, children }) => (
                  <Link href={item.href} aria-current={current}
                    onNavigate={shellNavigation(item.href, onSelect)}>
                    {children}
                  </Link>
                )}
              >
                <PlanNavigationContext.Provider value={planGuard}>
                  <RunningVo2Provider user={user} epoch={sessionEpoch}
                    isSessionCurrent={isSessionCurrent} pathname={pathname}>
                    {children}
                  </RunningVo2Provider>
                </PlanNavigationContext.Provider>
              </ReportingShell>
            </ShoeDataProvider>
          </HealthDataProvider>
        </AppDataProvider>
      )}
    </AuthGuard>
  );
}
