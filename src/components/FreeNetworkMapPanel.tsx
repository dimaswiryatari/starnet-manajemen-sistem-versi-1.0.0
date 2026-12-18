import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Cable,
  Check,
  Crosshair,
  Layers,
  LocateFixed,
  Maximize2,
  MessageCircle,
  Minimize2,
  Navigation,
  Pencil,
  Plus,
  RefreshCw,
  Route,
  Search,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { buildWhatsAppUrl } from '../utils/format';
import {
  CABLE_TYPE_LABELS,
  DEFAULT_CENTER,
  ODP_LEVEL_LABELS,
  computePathMeters,
  formatDistanceMeters,
  formatNodeTypeDisplay,
  getCableMidpoint,
  getEffectiveCableColor,
  getNodePinGlyph,
  getPinAppearance,
  groupNodesByLocation,
  haversineMeters,
  type MapBoundsLiteral,
  type MapCanvasPanelProps,
  type MapLayerType,
  type NodeLocationGroup,
  type SearchedPlacePreview,
} from '../utils/networkMapHelpers';
import type { NetworkMapNodeType } from '../types';

const MAPTILER_API_KEY =
  (import.meta.env.VITE_MAPTILER_API_KEY as string | undefined)?.trim() || '';

type FreeSatelliteSource = 'maptiler' | 'esri';
const SATELLITE_SOURCE_STORAGE_KEY = 'starnet_free_satellite_source';

