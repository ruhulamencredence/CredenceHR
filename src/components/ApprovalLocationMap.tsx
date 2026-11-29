/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// A map point on a request an approver is deciding (RequestDetails.tsx:
// Attendance correction's Check In, Off-site In, Check In/Out…), opened in the
// app instead of Google Maps (29 Nov 2026) so the reviewer sees the point
// against every Project's area (dashed circle) and how far it is from the
// nearest ones — inside the circle or how many metres outside. Projects come
// from GET /api/projects/all (any signed-in account, the list the In / Out
// Time map already draws); archived Projects left out. Read-only.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { ExternalLink, MapPin, X } from "lucide-react";
import { apiUrl } from "../lib/api";
import { useBackButtonClose } from "../lib/useBackButtonClose";

export interface MapPoint {
  label: string;
  lat: number;
  lng: number;
  place?: string | null;
}
interface Project {
  id: number;
  name: string;
  lat: number;
  lng: number;
  radius: number | null;
}

const pin = (color: string, size = 30) =>
  L.divIcon({
    className: "",
    html: `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter: drop-shadow(0 2px 3px rgba(0,0,0,0.35));">
    <path d="M12 0C7.03 0 3 4.03 3 9c0 6.75 9 15 9 15s9-8.25 9-15c0-4.97-4.03-9-9-9z" fill="${color}"/>
    <circle cx="12" cy="9" r="3.4" fill="white"/>
  </svg>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size],
    popupAnchor: [0, -size + 4],
  });
const POINT_COLORS = ["#059669", "#7F00FF", "#e11d48", "#2563eb"];

// Great-circle distance in metres.
const metres = (
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
) => {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const fmtDist = (m: number) =>
  m < 1000
    ? `${Math.round(m)} m`
    : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;

export default function ApprovalLocationMap({
  token,
  points,
  focus = 0,
  projectName,
  onClose,
}: {
  token: string;
  points: MapPoint[];
  focus?: number;
  /** The Project the request names, if any — listed first and outlined. */
  projectName?: string | null;
  onClose: () => void;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [active, setActive] = useState(
    Math.min(Math.max(focus, 0), points.length - 1)
  );
  useBackButtonClose(true, onClose);

  useEffect(() => {
    let gone = false;
    fetch(apiUrl("/api/projects/all"), {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: any[]) => {
        if (gone) return;
        setProjects(
          (Array.isArray(rows) ? rows : [])
            .filter(
              (p) =>
                p.location_lat != null &&
                p.location_lng != null &&
                !Number(p.is_archived)
            )
            .map((p) => ({
              id: Number(p.id),
              name: String(p.project_name || ""),
              lat: Number(p.location_lat),
              lng: Number(p.location_lng),
              radius: p.location_radius ? Number(p.location_radius) : null,
            }))
        );
      })
      .catch(() => !gone && setProjects([]));
    return () => {
      gone = true;
    };
  }, [token]);

  const here = points[active];
  const wanted = (projectName || "").trim().toLowerCase();
  // Nearest Projects to the chosen point: inside → 0 m outside the circle.
  const near = useMemo(() => {
    if (!projects || !here) return [];
    const all = projects.map((p) => {
      const d = metres(here, p);
      return {
        ...p,
        d,
        outside: p.radius ? Math.max(0, d - p.radius) : null,
        named: !!wanted && p.name.trim().toLowerCase() === wanted,
      };
    });
    all.sort((a, b) => a.d - b.d);
    const named = all.filter((p) => p.named);
    return [
      ...named,
      ...all.filter((p) => !p.named).slice(0, named.length ? 3 : 4),
    ];
  }, [projects, here, wanted]);

  // The map, once; the Project layer when the list arrives.
  useEffect(() => {
    if (!boxRef.current || mapRef.current || !here) return;
    const map = L.map(boxRef.current, {
      center: [here.lat, here.lng],
      zoom: 16,
    });
    mapRef.current = map;
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    points.forEach((p, i) =>
      L.marker([p.lat, p.lng], {
        icon: pin(POINT_COLORS[i % POINT_COLORS.length]),
        zIndexOffset: 500,
      })
        .addTo(map)
        .bindTooltip(p.label, { direction: "top", offset: [0, -26] })
    );
    setTimeout(() => map.invalidateSize(), 80);
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !projects) return;
    const layer = L.layerGroup();
    for (const p of projects) {
      const named = !!wanted && p.name.trim().toLowerCase() === wanted;
      L.marker([p.lat, p.lng], { icon: pin(named ? "#f47920" : "#94a3b8", 22) })
        .addTo(layer)
        .bindTooltip(p.name, { direction: "top", offset: [0, -18] });
      if (p.radius)
        L.circle([p.lat, p.lng], {
          radius: p.radius,
          color: named ? "#f47920" : "#64748b",
          opacity: named ? 0.9 : 0.5,
          weight: named ? 2.5 : 1.5,
          dashArray: "5 4",
          fillColor: named ? "#f47920" : "#64748b",
          fillOpacity: named ? 0.08 : 0.04,
          interactive: false,
        }).addTo(layer);
    }
    layer.addTo(map);
    return () => {
      layer.remove();
    };
  }, [projects, wanted]);

  // Frame the chosen point with its nearest Project.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !here) return;
    const n = near[0];
    if (n) {
      const b = L.latLngBounds([
        [here.lat, here.lng],
        [n.lat, n.lng],
      ]);
      if (n.radius) b.extend(L.latLng(n.lat, n.lng).toBounds(n.radius * 2));
      map.fitBounds(b, { padding: [40, 40], maxZoom: 18 });
    } else map.setView([here.lat, here.lng], 16);
  }, [here, near]);

  if (!here) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[130] liquid-glass-backdrop flex items-end sm:items-center justify-center p-3 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Location"
    >
      <div
        className="liquid-glass liquid-glass-in rounded-[32px] max-w-lg w-full max-h-[92dvh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-5 pb-3 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="liquid-glass-inset text-rose-500 p-2 rounded-2xl shrink-0">
              <MapPin className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 truncate">
                {here.label}
              </h3>
              <p className="text-xs text-slate-500 truncate">
                {here.place || `${here.lat.toFixed(6)}, ${here.lng.toFixed(6)}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center text-slate-600 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 pb-4 space-y-3 overflow-y-auto">
          {points.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {points.map((p, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setActive(i)}
                  className={`px-3 py-1 rounded-full text-xs font-bold inline-flex items-center gap-1.5 ${
                    i === active
                      ? "bg-slate-900 text-white"
                      : "bg-white/70 text-slate-600"
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{
                      background: POINT_COLORS[i % POINT_COLORS.length],
                    }}
                  />{" "}
                  {p.label}
                </button>
              ))}
            </div>
          )}
          <div
            ref={boxRef}
            className="w-full h-72 sm:h-80 rounded-2xl border border-white/70 overflow-hidden"
            data-testid="approval-location-map"
          />

          <div className="liquid-glass-inset rounded-2xl p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1.5">
              Nearest projects
            </p>
            {projects === null ? (
              <p className="text-xs text-slate-400">Loading…</p>
            ) : near.length === 0 ? (
              <p className="text-xs text-slate-500">
                No Project has a location on the map.
              </p>
            ) : (
              <ul className="space-y-1.5" data-testid="nearest-projects">
                {near.map((p) => {
                  const inside = p.outside === 0;
                  return (
                    <li
                      key={p.id}
                      className="flex items-start justify-between gap-3 text-xs"
                    >
                      <span className="min-w-0">
                        <span
                          className={`font-semibold ${
                            p.named ? "text-[#c2410c]" : "text-slate-800"
                          }`}
                        >
                          {p.name}
                        </span>
                        {p.named && (
                          <span className="ml-1.5 text-[10px] font-bold text-[#c2410c]">
                            (this request)
                          </span>
                        )}
                        <span className="block text-[11px] text-slate-500">
                          {fmtDist(p.d)} from the centre
                          {p.radius
                            ? ` · circle ${p.radius} m`
                            : " · no circle set"}
                        </span>
                      </span>
                      {p.radius != null && (
                        <span
                          className={`shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                            inside
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-rose-50 text-rose-700"
                          }`}
                        >
                          {inside
                            ? "Inside circle"
                            : `${fmtDist(p.outside!)} outside`}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div className="px-5 py-4 border-t border-white/60 flex items-center justify-between gap-3 shrink-0">
          <a
            href={`https://www.google.com/maps?q=${here.lat},${here.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-semibold text-slate-600 inline-flex items-center gap-1 hover:underline"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Google Maps
          </a>
          <button
            type="button"
            onClick={onClose}
            className="liquid-glass-button rounded-full px-5 py-2 text-sm font-bold"
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
