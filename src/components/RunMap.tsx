"use client";

import React, { useCallback, useMemo } from "react";
import { GoogleMap, Polyline, Marker } from "@react-google-maps/api";

import type { GeometryPoint } from "@/types/workoutDetail";
import {
  GoogleMapsProvider,
  useGoogleMaps,
} from "@/components/GoogleMapsProvider";
import { type SimplifiedPathPoint } from "@/utils/simplifyPolyline";
import { DARK_MAP_STYLES } from "@/utils/mapStyles";

interface RunMapProps {
  points: GeometryPoint[];
  /** Cached Douglas–Peucker simplified path. When present (>= 2 points) it is
   *  the polyline data source, so the map renders without the full route read;
   *  otherwise the raw `points` are used. Rendering is otherwise identical. */
  simplifiedPath?: SimplifiedPathPoint[];
  className?: string;
}

// Wrapper mounts the Maps SDK loader locally, so the script only loads when a
// map component actually renders — not on every (app) page. The inner
// component consumes the context the provider supplies (a component can't both
// render a provider and read its context at the same level).
export default function RunMap(props: RunMapProps) {
  return (
    <GoogleMapsProvider>
      <RunMapInner {...props} />
    </GoogleMapsProvider>
  );
}

function RunMapInner({ points, simplifiedPath, className = "" }: RunMapProps) {
  const { isLoaded, loadError } = useGoogleMaps();

  const path = useMemo(
    () =>
      simplifiedPath && simplifiedPath.length >= 2
        ? simplifiedPath.map((p) => ({ lat: p.lat, lng: p.lng }))
        : points.map((p) => ({ lat: p.lat, lng: p.lng })),
    [points, simplifiedPath]
  );

  const start = path[0];
  const end = path[path.length - 1];

  const onLoad = useCallback(
    (map: google.maps.Map) => {
      if (path.length === 0) return;
      const bounds = new google.maps.LatLngBounds();
      path.forEach((p) => bounds.extend(p));
      map.fitBounds(bounds, 30);
    },
    [path]
  );

  if (loadError) {
    return (
      <div
        className={`w-full h-64 sm:h-96 flex items-center justify-center bg-gray-100 text-sm text-gray-500 ${className}`}
      >
        Failed to load map
      </div>
    );
  }

  if (!isLoaded) {
    return (
      <div
        className={`w-full h-64 sm:h-96 flex items-center justify-center bg-gray-100 ${className}`}
      >
        <div className="w-5 h-5 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
      </div>
    );
  }

  if (path.length === 0) {
    return <div className={`w-full h-64 sm:h-96 ${className}`} />;
  }

  return (
    <div className={`w-full h-64 sm:h-96 ${className}`}>
      <GoogleMap
        mapContainerStyle={{ width: "100%", height: "100%" }}
        // The Google Maps runtime needs an initial center + zoom to instantiate
        // a visible map; omitting them leaves the container blank even though
        // TypeScript marks both optional. onLoad's fitBounds() reframes to the
        // route once the map exists, so the zoom here is only a seed value.
        center={start}
        zoom={13}
        onLoad={onLoad}
        options={{
          scrollwheel: false,
          streetViewControl: false,
          mapTypeControl: false,
          fullscreenControl: false,
          styles: DARK_MAP_STYLES,
        }}
      >
        <Polyline
          path={path}
          options={{
            strokeColor: "#007AFF",
            strokeWeight: 4,
            strokeOpacity: 0.9,
          }}
        />
        {start && (
          <Marker
            position={start}
            icon={{
              path: google.maps.SymbolPath.CIRCLE,
              scale: 8,
              fillColor: "#34C759",
              fillOpacity: 1,
              strokeColor: "#ffffff",
              strokeWeight: 2,
            }}
            zIndex={2}
          />
        )}
        {end && (
          <Marker
            position={end}
            icon={{
              path: google.maps.SymbolPath.CIRCLE,
              scale: 8,
              fillColor: "#FF3B30",
              fillOpacity: 1,
              strokeColor: "#ffffff",
              strokeWeight: 2,
            }}
            zIndex={2}
          />
        )}
      </GoogleMap>
    </div>
  );
}