function escapeHtmlAttr(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function createPinDivIcon(options: {
  background: string;
  borderColor: string;
  glyphColor: string;
  glyph: string;
  isSelected: boolean;
  isMulti: boolean;
  multiCount: number;
}): L.DivIcon {
  const { background, borderColor, glyphColor, glyph, isSelected, isMulti, multiCount } = options;
  const scale = isSelected ? 1.2 : 1;
  const safeGlyph = escapeHtmlAttr(glyph);
  const fontSize = glyph.length > 3 ? 7.5 : glyph.length > 2 ? 8.5 : 10.5;

  const backPinSvg = isMulti
    ? `<svg width="30" height="40" viewBox="0 0 30 40" style="position:absolute;left:7px;top:-2px;opacity:0.8;pointer-events:none;" aria-hidden="true">
         <path d="M15 1C7.268 1 1 7.268 1 15c0 10.5 14 23.5 14 23.5S29 25.5 29 15C29 7.268 22.732 1 15 1z" fill="#334155" stroke="#ffffff" stroke-width="1.5" />
       </svg>`
    : '';

  const badgeHtml = isMulti
    ? `<span style="position:absolute;top:-4px;right:-6px;min-width:18px;height:18px;padding:0 4px;border-radius:9999px;background:#0f172a;color:#ffffff;border:2px solid #ffffff;font-size:10px;font-weight:700;font-family:ui-monospace,monospace;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 3px rgba(0,0,0,0.35);">${multiCount}</span>`
    : '';

  const html = `
    <div style="position:relative;width:32px;height:42px;transform:scale(${scale});transform-origin:16px 40px;transition:transform 0.15s ease;user-select:none;filter:drop-shadow(0 2px 4px rgba(15,23,42,0.35));">
      ${backPinSvg}
      <svg width="32" height="42" viewBox="0 0 32 42" style="position:relative;display:block;" aria-hidden="true">
        <path
          d="M16 1.5C7.992 1.5 1.5 7.992 1.5 16c0 10.9 14.5 24 14.5 24S30.5 26.9 30.5 16C30.5 7.992 24.008 1.5 16 1.5z"
          fill="${escapeHtmlAttr(background)}"
          stroke="${escapeHtmlAttr(isSelected ? '#ffffff' : borderColor)}"
          stroke-width="${isSelected ? '2.5' : '1.75'}"
        />
        <text
          x="16"
          y="18.5"
          text-anchor="middle"
          fill="${escapeHtmlAttr(glyphColor)}"
          font-size="${fontSize}"
          font-weight="700"
          font-family="system-ui, -apple-system, sans-serif"
        >${safeGlyph}</text>
      </svg>
      ${badgeHtml}
    </div>
  `;

  return L.divIcon({
    html,
    className: 'starnet-leaflet-pin',
    iconSize: [32, 42],
    iconAnchor: [16, 40],
    popupAnchor: [0, -36],
  });
}

function createDraftVertexIcon(index: number): L.DivIcon {
  const html = `<div style="width:24px;height:24px;border-radius:9999px;background:#ffffff;border:2px solid #7c3aed;color:#6d28d9;font-family:ui-monospace,monospace;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(15,23,42,0.25);cursor:pointer;">${index + 1}</div>`;
  return L.divIcon({
    html,
    className: 'starnet-draft-vertex',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

interface NominatimItem {
  place_id: number;
  display_name: string;
  name?: string;
  lat: string;
  lon: string;
  boundingbox?: [string, string, string, string];
}

interface PhotonFeature {
  geometry?: {
    coordinates?: [number, number];
  };
  properties?: {
    osm_id?: number;
    name?: string;
    street?: string;
    housenumber?: string;
    district?: string;
    locality?: string;
    city?: string;
    county?: string;
    state?: string;
    country?: string;
    countrycode?: string;
    extent?: [number, number, number, number];
  };
}

interface ArcGisCandidate {
  address?: string;
  score?: number;
  location?: {
    x?: number;
    y?: number;
  };
  attributes?: {
    Place_addr?: string;
    City?: string;
    Region?: string;
  };
  extent?: {
    xmin?: number;
    ymin?: number;
    xmax?: number;
    ymax?: number;
  };
}

interface MapTilerFeature {
  id?: string;
  text?: string;
  place_name?: string;
  center?: [number, number];
  bbox?: [number, number, number, number];
  properties?: {
    country_code?: string;
  };
}

interface SearchPlaceCandidate {
  id: string;
  primary: string;
  secondary: string;
  lat: number;
  lng: number;
  viewport: MapBoundsLiteral | null;
  sourceLabel: string;
  isIndonesia: boolean;
}

function parseDirectLocationInput(raw: string): { lat: number; lng: number; label: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const patterns: Array<{ regex: RegExp; label: string }> = [
    {
      regex: /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/,
      label: 'Koordinat Manual',
    },
    {
      regex: /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
      label: 'Koordinat dari Link Google Maps',
    },
    {
      regex: /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
      label: 'Koordinat dari Link Google Maps',
    },
    {
      regex: /[?&](?:q|query|ll)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i,
      label: 'Koordinat dari Link Maps',
    },
  ];

  for (const { regex, label } of patterns) {
    const match = trimmed.match(regex);
    if (!match) continue;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
    ) {
      return { lat, lng, label };
    }
  }

  return null;
}

function FreePlaceSearchControl({
  onPlaceChosen,
  compact = false,
}: {
  onPlaceChosen: (preview: SearchedPlacePreview, viewport: MapBoundsLiteral | null) => void;
  compact?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchPlaceCandidate[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const directCoord = useMemo(() => parseDirectLocationInput(query), [query]);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 3 || directCoord) {
      setResults([]);
      setSearchError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setSearchError(null);
      try {
        const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=6`;
        const arcgisUrl = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encodeURIComponent(
          trimmed
        )}&countryCode=IDN&outFields=Place_addr,City,Region&maxLocations=5&f=json`;
        const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=id&limit=5&q=${encodeURIComponent(
          trimmed
        )}`;
        const maptilerUrl = MAPTILER_API_KEY
          ? `https://api.maptiler.com/geocoding/${encodeURIComponent(trimmed)}.json?key=${encodeURIComponent(
              MAPTILER_API_KEY
            )}&country=id&limit=5`
          : null;

        const [photonRes, arcgisRes, nominatimRes, maptilerRes] = await Promise.allSettled([
          fetch(photonUrl, { signal: controller.signal, headers: { Accept: 'application/json' } }),
          fetch(arcgisUrl, { signal: controller.signal, headers: { Accept: 'application/json' } }),
          fetch(nominatimUrl, { signal: controller.signal, headers: { Accept: 'application/json' } }),
          maptilerUrl
            ? fetch(maptilerUrl, { signal: controller.signal, headers: { Accept: 'application/json' } })
            : Promise.reject(new Error('disabled')),
        ]);

        if (controller.signal.aborted) return;

        const merged: SearchPlaceCandidate[] = [];
        let anyOk = false;

        if (maptilerRes.status === 'fulfilled' && maptilerRes.value.ok) {
          anyOk = true;
          const mtJson = (await maptilerRes.value.json()) as { features?: MapTilerFeature[] };
          const features = Array.isArray(mtJson?.features) ? mtJson.features : [];
          features.forEach((feat, idx) => {
            const center = feat.center;
            if (!center || center.length < 2) return;
            const lng = Number(center[0]);
            const lat = Number(center[1]);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

            let viewport: MapBoundsLiteral | null = null;
            if (Array.isArray(feat.bbox) && feat.bbox.length === 4) {
              const [west, south, east, north] = feat.bbox.map(Number);
              if ([west, south, east, north].every((v) => Number.isFinite(v))) {
                viewport = { north, south, east, west };
              }
            }

            const primary =
              feat.text?.trim() || feat.place_name?.split(',')[0]?.trim() || 'Lokasi Terpilih';
            merged.push({
              id: `mt-${feat.id || idx}-${lat.toFixed(5)}-${lng.toFixed(5)}`,
              primary,
              secondary: feat.place_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
              lat,
              lng,
              viewport,
              sourceLabel: 'MapTiler',
              isIndonesia: feat.properties?.country_code?.toUpperCase() !== 'XX',
            });
          });
        }

        if (photonRes.status === 'fulfilled' && photonRes.value.ok) {
          anyOk = true;
          const photonJson = (await photonRes.value.json()) as { features?: PhotonFeature[] };
          const features = Array.isArray(photonJson?.features) ? photonJson.features : [];
          features.forEach((feat, idx) => {
            const coords = feat.geometry?.coordinates;
            const props = feat.properties || {};
            if (!coords || coords.length < 2) return;
            const lng = Number(coords[0]);
            const lat = Number(coords[1]);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

            const streetLine = [props.street, props.housenumber].filter(Boolean).join(' ').trim();
            const primary =
              props.name?.trim() ||
              streetLine ||
              props.district ||
              props.locality ||
              props.city ||
              'Lokasi';
            const areaParts = [
              streetLine && streetLine !== primary ? streetLine : '',
              props.district,
              props.locality,
              props.city || props.county,
              props.state,
              props.country,
            ].filter((part, i, arr) => Boolean(part) && part !== primary && arr.indexOf(part) === i);

            let viewport: MapBoundsLiteral | null = null;
            if (Array.isArray(props.extent) && props.extent.length === 4) {
              const [lon1, lat1, lon2, lat2] = props.extent.map(Number);
              if ([lon1, lat1, lon2, lat2].every((v) => Number.isFinite(v))) {
                viewport = {
                  south: Math.min(lat1, lat2),
                  north: Math.max(lat1, lat2),
                  west: Math.min(lon1, lon2),
                  east: Math.max(lon1, lon2),
                };
              }
            }

            merged.push({
              id: `photon-${props.osm_id ?? idx}-${lat.toFixed(5)}-${lng.toFixed(5)}`,
              primary,
              secondary: areaParts.join(', ') || `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
              lat,
              lng,
              viewport,
              sourceLabel: 'OSM',
              isIndonesia: props.countrycode?.toUpperCase() === 'ID',
            });
          });
        }

        if (nominatimRes.status === 'fulfilled' && nominatimRes.value.ok) {
          anyOk = true;
          const nomItems = (await nominatimRes.value.json()) as NominatimItem[];
          if (Array.isArray(nomItems)) {
            nomItems.forEach((item) => {
              const lat = Number(item.lat);
              const lng = Number(item.lon);
              if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

              let viewport: MapBoundsLiteral | null = null;
              if (item.boundingbox && item.boundingbox.length === 4) {
                const south = Number(item.boundingbox[0]);
                const north = Number(item.boundingbox[1]);
                const west = Number(item.boundingbox[2]);
                const east = Number(item.boundingbox[3]);
                if ([south, north, west, east].every((v) => Number.isFinite(v))) {
                  viewport = { north, south, east, west };
                }
              }

              const primary =
                item.name?.trim() || item.display_name.split(',')[0]?.trim() || 'Lokasi Terpilih';
              merged.push({
                id: `nom-${item.place_id}`,
                primary,
                secondary: item.display_name,
                lat,
                lng,
                viewport,
                sourceLabel: 'OSM',
                isIndonesia: true,
              });
            });
          }
        }

        if (arcgisRes.status === 'fulfilled' && arcgisRes.value.ok) {
          anyOk = true;
          const arcJson = (await arcgisRes.value.json()) as { candidates?: ArcGisCandidate[] };
          const candidates = Array.isArray(arcJson?.candidates) ? arcJson.candidates : [];
          candidates.forEach((cand, idx) => {
            const lat = Number(cand.location?.y);
            const lng = Number(cand.location?.x);
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || !cand.address) return;

            let viewport: MapBoundsLiteral | null = null;
            if (cand.extent) {
              const south = Number(cand.extent.ymin);
              const north = Number(cand.extent.ymax);
              const west = Number(cand.extent.xmin);
              const east = Number(cand.extent.xmax);
              if ([south, north, west, east].every((v) => Number.isFinite(v))) {
                viewport = { north, south, east, west };
              }
            }

            const primary = cand.address.split(',')[0]?.trim() || cand.address;
            const extraPlace = [
              cand.attributes?.Place_addr,
              cand.attributes?.City,
              cand.attributes?.Region,
            ]
              .filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i)
              .join(', ');

            merged.push({
              id: `arcgis-${idx}-${lat.toFixed(5)}-${lng.toFixed(5)}`,
              primary,
              secondary: extraPlace || cand.address,
              lat,
              lng,
              viewport,
              sourceLabel: 'ArcGIS',
              isIndonesia: true,
            });
          });
        }

        if (!anyOk) {
          throw new Error('Pencarian lokasi gagal terhubung ke layanan peta.');
        }

        // Prioritize Indonesian results, then deduplicate nearby identical names
        merged.sort((a, b) => Number(b.isIndonesia) - Number(a.isIndonesia));

        const deduped: SearchPlaceCandidate[] = [];
        for (const item of merged) {
          const normName = item.primary.toLowerCase().trim();
          const duplicate = deduped.some(
            (existing) =>
              existing.primary.toLowerCase().trim() === normName &&
              Math.abs(existing.lat - item.lat) < 0.002 &&
              Math.abs(existing.lng - item.lng) < 0.002
          );
          if (!duplicate) {
            deduped.push(item);
          }
          if (deduped.length >= 8) break;
        }

        setResults(deduped);
      } catch (err) {
        if (controller.signal.aborted) return;
        setSearchError(err instanceof Error ? err.message : 'Gagal mencari lokasi.');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, 350);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, directCoord]);

  function handleCoordinateSubmit() {
    if (!directCoord) return false;
    setOpen(false);
    onPlaceChosen(
      {
        name: `${directCoord.lat.toFixed(6)}, ${directCoord.lng.toFixed(6)}`,
        address: directCoord.label,
        location: { lat: directCoord.lat, lng: directCoord.lng },
      },
      null
    );
    return true;
  }

  function handlePickItem(item: SearchPlaceCandidate) {
    setQuery(item.primary);
    setOpen(false);
    onPlaceChosen(
      {
        name: item.primary,
        address: item.secondary,
        location: { lat: item.lat, lng: item.lng },
      },
      item.viewport
    );
  }

  return (
    <div
      ref={containerRef}
      className={compact ? 'relative flex-1 min-w-[180px] sm:max-w-xs' : 'relative w-full sm:w-80'}
    >
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (handleCoordinateSubmit()) {
                e.preventDefault();
              } else if (results.length > 0) {
                e.preventDefault();
                handlePickItem(results[0]);
              }
            }
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder={
            compact
              ? 'Cari area, koordinat, atau link Maps...'
              : 'Cari jalan, perumahan, koordinat, atau link Maps...'
          }
          className={
            compact
              ? 'w-full h-8 pl-8 pr-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs focus:outline-none focus:ring-2 focus:ring-blue-600'
              : 'w-full h-9 pl-9 pr-8 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600'
          }
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setResults([]);
              setOpen(false);
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-0.5 cursor-pointer"
            aria-label="Hapus pencarian lokasi"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && query.trim().length >= 3 && (
        <div className="absolute z-40 mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
          {directCoord ? (
            <button
              type="button"
              onClick={() => handleCoordinateSubmit()}
              className="w-full text-left px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
            >
              <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                Arahkan ke {directCoord.lat.toFixed(6)}, {directCoord.lng.toFixed(6)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {directCoord.label} · Klik atau tekan Enter
              </p>
            </button>
          ) : loading ? (
            <div className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">
              Mencari lokasi...
            </div>
          ) : searchError ? (
            <div className="px-3 py-2.5 text-xs text-amber-700 dark:text-amber-300">
              {searchError}
            </div>
          ) : results.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">
              Lokasi tidak ditemukan. Coba kata kunci lebih singkat (mis. nama jalan/kecamatan), ketik koordinat, atau tempel link Google Maps.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
              {results.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => handlePickItem(item)}
                    className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        {item.primary}
                      </p>
                      <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500 shrink-0">
                        {item.sourceLabel}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {item.secondary}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function FreeNetworkMapPanel({
  nodes,
  filteredNodes,
  cables,
  filteredCables,
  nodeById,
  customerByKey,
  odpStatsById,
  selectedNodeId,
  onSelectNode,
  selectedCableId,
  onSelectCable,
  mapTypeId,
  showLinks,
  showCables,
  pickMode,
  onMapClickPick,
  drawCableMode,
  draftCablePath,
  draftCableColor,
  onAddCableVertex,
  onRemoveCableVertex,
  onUndoCableVertex,
  onClearCableDraft,
  onFinishCableDraft,
  onCancelCableDraft,
  onEditCableInfo,
  onEditCableRoute,
  onDeleteCable,
  focusRequest,
  fitNonce,
  searchedPreview,
  onClearSearchedPreview,
  onAddFromSearchedPreview,
  onAddAtSameLocation,
  onEditNode,
  onDeleteNode,
  userRole,
  branches,
  selectedBranchId,
  onChangeBranchId,
  typeFilter,
  onChangeTypeFilter,
  onChangeMapTypeId,
  onToggleCables,
  onToggleLinks,
  onFitMap,
  hasDataForFit,
  onReloadData,
  loading,
  onLocateUser,
  locatingGps,
  onTogglePickMode,
  onStartDrawCable,
  onOpenAddModal,
  onPlaceChosen,
  isFullscreen,
  onToggleFullscreen,
}: MapCanvasPanelProps) {
  const [cableSnapGroup, setCableSnapGroup] = useState<NodeLocationGroup | null>(null);
  const [showFiltersPopover, setShowFiltersPopover] = useState(false);
  const [satelliteSource, setSatelliteSource] = useState<FreeSatelliteSource>(() => {
    if (!MAPTILER_API_KEY) return 'esri';
    try {
      const saved = window.localStorage.getItem(SATELLITE_SOURCE_STORAGE_KEY);
      if (saved === 'esri' || saved === 'maptiler') return saved;
    } catch {
      // ignore storage access issues
    }
    return 'maptiler';
  });

  function handleChangeSatelliteSource(next: FreeSatelliteSource) {
    setSatelliteSource(next);
    try {
      window.localStorage.setItem(SATELLITE_SOURCE_STORAGE_KEY, next);
    } catch {
      // ignore storage access issues
    }
  }

  const effectiveSatelliteSource: FreeSatelliteSource =
    MAPTILER_API_KEY && satelliteSource === 'maptiler' ? 'maptiler' : 'esri';

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const topologyLayerRef = useRef<L.LayerGroup | null>(null);
  const cablesLayerRef = useRef<L.LayerGroup | null>(null);
  const draftLayerRef = useRef<L.LayerGroup | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const searchLayerRef = useRef<L.LayerGroup | null>(null);
  const popupRef = useRef<L.Popup | null>(null);
  const [popupMountEl] = useState(() => document.createElement('div'));
  const hasAutoFittedRef = useRef(false);

  const interactionRef = useRef({
    drawCableMode,
    pickMode,
    onAddCableVertex,
    onMapClickPick,
    onSelectNode,
    onSelectCable,
  });
  interactionRef.current = {
    drawCableMode,
    pickMode,
    onAddCableVertex,
    onMapClickPick,
    onSelectNode,
    onSelectCable,
  };

  useEffect(() => {
    if (!drawCableMode) {
      setCableSnapGroup(null);
    }
  }, [drawCableMode]);

  useEffect(() => {
    if (pickMode || drawCableMode) {
      setShowFiltersPopover(false);
    }
  }, [pickMode, drawCableMode]);

  const hasCustomFilter =
    selectedBranchId !== 'all' ||
    typeFilter !== 'all' ||
    !showCables ||
    !showLinks ||
    mapTypeId !== 'roadmap';

  const locationGroups = useMemo(
    () => groupNodesByLocation(filteredNodes, 2),
    [filteredNodes]
  );

  const selectedGroupInfo = useMemo(() => {
    if (drawCableMode || selectedNodeId === null) return null;
    for (const group of locationGroups) {
      const match = group.nodes.find((n) => n.id === selectedNodeId);
      if (match) {
        return { group, activeNode: match };
      }
    }
    return null;
  }, [drawCableMode, selectedNodeId, locationGroups]);

  const selectedCable = useMemo(
    () => (!drawCableMode ? cables.find((c) => c.id === selectedCableId) || null : null),
    [cables, selectedCableId, drawCableMode]
  );
  const selectedCableMidpoint = useMemo(
    () => (selectedCable ? getCableMidpoint(selectedCable.path) : null),
    [selectedCable]
  );

  const draftLengthMeters = useMemo(
    () => computePathMeters(draftCablePath),
    [draftCablePath]
  );

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [DEFAULT_CENTER.lat, DEFAULT_CENTER.lng],
      zoom: 13,
      zoomControl: false,
      attributionControl: true,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    baseLayerGroupRef.current = L.layerGroup().addTo(map);
    topologyLayerRef.current = L.layerGroup().addTo(map);
    cablesLayerRef.current = L.layerGroup().addTo(map);
    draftLayerRef.current = L.layerGroup().addTo(map);
    markersLayerRef.current = L.layerGroup().addTo(map);
    searchLayerRef.current = L.layerGroup().addTo(map);

    popupRef.current = L.popup({
      maxWidth: 340,
      minWidth: 240,
      closeButton: false,
      autoPan: true,
      autoPanPaddingTopLeft: L.point(16, 72),
      autoPanPaddingBottomRight: L.point(16, 24),
    });

    map.on('click', (ev: L.LeafletMouseEvent) => {
      const curr = interactionRef.current;
      if (curr.drawCableMode) {
        setCableSnapGroup(null);
        curr.onAddCableVertex(ev.latlng.lat, ev.latlng.lng);
        return;
      }
      if (curr.pickMode) {
        curr.onMapClickPick(ev.latlng.lat, ev.latlng.lng);
        return;
      }
      setCableSnapGroup(null);
      curr.onSelectNode(null);
      curr.onSelectCable(null);
    });

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      baseLayerGroupRef.current = null;
      topologyLayerRef.current = null;
      cablesLayerRef.current = null;
      draftLayerRef.current = null;
      markersLayerRef.current = null;
      searchLayerRef.current = null;
      popupRef.current = null;
    };
  }, []);

  // Resize Leaflet cleanly when entering/exiting fullscreen
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [isFullscreen]);

  // Update cursor when pickMode or drawCableMode changes
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;
    container.style.cursor = pickMode || drawCableMode ? 'crosshair' : '';
  }, [pickMode, drawCableMode]);

  // Sync base tile layer with mapTypeId & satelliteSource
  useEffect(() => {
    const group = baseLayerGroupRef.current;
    if (!group) return;
    group.clearLayers();

    if (mapTypeId === 'roadmap') {
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors',
      }).addTo(group);
      return;
    }

    if (effectiveSatelliteSource === 'maptiler' && MAPTILER_API_KEY) {
      L.tileLayer(
        `https://api.maptiler.com/tiles/satellite-v2/{z}/{x}/{y}.jpg?key=${encodeURIComponent(
          MAPTILER_API_KEY
        )}`,
        {
          tileSize: 512,
          zoomOffset: -1,
          minZoom: 0,
          maxZoom: 20,
          crossOrigin: true,
          attribution: '&copy; MapTiler &copy; OpenStreetMap contributors',
        }
      ).addTo(group);
    } else {
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
        }
      ).addTo(group);
    }

    if (mapTypeId === 'hybrid') {
      L.tileLayer(
        'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{r}.png',
        {
          subdomains: 'abcd',
          maxNativeZoom: 19,
          maxZoom: 20,
          attribution: '&copy; CARTO &copy; OpenStreetMap contributors',
        }
      ).addTo(group);
    }
  }, [mapTypeId, effectiveSatelliteSource]);

  // Auto-fit on initial load and on explicit fitNonce trigger
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const coords: Array<[number, number]> = [];
    for (const n of filteredNodes) {
      coords.push([n.latitude, n.longitude]);
    }
    for (const c of filteredCables) {
      for (const pt of c.path) {
        coords.push([pt.lat, pt.lng]);
      }
    }

    if (coords.length === 0) return;
    if (hasAutoFittedRef.current && fitNonce === 0) return;

    hasAutoFittedRef.current = true;
    if (coords.length === 1) {
      map.setView(coords[0], 16);
    } else {
      map.fitBounds(L.latLngBounds(coords), { padding: [52, 52], maxZoom: 17 });
    }
  }, [filteredNodes, filteredCables, fitNonce]);

  // Handle focusRequest (search, click item, GPS)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusRequest) return;
    if (focusRequest.viewport) {
      const { south, west, north, east } = focusRequest.viewport;
      map.fitBounds(
        [
          [south, west],
          [north, east],
        ],
        { padding: [48, 48], maxZoom: 17 }
      );
      return;
    }
    map.setView([focusRequest.center.lat, focusRequest.center.lng], focusRequest.zoom || 17);
  }, [focusRequest]);

  // Render topology uplink polylines
  useEffect(() => {
    const group = topologyLayerRef.current;
    if (!group) return;
    group.clearLayers();
    if (!showLinks) return;

    const nodeLookup: Record<number, (typeof nodes)[number]> = {};
    for (const n of nodes) {
      nodeLookup[n.id] = n;
    }

    for (const node of filteredNodes) {
      if (!node.parent_node_id) continue;
      const parent = nodeLookup[node.parent_node_id];
      if (!parent) continue;

      const parentCustomer = parent.customer_name
        ? customerByKey[`${parent.branch_id}:${parent.customer_name}`]
        : undefined;
      const color = getPinAppearance(parent, parentCustomer).lineColor;

      L.polyline(
        [
          [parent.latitude, parent.longitude],
          [node.latitude, node.longitude],
        ],
        {
          color,
          opacity: 0.72,
          weight: 2.5,
          dashArray: '6 6',
          interactive: false,
        }
      ).addTo(group);
    }
  }, [nodes, filteredNodes, showLinks, customerByKey]);

  // Render saved cables & draft cable
  useEffect(() => {
    const cableGroup = cablesLayerRef.current;
    const draftGroup = draftLayerRef.current;
    if (!cableGroup || !draftGroup) return;

    cableGroup.clearLayers();
    draftGroup.clearLayers();

    if (showCables) {
      const interactive = !pickMode && !drawCableMode;
      for (const cable of filteredCables) {
        if (!cable.path || cable.path.length < 2) continue;
        const isSelected = cable.id === selectedCableId;
        const color = getEffectiveCableColor(cable, nodeById, customerByKey);
        const poly = L.polyline(
          cable.path.map((pt) => [pt.lat, pt.lng] as [number, number]),
          {
            color,
            opacity: isSelected ? 1 : 0.88,
            weight: isSelected ? 6 : 4,
            interactive,
          }
        ).addTo(cableGroup);

        if (interactive) {
          poly.on('click', (ev: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(ev);
            setCableSnapGroup(null);
            onSelectNode(null);
            onSelectCable(cable.id);
          });
        }
      }
    }

    if (drawCableMode && draftCablePath.length > 0) {
      if (draftCablePath.length >= 2) {
        L.polyline(
          draftCablePath.map((pt) => [pt.lat, pt.lng] as [number, number]),
          {
            color: draftCableColor || '#7c3aed',
            opacity: 0.95,
            weight: 4,
            dashArray: '8 6',
            interactive: false,
          }
        ).addTo(draftGroup);
      }

      draftCablePath.forEach((pt, idx) => {
        const vMarker = L.marker([pt.lat, pt.lng], {
          icon: createDraftVertexIcon(idx),
          zIndexOffset: 700,
          title: `Titik belok #${idx + 1} (klik untuk hapus)`,
        }).addTo(draftGroup);
        vMarker.on('click', (ev: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(ev);
          onRemoveCableVertex(idx);
        });
      });
    }
  }, [
    filteredCables,
    nodeById,
    customerByKey,
    showCables,
    selectedCableId,
    pickMode,
    drawCableMode,
    draftCablePath,
    draftCableColor,
    onSelectNode,
    onSelectCable,
    onRemoveCableVertex,
  ]);

  // Render device group markers
  useEffect(() => {
    const group = markersLayerRef.current;
    if (!group) return;
    group.clearLayers();

    for (const locGroup of locationGroups) {
      const isMulti = locGroup.nodes.length > 1;
      const activeNode =
        locGroup.nodes.find((n) => n.id === selectedNodeId) || locGroup.nodes[0];
      const isSelected =
        !drawCableMode && locGroup.nodes.some((n) => n.id === selectedNodeId);
      const customerStatus = activeNode.customer_name
        ? customerByKey[`${activeNode.branch_id}:${activeNode.customer_name}`]
        : undefined;
      const appearance = getPinAppearance(activeNode, customerStatus);
      const activeOdpStats =
        activeNode.node_type === 'odp' ? odpStatsById[activeNode.id] : undefined;
      const glyph = getNodePinGlyph(activeNode);

      const tooltipText = isMulti
        ? `${locGroup.nodes.length} perangkat di titik ini: ${locGroup.nodes
            .map((n) => n.name)
            .join(', ')}`
        : `${formatNodeTypeDisplay(activeNode)} · ${activeNode.name}${
            activeOdpStats && activeOdpStats.totalPorts !== null
              ? ` (Sisa ${activeOdpStats.remainingPorts}/${activeOdpStats.totalPorts} port)`
              : ''
          }`;

      const marker = L.marker([locGroup.latitude, locGroup.longitude], {
        icon: createPinDivIcon({
          background: appearance.background,
          borderColor: appearance.borderColor,
          glyphColor: appearance.glyphColor,
          glyph,
          isSelected,
          isMulti,
          multiCount: locGroup.nodes.length,
        }),
        title: tooltipText,
        zIndexOffset: isSelected ? 550 : isMulti ? 300 : 100,
      }).addTo(group);

      marker.on('click', (ev: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(ev);
        if (drawCableMode) {
          if (locGroup.nodes.length === 1) {
            const only = locGroup.nodes[0];
            onAddCableVertex(only.latitude, only.longitude, only.id);
          } else {
            setCableSnapGroup(locGroup);
          }
          return;
        }
        onSelectCable(null);
        onSelectNode(activeNode.id);
      });
    }
  }, [
    locationGroups,
    selectedNodeId,
    drawCableMode,
    customerByKey,
    odpStatsById,
    onAddCableVertex,
    onSelectCable,
    onSelectNode,
  ]);

  // Render searched place marker
  useEffect(() => {
    const group = searchLayerRef.current;
    if (!group) return;
    group.clearLayers();
    if (!searchedPreview) return;

    const marker = L.marker([searchedPreview.location.lat, searchedPreview.location.lng], {
      icon: createPinDivIcon({
        background: '#0f172a',
        borderColor: '#ffffff',
        glyphColor: '#ffffff',
        glyph: '?',
        isSelected: true,
        isMulti: false,
        multiCount: 1,
      }),
      title: searchedPreview.name,
      zIndexOffset: 650,
    }).addTo(group);

    marker.on('click', (ev: L.LeafletMouseEvent) => {
      L.DomEvent.stopPropagation(ev);
    });
  }, [searchedPreview]);

  // Open / close single React-portal Leaflet popup at active anchor
  const activePopupLatLng = useMemo(() => {
    if (drawCableMode && cableSnapGroup) {
      return { lat: cableSnapGroup.latitude, lng: cableSnapGroup.longitude, offset: [0, -36] as [number, number] };
    }
    if (selectedGroupInfo) {
      return {
        lat: selectedGroupInfo.group.latitude,
        lng: selectedGroupInfo.group.longitude,
        offset: [0, -36] as [number, number],
      };
    }
    if (selectedCable && selectedCableMidpoint) {
      return {
        lat: selectedCableMidpoint.lat,
        lng: selectedCableMidpoint.lng,
        offset: [0, -6] as [number, number],
      };
    }
    if (searchedPreview) {
      return {
        lat: searchedPreview.location.lat,
        lng: searchedPreview.location.lng,
        offset: [0, -36] as [number, number],
      };
    }
    return null;
  }, [drawCableMode, cableSnapGroup, selectedGroupInfo, selectedCable, selectedCableMidpoint, searchedPreview]);

  useEffect(() => {
    const map = mapRef.current;
    const popup = popupRef.current;
    if (!map || !popup) return;

    if (!activePopupLatLng) {
      map.closePopup(popup);
      return;
    }

    popup.options.offset = L.point(activePopupLatLng.offset[0], activePopupLatLng.offset[1]);
    popup.setLatLng([activePopupLatLng.lat, activePopupLatLng.lng]);
    popup.setContent(popupMountEl);
    popup.openOn(map);
  }, [activePopupLatLng, popupMountEl]);

  function renderPopupContent() {
    if (drawCableMode && cableSnapGroup) {
      return (
        <div className="text-slate-900 space-y-2 py-0.5 min-w-[220px]">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-800">
              Pilih Perangkat di Titik Ini ({cableSnapGroup.nodes.length})
            </p>
            <button
              type="button"
              onClick={() => setCableSnapGroup(null)}
              className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Tutup"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-1 max-h-40 overflow-y-auto">
            {cableSnapGroup.nodes.map((n) => {
              const nCust = n.customer_name
                ? customerByKey[`${n.branch_id}:${n.customer_name}`]
                : undefined;
              const nApp = getPinAppearance(n, nCust);
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    onAddCableVertex(n.latitude, n.longitude, n.id);
                    setCableSnapGroup(null);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-md border border-slate-200 hover:border-violet-400 hover:bg-violet-50 text-xs flex items-center gap-2 cursor-pointer"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: nApp.background }}
                  />
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">{n.name}</p>
                    <p className="text-[11px] text-slate-500 truncate">
                      {formatNodeTypeDisplay(n)}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              onAddCableVertex(cableSnapGroup.latitude, cableSnapGroup.longitude);
              setCableSnapGroup(null);
            }}
            className="w-full text-center px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-medium text-slate-700 cursor-pointer"
          >
            Koordinat Saja (Tanpa Tautan Perangkat)
          </button>
        </div>
      );
    }

    if (selectedGroupInfo) {
      const { group, activeNode } = selectedGroupInfo;
      const isMulti = group.nodes.length > 1;
      const parentNode = activeNode.parent_node_id
        ? nodeById[activeNode.parent_node_id]
        : undefined;
      const customerStatus = activeNode.customer_name
        ? customerByKey[`${activeNode.branch_id}:${activeNode.customer_name}`]
        : undefined;
      const activeOdpStats =
        activeNode.node_type === 'odp' ? odpStatsById[activeNode.id] : undefined;
      const uplinkDistance = parentNode ? haversineMeters(activeNode, parentNode) : null;
      const directionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${activeNode.latitude},${activeNode.longitude}`;
      const waUrl = customerStatus?.whatsappNumber
        ? buildWhatsAppUrl(
            customerStatus.whatsappNumber,
            `Halo Bapak/Ibu ${customerStatus.name}, kami dari tim teknis Starnet (${activeNode.branch_name}).`
          )
        : null;

      return (
        <div className="text-slate-900 space-y-2.5 py-0.5 min-w-[245px]">
          {isMulti && (
            <div className="space-y-1.5 border-b border-slate-200 pb-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                  <Layers className="w-3.5 h-3.5 text-blue-600" />
                  <span>Titik Bersama · {group.nodes.length} Perangkat</span>
                </span>
                <button
                  type="button"
                  onClick={() => onSelectNode(null)}
                  className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Tutup detail titik"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
                {group.nodes.map((item) => {
                  const itemCust = item.customer_name
                    ? customerByKey[`${item.branch_id}:${item.customer_name}`]
                    : undefined;
                  const itemApp = getPinAppearance(item, itemCust);
                  const itemOdpStats =
                    item.node_type === 'odp' ? odpStatsById[item.id] : undefined;
                  const isItemActive = item.id === activeNode.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectNode(item.id)}
                      className={`w-full text-left px-2 py-1.5 rounded-md border text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                        isItemActive
                          ? 'border-blue-500 bg-blue-50 text-slate-900'
                          : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: itemApp.background }}
                        />
                        <div className="min-w-0">
                          <p className="font-semibold truncate">{item.name}</p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {formatNodeTypeDisplay(item)}
                            {itemCust
                              ? ` · ${itemCust.status === 'aktif' ? 'Aktif' : 'Nonaktif'}`
                              : ''}
                            {itemOdpStats && itemOdpStats.totalPorts !== null
                              ? itemOdpStats.remainingPorts === 0
                                ? ' · Penuh'
                                : ` · Sisa ${itemOdpStats.remainingPorts}/${itemOdpStats.totalPorts}`
                              : ''}
                          </p>
                        </div>
                      </div>
                      {isItemActive && (
                        <span className="text-[10px] font-semibold text-blue-700 shrink-0">
                          Dipilih
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {formatNodeTypeDisplay(activeNode)} · {activeNode.branch_name}
              </p>
              <h4 className="text-sm font-bold text-slate-900 mt-0.5">{activeNode.name}</h4>
            </div>
            {!isMulti && (
              <button
                type="button"
                onClick={() => onSelectNode(null)}
                className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Tutup detail titik"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {activeNode.customer_name && (
            <div className="text-xs rounded-md bg-slate-50 border border-slate-200 px-2.5 py-1.5 space-y-0.5">
              <p className="font-mono font-medium text-slate-800">
                PPPoE: {activeNode.customer_name}
              </p>
              {customerStatus ? (
                <p
                  className={
                    customerStatus.status === 'aktif'
                      ? 'text-emerald-700 font-medium'
                      : 'text-red-700 font-medium'
                  }
                >
                  {customerStatus.status === 'aktif' ? 'Aktif' : 'Tidak Aktif'}
                  {' · '}
                  {customerStatus.profile}
                  {customerStatus.activeAddress ? ` · ${customerStatus.activeAddress}` : ''}
                </p>
              ) : (
                <p className="text-slate-500">Status PPPoE cabang belum termuat</p>
              )}
            </div>
          )}

          {activeNode.node_type === 'odp' && activeOdpStats && (
            <div
              className={`text-xs rounded-md border px-2.5 py-1.5 space-y-0.5 ${
                activeOdpStats.totalPorts === null
                  ? 'bg-slate-50 border-slate-200 text-slate-700'
                  : activeOdpStats.remainingPorts === 0 || activeOdpStats.overCapacity
                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                    : activeOdpStats.remainingPorts === 1
                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {activeOdpStats.totalPorts !== null ? (
                <>
                  <p className="font-semibold">
                    {activeOdpStats.overCapacity
                      ? `Melebihi Kapasitas (${activeOdpStats.usedPorts}/${activeOdpStats.totalPorts} port)`
                      : activeOdpStats.remainingPorts === 0
                        ? `Port Penuh (0 / ${activeOdpStats.totalPorts} tersisa)`
                        : `Port Tersisa: ${activeOdpStats.remainingPorts} / ${activeOdpStats.totalPorts} port`}
                  </p>
                  <p className="text-[11px] opacity-90">
                    {activeOdpStats.usedPorts} terpasang
                    {activeOdpStats.connectedNames.length > 0
                      ? ` (${activeOdpStats.connectedNames.slice(0, 3).join(', ')}${
                          activeOdpStats.connectedNames.length > 3
                            ? ` +${activeOdpStats.connectedNames.length - 3}`
                            : ''
                        })`
                      : ''}
                  </p>
                </>
              ) : (
                <p className="font-medium">
                  Terpasang: {activeOdpStats.usedPorts} perangkat/jalur
                  <span className="text-slate-500 font-normal">
                    {' '}
                    (pilih jenis splitter untuk hitung sisa port)
                  </span>
                </p>
              )}
            </div>
          )}

          <div className="text-xs text-slate-600 space-y-1">
            {activeNode.node_type === 'odp' && (activeNode.odp_level || activeNode.odp_ratio) && (
              <p>
                <span className="text-slate-500">Spesifikasi ODP:</span>{' '}
                <span className="font-medium text-slate-800">
                  {activeNode.odp_level ? ODP_LEVEL_LABELS[activeNode.odp_level] : 'ODP'}
                  {activeNode.odp_ratio ? ` · Splitter ${activeNode.odp_ratio}` : ''}
                </span>
              </p>
            )}
            {parentNode && (
              <p>
                <span className="text-slate-500">Uplink:</span>{' '}
                <span className="font-medium text-slate-800">{parentNode.name}</span>
                {uplinkDistance !== null && (
                  <span className="font-mono text-slate-500">
                    {' '}
                    · ±{formatDistanceMeters(uplinkDistance)}
                  </span>
                )}
              </p>
            )}
            {activeNode.capacity && (
              <p>
                <span className="text-slate-500">Kapasitas:</span> {activeNode.capacity}
              </p>
            )}
            {activeNode.address && (
              <p>
                <span className="text-slate-500">Alamat:</span> {activeNode.address}
              </p>
            )}
            {activeNode.notes && <p className="text-slate-500 italic">{activeNode.notes}</p>}
            <p className="font-mono text-[11px] text-slate-500">
              {activeNode.latitude.toFixed(6)}, {activeNode.longitude.toFixed(6)}
            </p>
          </div>

          <div className="pt-1.5 border-t border-slate-200 flex flex-wrap items-center gap-1.5">
            <a
              href={directionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
            >
              <Navigation className="w-3 h-3" />
              <span>Rute</span>
            </a>
            {waUrl && (
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium"
              >
                <MessageCircle className="w-3 h-3" />
                <span>WA</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => onAddAtSameLocation(activeNode)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-medium cursor-pointer"
              title="Tambah perangkat lain di titik koordinat ini"
            >
              <Plus className="w-3 h-3" />
              <span>Di Titik Ini</span>
            </button>
            <button
              type="button"
              onClick={() => onEditNode(activeNode)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
              <span>Edit</span>
            </button>
            <button
              type="button"
              onClick={() => onDeleteNode(activeNode)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-medium cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Hapus</span>
            </button>
          </div>
        </div>
      );
    }

    if (selectedCable) {
      return (
        <div className="text-slate-900 space-y-2 py-0.5 min-w-[240px]">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {CABLE_TYPE_LABELS[selectedCable.cable_type]} · {selectedCable.branch_name}
              </p>
              <div className="flex items-center gap-2 mt-0.5">
                <span
                  className="w-3 h-1.5 rounded-full inline-block shrink-0"
                  style={{
                    backgroundColor: getEffectiveCableColor(
                      selectedCable,
                      nodeById,
                      customerByKey
                    ),
                  }}
                />
                <h4 className="text-sm font-bold text-slate-900">{selectedCable.name}</h4>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onSelectCable(null)}
              className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Tutup detail kabel"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="text-xs rounded-md bg-slate-50 border border-slate-200 px-2.5 py-1.5 space-y-0.5">
            <p className="font-mono font-semibold text-slate-800">
              Panjang Jalur: {formatDistanceMeters(selectedCable.length_meters)}
            </p>
            <p className="text-slate-600">
              Estimasi +10% slack: {formatDistanceMeters(selectedCable.length_meters * 1.1)} ·{' '}
              {selectedCable.path.length} titik
            </p>
          </div>

          <div className="text-xs text-slate-600 space-y-1">
            {selectedCable.core_spec && (
              <p>
                <span className="text-slate-500">Spesifikasi:</span> {selectedCable.core_spec}
              </p>
            )}
            {(selectedCable.from_node_name || selectedCable.to_node_name) && (
              <p>
                <span className="text-slate-500">Koneksi:</span>{' '}
                <span className="font-medium text-slate-800">
                  {selectedCable.from_node_name || 'Titik Bebas'}
                </span>{' '}
                &rarr;{' '}
                <span className="font-medium text-slate-800">
                  {selectedCable.to_node_name || 'Titik Bebas'}
                </span>
              </p>
            )}
            {selectedCable.notes && <p className="text-slate-500 italic">{selectedCable.notes}</p>}
          </div>

          <div className="pt-1.5 border-t border-slate-200 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onEditCableRoute(selectedCable)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium cursor-pointer"
            >
              <Route className="w-3 h-3" />
              <span>Ubah Jalur</span>
            </button>
            <button
              type="button"
              onClick={() => onEditCableInfo(selectedCable)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
              <span>Edit</span>
            </button>
            <button
              type="button"
              onClick={() => onDeleteCable(selectedCable)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-medium cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Hapus</span>
            </button>
          </div>
        </div>
      );
    }

    if (searchedPreview) {
      return (
        <div className="text-slate-900 space-y-2 py-0.5 min-w-[210px]">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Hasil Pencarian Lokasi
              </p>
              <p className="text-sm font-bold text-slate-900 mt-0.5">{searchedPreview.name}</p>
            </div>
            <button
              type="button"
              onClick={onClearSearchedPreview}
              className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Tutup hasil pencarian"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-xs text-slate-600">{searchedPreview.address}</p>
          <button
            type="button"
            onClick={() => onAddFromSearchedPreview(searchedPreview)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Simpan sebagai Titik Jaringan</span>
          </button>
        </div>
      );
    }

    return null;
  }

  const popupContent = renderPopupContent();

  return (
    <div className={`relative w-full ${isFullscreen ? 'flex-1 h-full' : 'h-[540px] lg:h-[640px]'}`}>
      {!pickMode && !drawCableMode && (
        <div className="absolute top-3 left-3 right-3 z-20 pointer-events-none flex flex-col gap-2">
          <div className="pointer-events-auto bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200/90 dark:border-slate-700/90 rounded-xl shadow-md px-2.5 py-2 flex flex-wrap items-center gap-1.5">
            <FreePlaceSearchControl compact onPlaceChosen={onPlaceChosen} />

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenAddModal}
                disabled={branches.length === 0}
                title="Tambah titik infrastruktur baru"
                className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Titik</span>
              </button>

              <button
                type="button"
                onClick={onTogglePickMode}
                title="Klik di peta untuk memilih koordinat titik baru"
                className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span className="hidden sm:inline">Pilih di Peta</span>
              </button>

              <button
                type="button"
                onClick={onStartDrawCable}
                disabled={branches.length === 0}
                title="Gambar jalur kabel baru di peta"
                className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Route className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                <span className="hidden sm:inline">Kabel</span>
              </button>
            </div>

            <div className="ml-auto flex items-center gap-1.5">
              <span className="hidden md:inline-flex items-center h-6 px-2 rounded-md bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                {mapTypeId !== 'roadmap' && effectiveSatelliteSource === 'maptiler'
                  ? 'Peta Gratis (MapTiler)'
                  : 'Peta Gratis (OSM)'}
              </span>

              <button
                type="button"
                onClick={onLocateUser}
                disabled={locatingGps}
                title="Pusatkan ke lokasi GPS saya"
                aria-label="Lokasi Saya"
                className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors shrink-0 cursor-pointer disabled:opacity-60"
              >
                <LocateFixed className={`w-3.5 h-3.5 ${locatingGps ? 'animate-pulse text-blue-600' : ''}`} />
              </button>

              <button
                type="button"
                onClick={() => setShowFiltersPopover((prev) => !prev)}
                title="Filter, layer peta, dan legenda warna"
                className={`relative inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showFiltersPopover
                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Filter</span>
                {hasCustomFilter && (
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-600 dark:bg-blue-400 shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={onToggleFullscreen}
                title={isFullscreen ? 'Keluar dari mode layar penuh' : 'Mode layar penuh untuk edit peta'}
                aria-label={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
                className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isFullscreen
                    ? 'border-slate-800 bg-slate-900 text-white dark:border-slate-200 dark:bg-slate-100 dark:text-slate-900'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
                }`}
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Keluar Full</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Full Screen</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {showFiltersPopover && (
            <div className="pointer-events-auto bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200/90 dark:border-slate-700/90 rounded-xl shadow-lg p-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {userRole === 'admin' && (
                  <select
                    value={selectedBranchId}
                    onChange={(e) => onChangeBranchId(e.target.value)}
                    aria-label="Filter cabang"
                    className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="all">Semua Cabang</option>
                    {branches.map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  value={typeFilter}
                  onChange={(e) => onChangeTypeFilter(e.target.value as 'all' | NetworkMapNodeType)}
                  aria-label="Filter tipe titik"
                  className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="all">Semua Tipe Titik</option>
                  <option value="cabang">Cabang / Router</option>
                  <option value="olt">OLT</option>
                  <option value="odp">ODP</option>
                  <option value="pelanggan">Pelanggan / ONT</option>
                </select>

                <select
                  value={mapTypeId}
                  onChange={(e) => onChangeMapTypeId(e.target.value as MapLayerType)}
                  aria-label="Tampilan peta"
                  className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="roadmap">Peta Jalan (OSM)</option>
                  <option value="hybrid">Satelit + Label</option>
                  <option value="satellite">Satelit</option>
                </select>

                {MAPTILER_API_KEY && mapTypeId !== 'roadmap' && (
                  <select
                    value={effectiveSatelliteSource}
                    onChange={(e) =>
                      handleChangeSatelliteSource(e.target.value as FreeSatelliteSource)
                    }
                    aria-label="Sumber citra satelit"
                    className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="maptiler">Satelit: MapTiler</option>
                    <option value="esri">Satelit: Esri</option>
                  </select>
                )}

                <button
                  type="button"
                  onClick={onToggleCables}
                  className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    showCables
                      ? 'border-violet-600 bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Route className="w-3.5 h-3.5" />
                  <span>Kabel</span>
                </button>

                <button
                  type="button"
                  onClick={onToggleLinks}
                  className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    showLinks
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Cable className="w-3.5 h-3.5" />
                  <span>Uplink</span>
                </button>

                <button
                  type="button"
                  onClick={onFitMap}
                  disabled={!hasDataForFit}
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <span>Paskan Peta</span>
                </button>

                <button
                  type="button"
                  onClick={onReloadData}
                  disabled={loading}
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span>Muat Ulang</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                <span className="font-medium text-slate-700 dark:text-slate-300">Pin:</span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-blue-600 inline-block" /> Router
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-indigo-600 inline-block" /> OLT
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-amber-600 inline-block" /> ODP 1
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-cyan-600 inline-block" /> ODP 2
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-purple-600 inline-block" /> ODP 3
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-pink-600 inline-block" /> ODP 4
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-orange-600 inline-block" /> ODP 5
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-600 inline-block" /> Aktif
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-rose-600 inline-block" /> Nonaktif
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {pickMode && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs sm:text-sm font-medium shadow-md flex items-center gap-2.5 max-w-[95%]">
          <Crosshair className="w-4 h-4 shrink-0" />
          <span className="truncate">Klik lokasi di peta untuk menetapkan koordinat</span>
          <button
            type="button"
            onClick={onTogglePickMode}
            className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-blue-700 hover:bg-blue-800 text-xs font-medium shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Batal</span>
          </button>
        </div>
      )}

      {drawCableMode && (
        <div className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-900/92 dark:bg-slate-950/95 text-white shadow-lg border border-slate-700/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <Route className="w-4 h-4 text-violet-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold truncate">
                Mode Gambar Jalur Kabel · {draftCablePath.length} titik ·{' '}
                <span className="font-mono text-violet-300">{formatDistanceMeters(draftLengthMeters)}</span>
              </p>
              <p className="text-[11px] text-slate-300 truncate">
                Klik peta atau klik pin infrastruktur untuk menggambar belokan jalur kabel.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onUndoCableVertex}
              disabled={draftCablePath.length === 0}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 disabled:opacity-40 cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span>Undo</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCableSnapGroup(null);
                onClearCableDraft();
              }}
              disabled={draftCablePath.length === 0}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 disabled:opacity-40 cursor-pointer"
            >
              <span>Reset</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCableSnapGroup(null);
                onCancelCableDraft();
              }}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Batal</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCableSnapGroup(null);
                onFinishCableDraft();
              }}
              disabled={draftCablePath.length < 2}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-xs font-semibold text-white disabled:opacity-40 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Selesai &amp; Simpan</span>
            </button>
          </div>
        </div>
      )}

      <div ref={mapContainerRef} className="w-full h-full relative z-0 isolate bg-slate-100 dark:bg-slate-800" />
      {popupContent ? createPortal(popupContent, popupMountEl) : null}
    </div>
  );
}
