import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  APILoadingStatus,
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  Cable,
  Check,
  Crosshair,
  Layers,
  LocateFixed,
  MapPin,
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
import { apiRequest } from '../api';
import {
  isGmpQuotaError,
  useAutocompleteSuggestions,
} from '../hooks/useAutocompleteSuggestions';
import type {
  AuthUser,
  Branch,
  NetworkCableLatLng,
  NetworkCableType,
  NetworkMapCable,
  NetworkMapNode,
  NetworkMapNodeType,
  OdpLevel,
  OdpRatio,
  PppoeCustomer,
} from '../types';
import { buildWhatsAppUrl } from '../utils/format';

interface NetworkMapViewProps {
  user: AuthUser;
}

type MapLayerType = 'roadmap' | 'hybrid' | 'satellite';
type SidebarTab = 'nodes' | 'cables';

interface FocusRequest {
  center: google.maps.LatLngLiteral;
  zoom?: number;
  viewport?: google.maps.LatLngBoundsLiteral | google.maps.LatLngBounds | null;
  nonce: number;
}

interface SearchedPlacePreview {
  name: string;
  address: string;
  location: google.maps.LatLngLiteral;
}

interface NodeFormState {
  branchId: string;
  nodeType: NetworkMapNodeType;
  odpLevel: OdpLevel;
  odpRatio: OdpRatio;
  pinInitials: string;
  name: string;
  customerName: string;
  parentNodeId: string;
  latitude: string;
  longitude: string;
  address: string;
  capacity: string;
  notes: string;
}

interface CableFormState {
  branchId: string;
  name: string;
  cableType: NetworkCableType;
  coreSpec: string;
  fromNodeId: string;
  toNodeId: string;
  color: string;
  notes: string;
  path: NetworkCableLatLng[];
}

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';
const DEFAULT_CENTER: google.maps.LatLngLiteral = { lat: -6.9175, lng: 107.6191 };

const NODE_TYPE_LABELS: Record<NetworkMapNodeType, string> = {
  cabang: 'Cabang / Router',
  olt: 'OLT',
  odp: 'ODP',
  pelanggan: 'Pelanggan / ONT',
};

const NODE_TYPE_GLYPHS: Record<NetworkMapNodeType, string> = {
  cabang: 'R',
  olt: 'OLT',
  odp: 'ODP',
  pelanggan: 'P',
};

const ODP_LEVEL_LABELS: Record<'1' | '2' | '3' | '4' | '5', string> = {
  '1': 'Tingkat 1 (Primer)',
  '2': 'Tingkat 2 (Sekunder)',
  '3': 'Tingkat 3 (Tersier)',
  '4': 'Tingkat 4',
  '5': 'Tingkat 5',
};

const ODP_RATIO_OPTIONS: Array<{ value: Exclude<OdpRatio, ''>; label: string }> = [
  { value: '1:2', label: '1:2 (2 Port)' },
  { value: '1:4', label: '1:4 (4 Port)' },
  { value: '1:8', label: '1:8 (8 Port)' },
  { value: '1:16', label: '1:16 (16 Port)' },
];

const ODP_LEVEL_COLORS: Record<
  '1' | '2' | '3' | '4' | '5',
  { background: string; borderColor: string; glyphColor: string; lineColor: string }
> = {
  '1': {
    background: '#d97706',
    borderColor: '#b45309',
    glyphColor: '#ffffff',
    lineColor: '#d97706',
  },
  '2': {
    background: '#0891b2',
    borderColor: '#0e7490',
    glyphColor: '#ffffff',
    lineColor: '#0891b2',
  },
  '3': {
    background: '#9333ea',
    borderColor: '#7e22ce',
    glyphColor: '#ffffff',
    lineColor: '#9333ea',
  },
  '4': {
    background: '#db2777',
    borderColor: '#be185d',
    glyphColor: '#ffffff',
    lineColor: '#db2777',
  },
  '5': {
    background: '#ea580c',
    borderColor: '#c2410c',
    glyphColor: '#ffffff',
    lineColor: '#ea580c',
  },
};

const NODE_TYPE_COLORS: Record<
  NetworkMapNodeType,
  { background: string; borderColor: string; glyphColor: string; lineColor: string }
> = {
  cabang: {
    background: '#2563eb',
    borderColor: '#1d4ed8',
    glyphColor: '#ffffff',
    lineColor: '#2563eb',
  },
  olt: {
    background: '#4f46e5',
    borderColor: '#3730a3',
    glyphColor: '#ffffff',
    lineColor: '#4f46e5',
  },
  odp: ODP_LEVEL_COLORS['1'],
  pelanggan: {
    background: '#0d9488',
    borderColor: '#0f766e',
    glyphColor: '#ffffff',
    lineColor: '#0d9488',
  },
};

const CABLE_TYPE_LABELS: Record<NetworkCableType, string> = {
  backbone: 'Backbone / Feeder',
  distribusi: 'Distribusi',
  dropcore: 'Dropcore Pelanggan',
  utp: 'Kabel LAN / UTP',
};

const CABLE_TYPE_DEFAULT_COLORS: Record<NetworkCableType, string> = {
  backbone: '#7c3aed',
  distribusi: '#d97706',
  dropcore: '#059669',
  utp: '#0891b2',
};

const CABLE_COLOR_SWATCHES = [
  '#7c3aed',
  '#2563eb',
  '#4f46e5',
  '#d97706',
  '#0891b2',
  '#9333ea',
  '#db2777',
  '#ea580c',
  '#059669',
  '#e11d48',
];

function haversineMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * sinDLng * sinDLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function computePathMeters(path: NetworkCableLatLng[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i += 1) {
    total += haversineMeters(
      { latitude: path[i - 1].lat, longitude: path[i - 1].lng },
      { latitude: path[i].lat, longitude: path[i].lng }
    );
  }
  return total;
}

function getCableMidpoint(path: NetworkCableLatLng[]): google.maps.LatLngLiteral | null {
  if (!path || path.length === 0) return null;
  if (path.length === 1) return path[0];
  const midIdx = Math.floor((path.length - 1) / 2);
  const a = path[midIdx];
  const b = path[midIdx + 1] || a;
  return {
    lat: (a.lat + b.lat) / 2,
    lng: (a.lng + b.lng) / 2,
  };
}

function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '-';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

function getPinAppearance(
  node: NetworkMapNode,
  customerStatus: PppoeCustomer | undefined
): { background: string; borderColor: string; glyphColor: string; lineColor: string } {
  if (node.node_type === 'odp') {
    if (node.odp_level && node.odp_level in ODP_LEVEL_COLORS) {
      return ODP_LEVEL_COLORS[node.odp_level as keyof typeof ODP_LEVEL_COLORS];
    }
    return ODP_LEVEL_COLORS['1'];
  }
  if (node.node_type === 'pelanggan' && customerStatus) {
    if (customerStatus.status === 'aktif') {
      return {
        background: '#059669',
        borderColor: '#047857',
        glyphColor: '#ffffff',
        lineColor: '#059669',
      };
    }
    return {
      background: '#e11d48',
      borderColor: '#be123c',
      glyphColor: '#ffffff',
      lineColor: '#e11d48',
    };
  }
  return NODE_TYPE_COLORS[node.node_type] || NODE_TYPE_COLORS.odp;
}

function computeAutoCustomerInitials(name: string, customerName = ''): string {
  const source = (name || customerName || '').trim();
  if (!source) return 'P';

  const parts = source
    .split(/[\s._\-/]+/)
    .map((part) => part.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, ''))
    .filter(Boolean);

  if (parts.length === 0) return 'P';
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function getCustomerInitials(node: NetworkMapNode): string {
  const custom = (node.pin_initials || '').trim().toUpperCase().slice(0, 4);
  if (custom) return custom;
  return computeAutoCustomerInitials(node.name, node.customer_name);
}

function getNodePinGlyph(node: NetworkMapNode): string {
  if (node.node_type === 'odp') {
    return node.odp_ratio || 'ODP';
  }
  if (node.node_type === 'pelanggan') {
    return getCustomerInitials(node);
  }
  return NODE_TYPE_GLYPHS[node.node_type] || '?';
}

function formatNodeTypeDisplay(node: NetworkMapNode): string {
  if (node.node_type !== 'odp') {
    return NODE_TYPE_LABELS[node.node_type] || node.node_type;
  }
  const parts = ['ODP'];
  if (node.odp_level) {
    parts.push(`Tk.${node.odp_level}`);
  }
  if (node.odp_ratio) {
    parts.push(node.odp_ratio);
  }
  return parts.join(' · ');
}

function getEffectiveCableColor(
  cable: NetworkMapCable,
  nodeById: Record<number, NetworkMapNode>,
  customerByKey: Record<string, PppoeCustomer>
): string {
  if (cable.from_node_id && nodeById[cable.from_node_id]) {
    const parentNode = nodeById[cable.from_node_id];
    const parentCustomer = parentNode.customer_name
      ? customerByKey[`${parentNode.branch_id}:${parentNode.customer_name}`]
      : undefined;
    return getPinAppearance(parentNode, parentCustomer).lineColor;
  }
  return cable.color || CABLE_TYPE_DEFAULT_COLORS[cable.cable_type];
}

interface NodeLocationGroup {
  key: string;
  latitude: number;
  longitude: number;
  nodes: NetworkMapNode[];
}

const NODE_TYPE_PRIORITY: Record<NetworkMapNodeType, number> = {
  cabang: 0,
  olt: 1,
  odp: 2,
  pelanggan: 3,
};

function sortNodesInGroup(list: NetworkMapNode[]): NetworkMapNode[] {
  return [...list].sort((a, b) => {
    const pa = NODE_TYPE_PRIORITY[a.node_type] ?? 9;
    const pb = NODE_TYPE_PRIORITY[b.node_type] ?? 9;
    if (pa !== pb) return pa - pb;
    if (a.node_type === 'odp' && b.node_type === 'odp') {
      const la = Number(a.odp_level || '9');
      const lb = Number(b.odp_level || '9');
      if (la !== lb) return la - lb;
    }
    return a.id - b.id;
  });
}

function groupNodesByLocation(
  list: NetworkMapNode[],
  thresholdMeters = 2
): NodeLocationGroup[] {
  const groups: NodeLocationGroup[] = [];
  for (const node of list) {
    let matched: NodeLocationGroup | undefined;
    for (const g of groups) {
      if (
        haversineMeters(
          { latitude: g.latitude, longitude: g.longitude },
          node
        ) <= thresholdMeters
      ) {
        matched = g;
        break;
      }
    }
    if (matched) {
      matched.nodes.push(node);
    } else {
      groups.push({
        key: `loc-${node.id}`,
        latitude: node.latitude,
        longitude: node.longitude,
        nodes: [node],
      });
    }
  }
  for (const g of groups) {
    g.nodes = sortNodesInGroup(g.nodes);
    g.key = g.nodes.map((n) => n.id).join('-');
  }
  return groups;
}

interface OdpPortStats {
  totalPorts: number | null;
  usedPorts: number;
  remainingPorts: number | null;
  overCapacity: boolean;
  connectedNames: string[];
}

function parseOdpTotalPorts(ratio: OdpRatio | string): number | null {
  switch (ratio) {
    case '1:2':
      return 2;
    case '1:4':
      return 4;
    case '1:8':
      return 8;
    case '1:16':
      return 16;
    default:
      return null;
  }
}

function computeOdpPortStatsMap(
  allNodes: NetworkMapNode[],
  allCables: NetworkMapCable[]
): Record<number, OdpPortStats> {
  const nodeMap: Record<number, NetworkMapNode> = {};
  for (const n of allNodes) {
    nodeMap[n.id] = n;
  }

  const usedKeysByOdp: Record<number, Set<string>> = {};
  const namesByOdp: Record<number, string[]> = {};

  function addConnection(odpId: number, uniqueKey: string, label: string) {
    if (!usedKeysByOdp[odpId]) {
      usedKeysByOdp[odpId] = new Set();
      namesByOdp[odpId] = [];
    }
    if (!usedKeysByOdp[odpId].has(uniqueKey)) {
      usedKeysByOdp[odpId].add(uniqueKey);
      if (label) {
        namesByOdp[odpId].push(label);
      }
    }
  }

  for (const child of allNodes) {
    if (!child.parent_node_id) continue;
    const parent = nodeMap[child.parent_node_id];
    if (!parent || parent.node_type !== 'odp') continue;
    addConnection(parent.id, `node:${child.id}`, child.name);
  }

  for (const cable of allCables) {
    if (!cable.from_node_id) continue;
    const fromNode = nodeMap[cable.from_node_id];
    if (!fromNode || fromNode.node_type !== 'odp') continue;
    if (cable.to_node_id && cable.to_node_id !== fromNode.id) {
      const targetNode = nodeMap[cable.to_node_id];
      addConnection(
        fromNode.id,
        `node:${cable.to_node_id}`,
        targetNode?.name || cable.to_node_name || cable.name
      );
    } else if (!cable.to_node_id) {
      addConnection(fromNode.id, `cable:${cable.id}`, cable.name);
    }
  }

  const stats: Record<number, OdpPortStats> = {};
  for (const n of allNodes) {
    if (n.node_type !== 'odp') continue;
    const totalPorts = parseOdpTotalPorts(n.odp_ratio);
    const usedPorts = usedKeysByOdp[n.id]?.size ?? 0;
    const remainingPorts =
      totalPorts !== null ? Math.max(0, totalPorts - usedPorts) : null;
    const overCapacity = totalPorts !== null && usedPorts > totalPorts;
    stats[n.id] = {
      totalPorts,
      usedPorts,
      remainingPorts,
      overCapacity,
      connectedNames: namesByOdp[n.id] || [],
    };
  }
  return stats;
}

function formatNodeSelectOption(
  n: NetworkMapNode,
  odpStatsById: Record<number, OdpPortStats>
): string {
  const parts: string[] = [];
  if (n.node_type === 'odp') {
    if (n.odp_level) parts.push(`Tk.${n.odp_level}`);
    const st = odpStatsById[n.id];
    if (st && st.totalPorts !== null && st.remainingPorts !== null) {
      if (st.overCapacity) {
        parts.push(`Penuh ${st.usedPorts}/${st.totalPorts}`);
      } else if (st.remainingPorts === 0) {
        parts.push(`Penuh 0/${st.totalPorts}`);
      } else {
        parts.push(`Sisa ${st.remainingPorts}/${st.totalPorts} port`);
      }
    } else if (st && st.usedPorts > 0) {
      parts.push(`${st.usedPorts} terpasang`);
    }
  }
  const suffix = parts.length > 0 ? ` (${parts.join(' · ')})` : '';
  return `[${getNodePinGlyph(n)}] ${n.name}${suffix}`;
}

function MapCameraController({
  nodes,
  cables,
  focusRequest,
  fitNonce,
}: {
  nodes: NetworkMapNode[];
  cables: NetworkMapCable[];
  focusRequest: FocusRequest | null;
  fitNonce: number;
}) {
  const map = useMap();
  const hasAutoFittedRef = useRef(false);

  useEffect(() => {
    const hasPoints = nodes.length > 0 || cables.some((c) => c.path.length > 0);
    if (!map || !hasPoints) return;
    if (hasAutoFittedRef.current && fitNonce === 0) return;
    hasAutoFittedRef.current = true;

    const allCoords: google.maps.LatLngLiteral[] = [];
    for (const node of nodes) {
      allCoords.push({ lat: node.latitude, lng: node.longitude });
    }
    for (const cable of cables) {
      for (const pt of cable.path) {
        allCoords.push(pt);
      }
    }

    if (allCoords.length === 1) {
      map.panTo(allCoords[0]);
      map.setZoom(16);
      return;
    }

    const bounds = new google.maps.LatLngBounds();
    for (const pt of allCoords) {
      bounds.extend(pt);
    }
    map.fitBounds(bounds, 64);
  }, [map, nodes, cables, fitNonce]);

  useEffect(() => {
    if (!map || !focusRequest) return;
    if (focusRequest.viewport) {
      map.fitBounds(focusRequest.viewport, 48);
    } else {
      map.panTo(focusRequest.center);
      if (focusRequest.zoom) {
        map.setZoom(focusRequest.zoom);
      }
    }
  }, [map, focusRequest]);

  return null;
}

function TopologyPolylines({
  nodes,
  visibleNodes,
  showLinks,
  customerByKey,
}: {
  nodes: NetworkMapNode[];
  visibleNodes: NetworkMapNode[];
  showLinks: boolean;
  customerByKey: Record<string, PppoeCustomer>;
}) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);

  useEffect(() => {
    for (const line of polylinesRef.current) {
      line.setMap(null);
    }
    polylinesRef.current = [];

    if (!map || !mapsLib || !showLinks) return;

    const nodeById: Record<number, NetworkMapNode> = {};
    for (const n of nodes) {
      nodeById[n.id] = n;
    }

    const created: google.maps.Polyline[] = [];
    for (const node of visibleNodes) {
      if (!node.parent_node_id) continue;
      const parent = nodeById[node.parent_node_id];
      if (!parent) continue;

      const parentCustomer = parent.customer_name
        ? customerByKey[`${parent.branch_id}:${parent.customer_name}`]
        : undefined;
      const parentAppearance = getPinAppearance(parent, parentCustomer);

      const line = new mapsLib.Polyline({
        path: [
          { lat: parent.latitude, lng: parent.longitude },
          { lat: node.latitude, lng: node.longitude },
        ],
        strokeColor: parentAppearance.lineColor,
        strokeOpacity: 0.72,
        strokeWeight: node.node_type === 'pelanggan' ? 1.8 : 2.4,
        geodesic: true,
        clickable: false,
        map,
      });
      created.push(line);
    }

    polylinesRef.current = created;

    return () => {
      for (const line of polylinesRef.current) {
        line.setMap(null);
      }
      polylinesRef.current = [];
    };
  }, [map, mapsLib, nodes, visibleNodes, showLinks, customerByKey]);

  return null;
}

function CablePolylines({
  cables,
  nodeById,
  customerByKey,
  showCables,
  selectedCableId,
  interactive,
  onSelectCable,
  draftPath,
  draftColor,
  drawCableMode,
}: {
  cables: NetworkMapCable[];
  nodeById: Record<number, NetworkMapNode>;
  customerByKey: Record<string, PppoeCustomer>;
  showCables: boolean;
  selectedCableId: number | null;
  interactive: boolean;
  onSelectCable: (cableId: number) => void;
  draftPath: NetworkCableLatLng[];
  draftColor: string;
  drawCableMode: boolean;
}) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const listenersRef = useRef<google.maps.MapsEventListener[]>([]);
  const draftPolylineRef = useRef<google.maps.Polyline | null>(null);

  useEffect(() => {
    for (const l of listenersRef.current) {
      l.remove();
    }
    listenersRef.current = [];
    for (const line of polylinesRef.current) {
      line.setMap(null);
    }
    polylinesRef.current = [];

    if (!map || !mapsLib || !showCables) return;

    const created: google.maps.Polyline[] = [];
    const createdListeners: google.maps.MapsEventListener[] = [];

    for (const cable of cables) {
      if (!cable.path || cable.path.length < 2) continue;
      const isSelected = selectedCableId === cable.id;
      const strokeColor = getEffectiveCableColor(cable, nodeById, customerByKey);
      const line = new mapsLib.Polyline({
        path: cable.path,
        strokeColor,
        strokeOpacity: isSelected ? 1 : 0.88,
        strokeWeight: isSelected ? 6 : 3.5,
        geodesic: true,
        clickable: interactive,
        zIndex: isSelected ? 40 : 20,
        map,
      });

      if (interactive) {
        const listener = line.addListener('click', () => {
          onSelectCable(cable.id);
        });
        createdListeners.push(listener);
      }

      created.push(line);
    }

    polylinesRef.current = created;
    listenersRef.current = createdListeners;

    return () => {
      for (const l of listenersRef.current) {
        l.remove();
      }
      listenersRef.current = [];
      for (const line of polylinesRef.current) {
        line.setMap(null);
      }
      polylinesRef.current = [];
    };
  }, [map, mapsLib, cables, nodeById, customerByKey, showCables, selectedCableId, interactive, onSelectCable]);

  useEffect(() => {
    if (draftPolylineRef.current) {
      draftPolylineRef.current.setMap(null);
      draftPolylineRef.current = null;
    }

    if (!map || !mapsLib || !drawCableMode || draftPath.length < 2) return;

    const preview = new mapsLib.Polyline({
      path: draftPath,
      strokeColor: draftColor || '#7c3aed',
      strokeOpacity: 0.95,
      strokeWeight: 4.5,
      geodesic: true,
      clickable: false,
      zIndex: 60,
      map,
    });

    draftPolylineRef.current = preview;

    return () => {
      if (draftPolylineRef.current) {
        draftPolylineRef.current.setMap(null);
        draftPolylineRef.current = null;
      }
    };
  }, [map, mapsLib, drawCableMode, draftPath, draftColor]);

  return null;
}

function PlaceSearchControl({
  onPlaceChosen,
  compact = false,
}: {
  onPlaceChosen: (preview: SearchedPlacePreview, viewport: google.maps.LatLngBounds | null) => void;
  compact?: boolean;
}) {
  const placesLib = useMapsLibrary('places');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [fetchingDetails, setFetchingDetails] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const autocompleteOptions = useMemo(
    () => ({
      language: 'id',
      region: 'id',
      includedRegionCodes: ['id'],
    }),
    []
  );

  const { suggestions, isLoading, error, retry, resetSession } = useAutocompleteSuggestions(
    query,
    autocompleteOptions
  );

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  async function handleSelectSuggestion(suggestion: google.maps.places.AutocompleteSuggestion) {
    if (!placesLib || !suggestion.placePrediction) return;
    const prediction = suggestion.placePrediction;
    const place = prediction.toPlace();
    setFetchingDetails(true);
    try {
      await place.fetchFields({
        fields: ['displayName', 'formattedAddress', 'location', 'viewport'],
      });
      const loc = place.location;
      if (loc) {
        onPlaceChosen(
          {
            name: place.displayName || prediction.text.text,
            address: place.formattedAddress || prediction.text.text,
            location: { lat: loc.lat(), lng: loc.lng() },
          },
          place.viewport ?? null
        );
      }
      setQuery(place.displayName || prediction.text.text);
      setOpen(false);
      resetSession();
    } catch (err: unknown) {
      if (isGmpQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      console.error('Place detail fetch halted:', err);
    } finally {
      setFetchingDetails(false);
    }
  }

  return (
    <div
      ref={containerRef}
      className={`relative ${compact ? 'flex-1 min-w-[170px] sm:max-w-[260px]' : 'flex-1 min-w-[240px]'}`}
    >
      <div className="relative">
        <Search
          className={`text-slate-400 dark:text-slate-500 absolute top-1/2 -translate-y-1/2 pointer-events-none ${
            compact ? 'w-3.5 h-3.5 left-2.5' : 'w-4 h-4 left-3'
          }`}
        />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder={compact ? 'Cari lokasi / alamat...' : 'Cari alamat, jalan, atau desa di Google Maps...'}
          className={`w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600 ${
            compact ? 'h-8 pl-8 pr-7 text-xs' : 'h-10 pl-9 pr-9 text-sm'
          }`}
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              resetSession();
            }}
            className={`absolute top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer ${
              compact ? 'right-1.5' : 'right-2.5'
            }`}
            aria-label="Hapus pencarian lokasi"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && query.trim().length >= 2 && (isLoading || fetchingDetails || error || suggestions.length > 0) && (
        <div className="absolute left-0 right-0 mt-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg z-30 overflow-hidden max-h-64 overflow-y-auto">
          {(isLoading || fetchingDetails) && (
            <div className="px-3.5 py-2.5 text-xs text-slate-500 dark:text-slate-400">
              {fetchingDetails ? 'Mengambil koordinat lokasi...' : 'Mencari saran lokasi...'}
            </div>
          )}

          {error && (
            <div className="px-3.5 py-2.5 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
              <span>Gagal mencari lokasi.</span>
              <button
                type="button"
                onClick={retry}
                className="font-medium underline hover:no-underline cursor-pointer"
              >
                Coba lagi
              </button>
            </div>
          )}

          {!isLoading &&
            !error &&
            suggestions.map((suggestion) => {
              const pred = suggestion.placePrediction;
              if (!pred) return null;
              return (
                <button
                  key={pred.placeId || pred.text.text}
                  type="button"
                  onClick={() => {
                    void handleSelectSuggestion(suggestion);
                  }}
                  className="w-full text-left px-3.5 py-2.5 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 border-b last:border-b-0 border-slate-100 dark:border-slate-800 flex items-start gap-2.5 cursor-pointer"
                >
                  <MapPin className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
                  <span className="min-w-0 truncate">{pred.text.text}</span>
                </button>
              );
            })}
        </div>
      )}
    </div>
  );
}

function LocationGroupMarker({
  group,
  nodeById,
  customerByKey,
  odpStatsById,
  selectedNodeId,
  drawCableMode,
  onSelectNode,
  onSelectForCable,
  onAddAtSameLocation,
  onEdit,
  onDelete,
}: {
  group: NodeLocationGroup;
  nodeById: Record<number, NetworkMapNode>;
  customerByKey: Record<string, PppoeCustomer>;
  odpStatsById: Record<number, OdpPortStats>;
  selectedNodeId: number | null;
  drawCableMode: boolean;
  onSelectNode: (id: number | null) => void;
  onSelectForCable: (group: NodeLocationGroup) => void;
  onAddAtSameLocation: (node: NetworkMapNode) => void;
  onEdit: (node: NetworkMapNode) => void;
  onDelete: (node: NetworkMapNode) => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const isMulti = group.nodes.length > 1;
  const activeNode =
    group.nodes.find((n) => n.id === selectedNodeId) || group.nodes[0];
  const isSelected =
    !drawCableMode && group.nodes.some((n) => n.id === selectedNodeId);

  const parentNode = activeNode.parent_node_id
    ? nodeById[activeNode.parent_node_id]
    : undefined;
  const customerStatus = activeNode.customer_name
    ? customerByKey[`${activeNode.branch_id}:${activeNode.customer_name}`]
    : undefined;
  const appearance = getPinAppearance(activeNode, customerStatus);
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
  const glyphText = getNodePinGlyph(activeNode);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: group.latitude, lng: group.longitude }}
        onClick={() => {
          if (drawCableMode) {
            onSelectForCable(group);
            return;
          }
          onSelectNode(activeNode.id);
        }}
        title={
          isMulti
            ? `${group.nodes.length} perangkat di titik ini: ${group.nodes
                .map((n) => n.name)
                .join(', ')}`
            : `${formatNodeTypeDisplay(activeNode)} · ${activeNode.name}${
                activeOdpStats && activeOdpStats.totalPorts !== null
                  ? ` (Sisa ${activeOdpStats.remainingPorts}/${activeOdpStats.totalPorts} port)`
                  : ''
              }`
        }
        zIndex={isSelected ? 55 : isMulti ? 30 : undefined}
      >
        {isMulti ? (
          <div
            className={`relative inline-flex items-center justify-center cursor-pointer transition-transform select-none ${
              isSelected ? 'scale-125' : 'hover:scale-105'
            }`}
          >
            {/* Pin bayangan di belakang sebagai penanda titik bertumpuk */}
            <svg
              width="30"
              height="40"
              viewBox="0 0 30 40"
              className="absolute translate-x-1.5 -translate-y-0.5 opacity-80 pointer-events-none"
              aria-hidden="true"
            >
              <path
                d="M15 1C7.268 1 1 7.268 1 15c0 10.5 14 23.5 14 23.5S29 25.5 29 15C29 7.268 22.732 1 15 1z"
                fill="#334155"
                stroke="#ffffff"
                strokeWidth="1.5"
              />
            </svg>

            {/* Pin utama di depan */}
            <svg
              width="32"
              height="42"
              viewBox="0 0 32 42"
              className="relative drop-shadow-md"
              aria-hidden="true"
            >
              <path
                d="M16 1.5C7.992 1.5 1.5 7.992 1.5 16c0 10.9 14.5 24 14.5 24S30.5 26.9 30.5 16C30.5 7.992 24.008 1.5 16 1.5z"
                fill={appearance.background}
                stroke={isSelected ? '#ffffff' : appearance.borderColor}
                strokeWidth={isSelected ? '2.5' : '1.75'}
              />
              <text
                x="16"
                y="18.5"
                textAnchor="middle"
                fill={appearance.glyphColor}
                fontSize={glyphText.length > 3 ? '7.5' : glyphText.length > 2 ? '8.5' : '10.5'}
                fontWeight="700"
                fontFamily="system-ui, sans-serif"
              >
                {glyphText}
              </text>
            </svg>

            <span className="absolute -top-1 -right-2 min-w-[20px] h-5 px-1 rounded-full bg-slate-900 text-white border-2 border-white text-[10px] font-bold font-mono flex items-center justify-center shadow">
              {group.nodes.length}
            </span>
          </div>
        ) : (
          <Pin
            background={appearance.background}
            borderColor={appearance.borderColor}
            glyphColor={appearance.glyphColor}
            scale={isSelected ? 1.25 : 1.0}
            glyph={glyphText}
          />
        )}
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow
          anchor={marker}
          maxWidth={330}
          onCloseClick={() => onSelectNode(null)}
        >
          <div className="text-slate-900 space-y-2.5 py-0.5 min-w-[245px]">
            {isMulti && (
              <div className="space-y-1.5 border-b border-slate-200 pb-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    <Layers className="w-3.5 h-3.5 text-blue-600" />
                    <span>Titik Bersama · {group.nodes.length} Perangkat</span>
                  </span>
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

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {formatNodeTypeDisplay(activeNode)} · {activeNode.branch_name}
              </p>
              <h4 className="text-sm font-bold text-slate-900 mt-0.5">{activeNode.name}</h4>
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
                onClick={() => onEdit(activeNode)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                onClick={() => onDelete(activeNode)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-medium cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Hapus</span>
              </button>
            </div>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

function MapCanvasPanel({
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
}: {
  nodes: NetworkMapNode[];
  filteredNodes: NetworkMapNode[];
  cables: NetworkMapCable[];
  filteredCables: NetworkMapCable[];
  nodeById: Record<number, NetworkMapNode>;
  customerByKey: Record<string, PppoeCustomer>;
  odpStatsById: Record<number, OdpPortStats>;
  selectedNodeId: number | null;
  onSelectNode: (id: number | null) => void;
  selectedCableId: number | null;
  onSelectCable: (id: number | null) => void;
  mapTypeId: MapLayerType;
  showLinks: boolean;
  showCables: boolean;
  pickMode: boolean;
  onMapClickPick: (lat: number, lng: number) => void;
  drawCableMode: boolean;
  draftCablePath: NetworkCableLatLng[];
  draftCableColor: string;
  onAddCableVertex: (lat: number, lng: number, snappedNodeId?: number) => void;
  onRemoveCableVertex: (index: number) => void;
  onUndoCableVertex: () => void;
  onClearCableDraft: () => void;
  onFinishCableDraft: () => void;
  onCancelCableDraft: () => void;
  onEditCableInfo: (cable: NetworkMapCable) => void;
  onEditCableRoute: (cable: NetworkMapCable) => void;
  onDeleteCable: (cable: NetworkMapCable) => void;
  focusRequest: FocusRequest | null;
  fitNonce: number;
  searchedPreview: SearchedPlacePreview | null;
  onClearSearchedPreview: () => void;
  onAddFromSearchedPreview: (preview: SearchedPlacePreview) => void;
  onAddAtSameLocation: (node: NetworkMapNode) => void;
  onEditNode: (node: NetworkMapNode) => void;
  onDeleteNode: (node: NetworkMapNode) => void;
  userRole: string;
  branches: Branch[];
  selectedBranchId: string;
  onChangeBranchId: (branchId: string) => void;
  typeFilter: 'all' | NetworkMapNodeType;
  onChangeTypeFilter: (filter: 'all' | NetworkMapNodeType) => void;
  onChangeMapTypeId: (type: MapLayerType) => void;
  onToggleCables: () => void;
  onToggleLinks: () => void;
  onFitMap: () => void;
  hasDataForFit: boolean;
  onReloadData: () => void;
  loading: boolean;
  onLocateUser: () => void;
  locatingGps: boolean;
  onTogglePickMode: () => void;
  onStartDrawCable: () => void;
  onOpenAddModal: () => void;
  onPlaceChosen: (preview: SearchedPlacePreview, viewport: google.maps.LatLngBounds | null) => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}) {
  const apiStatus = useApiLoadingStatus();
  const [searchMarkerRef, searchMarker] = useAdvancedMarkerRef();
  const [cableSnapGroup, setCableSnapGroup] = useState<NodeLocationGroup | null>(null);
  const [showFiltersPopover, setShowFiltersPopover] = useState(false);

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
    selectedBranchId !== 'all' || typeFilter !== 'all' || !showCables || !showLinks || mapTypeId !== 'roadmap';

  const hasMapError =
    apiStatus === APILoadingStatus.FAILED || apiStatus === APILoadingStatus.AUTH_FAILURE;

  const locationGroups = useMemo(
    () => groupNodesByLocation(filteredNodes, 2),
    [filteredNodes]
  );

  const selectedCable = useMemo(
    () => cables.find((c) => c.id === selectedCableId) || null,
    [cables, selectedCableId]
  );
  const selectedCableMidpoint = useMemo(
    () => (selectedCable ? getCableMidpoint(selectedCable.path) : null),
    [selectedCable]
  );

  const draftLengthMeters = useMemo(
    () => computePathMeters(draftCablePath),
    [draftCablePath]
  );

  if (hasMapError) {
    return (
      <div className="h-[520px] lg:h-[620px] w-full flex flex-col items-center justify-center p-6 text-center bg-slate-50 dark:bg-slate-900/60">
        <MapPin className="w-8 h-8 text-amber-600 dark:text-amber-400 mb-3" />
        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Peta Google Maps tidak dapat dimuat saat ini
        </p>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md">
          Periksa konfigurasi kunci API Google Maps Platform atau kuota proyek Anda. Daftar titik dan jalur kabel tetap tersedia di panel sebelah kanan.
        </p>
      </div>
    );
  }

  return (
    <div className={`relative w-full ${isFullscreen ? 'flex-1 h-full' : 'h-[540px] lg:h-[640px]'}`}>
      {!pickMode && !drawCableMode && (
        <div className="absolute top-3 left-3 right-3 z-20 pointer-events-none flex flex-col gap-2">
          <div className="pointer-events-auto bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200/90 dark:border-slate-700/90 rounded-xl shadow-md px-2.5 py-2 flex flex-wrap items-center gap-1.5">
            <PlaceSearchControl compact onPlaceChosen={onPlaceChosen} />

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
                  <option value="roadmap">Peta Jalan</option>
                  <option value="hybrid">Satelit + Label</option>
                  <option value="satellite">Satelit</option>
                </select>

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

      <GoogleMap
        mapId="DEMO_MAP_ID"
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        defaultCenter={DEFAULT_CENTER}
        defaultZoom={13}
        mapTypeId={mapTypeId}
        gestureHandling="greedy"
        streetViewControl={false}
        mapTypeControl={false}
        fullscreenControl={false}
        clickableIcons={!pickMode && !drawCableMode}
        onClick={(ev) => {
          if (drawCableMode && ev.detail.latLng) {
            setCableSnapGroup(null);
            onAddCableVertex(ev.detail.latLng.lat, ev.detail.latLng.lng);
            return;
          }
          if (pickMode && ev.detail.latLng) {
            onMapClickPick(ev.detail.latLng.lat, ev.detail.latLng.lng);
            return;
          }
          onSelectNode(null);
          onSelectCable(null);
        }}
        className="w-full h-full"
      >
        <MapCameraController
          nodes={filteredNodes}
          cables={filteredCables}
          focusRequest={focusRequest}
          fitNonce={fitNonce}
        />

        <TopologyPolylines
          nodes={nodes}
          visibleNodes={filteredNodes}
          showLinks={showLinks}
          customerByKey={customerByKey}
        />

        <CablePolylines
          cables={filteredCables}
          nodeById={nodeById}
          customerByKey={customerByKey}
          showCables={showCables}
          selectedCableId={selectedCableId}
          interactive={!pickMode && !drawCableMode}
          onSelectCable={(cableId) => {
            onSelectNode(null);
            onSelectCable(cableId);
          }}
          draftPath={draftCablePath}
          draftColor={draftCableColor}
          drawCableMode={drawCableMode}
        />

        {drawCableMode &&
          draftCablePath.map((pt, idx) => (
            <AdvancedMarker
              key={`draft-pt-${idx}-${pt.lat}-${pt.lng}`}
              position={pt}
              title={`Titik belok #${idx + 1} (klik untuk hapus)`}
              onClick={() => onRemoveCableVertex(idx)}
              zIndex={70}
            >
              <div className="w-6 h-6 rounded-full bg-white border-2 border-violet-600 text-violet-700 font-mono text-[11px] font-bold flex items-center justify-center shadow cursor-pointer">
                {idx + 1}
              </div>
            </AdvancedMarker>
          ))}

        {locationGroups.map((group) => (
          <LocationGroupMarker
            key={group.key}
            group={group}
            nodeById={nodeById}
            customerByKey={customerByKey}
            odpStatsById={odpStatsById}
            selectedNodeId={selectedNodeId}
            drawCableMode={drawCableMode}
            onSelectNode={(id) => {
              onSelectCable(null);
              onSelectNode(id);
            }}
            onSelectForCable={(clickedGroup) => {
              if (clickedGroup.nodes.length === 1) {
                const only = clickedGroup.nodes[0];
                onAddCableVertex(only.latitude, only.longitude, only.id);
                return;
              }
              setCableSnapGroup(clickedGroup);
            }}
            onAddAtSameLocation={onAddAtSameLocation}
            onEdit={onEditNode}
            onDelete={onDeleteNode}
          />
        ))}

        {drawCableMode && cableSnapGroup && (
          <InfoWindow
            position={{ lat: cableSnapGroup.latitude, lng: cableSnapGroup.longitude }}
            maxWidth={300}
            onCloseClick={() => setCableSnapGroup(null)}
          >
            <div className="text-slate-900 space-y-2 py-0.5 min-w-[220px]">
              <p className="text-xs font-semibold text-slate-800">
                Pilih Perangkat di Titik Ini ({cableSnapGroup.nodes.length})
              </p>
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
          </InfoWindow>
        )}

        {!drawCableMode && selectedCable && selectedCableMidpoint && (
          <InfoWindow
            position={selectedCableMidpoint}
            maxWidth={320}
            onCloseClick={() => onSelectCable(null)}
          >
            <div className="text-slate-900 space-y-2 py-0.5 min-w-[240px]">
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
          </InfoWindow>
        )}

        {searchedPreview && (
          <>
            <AdvancedMarker
              ref={searchMarkerRef}
              position={searchedPreview.location}
              title={searchedPreview.name}
            >
              <Pin background="#0f172a" borderColor="#ffffff" glyphColor="#ffffff" scale={1.1} />
            </AdvancedMarker>
            {searchMarker && (
              <InfoWindow
                anchor={searchMarker}
                maxWidth={280}
                onCloseClick={onClearSearchedPreview}
              >
                <div className="text-slate-900 space-y-2 py-0.5">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Hasil Pencarian Lokasi
                    </p>
                    <p className="text-sm font-bold text-slate-900 mt-0.5">{searchedPreview.name}</p>
                    <p className="text-xs text-slate-600 mt-0.5">{searchedPreview.address}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAddFromSearchedPreview(searchedPreview)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Simpan sebagai Titik Jaringan</span>
                  </button>
                </div>
              </InfoWindow>
            )}
          </>
        )}
      </GoogleMap>
    </div>
  );
}

function NetworkMapContent({ user }: NetworkMapViewProps) {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    user.role === 'staff' && user.branch_id ? String(user.branch_id) : 'all'
  );
  const [nodes, setNodes] = useState<NetworkMapNode[]>([]);
  const [cables, setCables] = useState<NetworkMapCable[]>([]);
  const [customersByBranch, setCustomersByBranch] = useState<Record<number, PppoeCustomer[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [typeFilter, setTypeFilter] = useState<'all' | NetworkMapNodeType>('all');
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('nodes');
  const [nodeSearch, setNodeSearch] = useState('');
  const [cableSearch, setCableSearch] = useState('');
  const [mapTypeId, setMapTypeId] = useState<MapLayerType>('roadmap');
  const [showLinks, setShowLinks] = useState(true);
  const [showCables, setShowCables] = useState(true);
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);
  const [selectedCableId, setSelectedCableId] = useState<number | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [fitNonce, setFitNonce] = useState(0);
  const [searchedPreview, setSearchedPreview] = useState<SearchedPlacePreview | null>(null);

  const [pickMode, setPickMode] = useState(false);
  const [resumeEditAfterPick, setResumeEditAfterPick] = useState<NetworkMapNode | null>(null);

  // Cable drawing state
  const [drawCableMode, setDrawCableMode] = useState(false);
  const [draftCablePath, setDraftCablePath] = useState<NetworkCableLatLng[]>([]);
  const [draftFromNodeId, setDraftFromNodeId] = useState<string>('');
  const [draftToNodeId, setDraftToNodeId] = useState<string>('');
  const [editingCable, setEditingCable] = useState<NetworkMapCable | null>(null);
  const [showCableModal, setShowCableModal] = useState(false);
  const [cableFormError, setCableFormError] = useState<string | null>(null);
  const [savingCable, setSavingCable] = useState(false);
  const [cableForm, setCableForm] = useState<CableFormState>({
    branchId: '',
    name: '',
    cableType: 'distribusi',
    coreSpec: '',
    fromNodeId: '',
    toNodeId: '',
    color: CABLE_TYPE_DEFAULT_COLORS.distribusi,
    notes: '',
    path: [],
  });
  const [deleteCableTarget, setDeleteCableTarget] = useState<NetworkMapCable | null>(null);
  const [deletingCable, setDeletingCable] = useState(false);

  const [showModal, setShowModal] = useState(false);
  const [editingNode, setEditingNode] = useState<NetworkMapNode | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [locatingGps, setLocatingGps] = useState(false);
  const [form, setForm] = useState<NodeFormState>({
    branchId: '',
    nodeType: 'odp',
    odpLevel: '1',
    odpRatio: '',
    pinInitials: '',
    name: '',
    customerName: '',
    parentNodeId: '',
    latitude: '',
    longitude: '',
    address: '',
    capacity: '',
    notes: '',
  });

  const [deleteTarget, setDeleteTarget] = useState<NetworkMapNode | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const branchQuery = selectedBranchId !== 'all' ? `?branchId=${selectedBranchId}` : '';
      const [branchRes, nodeRes, cableRes] = await Promise.all([
        apiRequest<{ branches: Branch[] }>('/api/branches'),
        apiRequest<{ nodes: NetworkMapNode[] }>(`/api/map-nodes${branchQuery}`),
        apiRequest<{ cables: NetworkMapCable[] }>(`/api/map-cables${branchQuery}`),
      ]);
      setBranches(branchRes.branches);
      setNodes(nodeRes.nodes);
      setCables(cableRes.cables);

      const targetBranches =
        selectedBranchId !== 'all'
          ? branchRes.branches.filter((b) => String(b.id) === selectedBranchId)
          : branchRes.branches;

      const customerResults = await Promise.allSettled(
        targetBranches.map(async (b) => {
          const res = await apiRequest<{ customers: PppoeCustomer[] }>(
            `/api/branches/${b.id}/customers`
          );
          return { branchId: b.id, customers: res.customers };
        })
      );

      const nextCustomersMap: Record<number, PppoeCustomer[]> = {};
      for (const result of customerResults) {
        if (result.status === 'fulfilled') {
          nextCustomersMap[result.value.branchId] = result.value.customers;
        }
      }
      setCustomersByBranch(nextCustomersMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data peta jaringan.');
    } finally {
      setLoading(false);
    }
  }, [selectedBranchId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const customerByKey = useMemo(() => {
    const lookup: Record<string, PppoeCustomer> = {};
    for (const branchIdStr of Object.keys(customersByBranch)) {
      const branchId = Number(branchIdStr);
      const list = customersByBranch[branchId] || [];
      for (const c of list) {
        lookup[`${branchId}:${c.name}`] = c;
      }
    }
    return lookup;
  }, [customersByBranch]);

  const nodeById = useMemo(() => {
    const lookup: Record<number, NetworkMapNode> = {};
    for (const n of nodes) {
      lookup[n.id] = n;
    }
    return lookup;
  }, [nodes]);

  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return nodes.filter((node) => {
      if (typeFilter !== 'all' && node.node_type !== typeFilter) return false;
      if (!q) return true;
      return (
        node.name.toLowerCase().includes(q) ||
        node.branch_name.toLowerCase().includes(q) ||
        node.customer_name.toLowerCase().includes(q) ||
        (node.pin_initials || '').toLowerCase().includes(q) ||
        node.address.toLowerCase().includes(q) ||
        node.odp_ratio.toLowerCase().includes(q) ||
        formatNodeTypeDisplay(node).toLowerCase().includes(q) ||
        (node.parent_node_name || '').toLowerCase().includes(q)
      );
    });
  }, [nodes, typeFilter, nodeSearch]);

  const filteredCables = useMemo(() => {
    const q = cableSearch.trim().toLowerCase();
    if (!q) return cables;
    return cables.filter(
      (cable) =>
        cable.name.toLowerCase().includes(q) ||
        cable.branch_name.toLowerCase().includes(q) ||
        cable.core_spec.toLowerCase().includes(q) ||
        CABLE_TYPE_LABELS[cable.cable_type].toLowerCase().includes(q) ||
        (cable.from_node_name || '').toLowerCase().includes(q) ||
        (cable.to_node_name || '').toLowerCase().includes(q) ||
        cable.notes.toLowerCase().includes(q)
    );
  }, [cables, cableSearch]);

  const odpStatsById = useMemo(
    () => computeOdpPortStatsMap(nodes, cables),
    [nodes, cables]
  );

  const summary = useMemo(() => {
    let coreInfraCount = 0;
    let odpCount = 0;
    let totalOdpPorts = 0;
    let totalOdpUsedPorts = 0;
    let customerNodeCount = 0;
    let activeCustomerNodes = 0;
    let inactiveCustomerNodes = 0;

    for (const n of nodes) {
      if (n.node_type === 'cabang' || n.node_type === 'olt') {
        coreInfraCount += 1;
      } else if (n.node_type === 'odp') {
        odpCount += 1;
        const st = odpStatsById[n.id];
        if (st && st.totalPorts !== null) {
          totalOdpPorts += st.totalPorts;
          totalOdpUsedPorts += st.usedPorts;
        }
      } else if (n.node_type === 'pelanggan') {
        customerNodeCount += 1;
        if (n.customer_name) {
          const c = customerByKey[`${n.branch_id}:${n.customer_name}`];
          if (c?.status === 'aktif') activeCustomerNodes += 1;
          else if (c?.status === 'tidak_aktif') inactiveCustomerNodes += 1;
        }
      }
    }

    let totalCableMeters = 0;
    for (const c of cables) {
      totalCableMeters += Number(c.length_meters) || 0;
    }

    return {
      total: nodes.length,
      coreInfraCount,
      odpCount,
      totalOdpPorts,
      totalOdpRemainingPorts: Math.max(0, totalOdpPorts - totalOdpUsedPorts),
      customerNodeCount,
      activeCustomerNodes,
      inactiveCustomerNodes,
      totalCables: cables.length,
      totalCableMeters,
    };
  }, [nodes, cables, customerByKey, odpStatsById]);

  function getDefaultBranchId(): string {
    if (selectedBranchId !== 'all') return selectedBranchId;
    if (branches[0]) return String(branches[0].id);
    if (user.branch_id) return String(user.branch_id);
    return '';
  }

  const sameSpotCountById = useMemo(() => {
    const groups = groupNodesByLocation(nodes, 2);
    const counts: Record<number, number> = {};
    for (const g of groups) {
      for (const n of g.nodes) {
        counts[n.id] = g.nodes.length;
      }
    }
    return counts;
  }, [nodes]);

  function openAddModal(preset?: {
    lat?: number;
    lng?: number;
    address?: string;
    name?: string;
    branchId?: string;
    parentNodeId?: string;
  }) {
    setEditingNode(null);
    setResumeEditAfterPick(null);
    setFormError(null);
    setForm({
      branchId: preset?.branchId || getDefaultBranchId(),
      nodeType: 'odp',
      odpLevel: '1',
      odpRatio: '',
      pinInitials: '',
      name: preset?.name || '',
      customerName: '',
      parentNodeId: preset?.parentNodeId || '',
      latitude: preset?.lat !== undefined ? preset.lat.toFixed(6) : '',
      longitude: preset?.lng !== undefined ? preset.lng.toFixed(6) : '',
      address: preset?.address || '',
      capacity: '',
      notes: '',
    });
    setShowModal(true);
  }

  function openAddAtSameLocation(node: NetworkMapNode) {
    openAddModal({
      branchId: String(node.branch_id),
      lat: node.latitude,
      lng: node.longitude,
      address: node.address,
      parentNodeId:
        node.node_type !== 'pelanggan'
          ? String(node.id)
          : node.parent_node_id
            ? String(node.parent_node_id)
            : '',
    });
  }

  function openEditModal(node: NetworkMapNode) {
    setEditingNode(node);
    setResumeEditAfterPick(null);
    setFormError(null);
    setForm({
      branchId: String(node.branch_id),
      nodeType: node.node_type,
      odpLevel: node.odp_level || (node.node_type === 'odp' ? '1' : ''),
      odpRatio: node.odp_ratio || '',
      pinInitials: node.pin_initials || '',
      name: node.name,
      customerName: node.customer_name,
      parentNodeId: node.parent_node_id ? String(node.parent_node_id) : '',
      latitude: node.latitude.toFixed(6),
      longitude: node.longitude.toFixed(6),
      address: node.address,
      capacity: node.capacity,
      notes: node.notes,
    });
    setShowModal(true);
  }

  function startDrawNewCable() {
    setPickMode(false);
    setSelectedNodeId(null);
    setSelectedCableId(null);
    setEditingCable(null);
    setDraftCablePath([]);
    setDraftFromNodeId('');
    setDraftToNodeId('');
    setCableForm({
      branchId: getDefaultBranchId(),
      name: '',
      cableType: 'distribusi',
      coreSpec: '',
      fromNodeId: '',
      toNodeId: '',
      color: CABLE_TYPE_DEFAULT_COLORS.distribusi,
      notes: '',
      path: [],
    });
    setDrawCableMode(true);
  }

  function startEditCableRoute(cable: NetworkMapCable) {
    setPickMode(false);
    setSelectedNodeId(null);
    setSelectedCableId(null);
    setShowCableModal(false);
    setEditingCable(cable);
    setDraftCablePath(cable.path || []);
    setDraftFromNodeId(cable.from_node_id ? String(cable.from_node_id) : '');
    setDraftToNodeId(cable.to_node_id ? String(cable.to_node_id) : '');
    setCableForm({
      branchId: String(cable.branch_id),
      name: cable.name,
      cableType: cable.cable_type,
      coreSpec: cable.core_spec,
      fromNodeId: cable.from_node_id ? String(cable.from_node_id) : '',
      toNodeId: cable.to_node_id ? String(cable.to_node_id) : '',
      color: cable.color || CABLE_TYPE_DEFAULT_COLORS[cable.cable_type],
      notes: cable.notes,
      path: cable.path || [],
    });
    setDrawCableMode(true);

    if (cable.path.length > 0) {
      const bounds = new google.maps.LatLngBounds();
      for (const pt of cable.path) {
        bounds.extend(pt);
      }
      setFocusRequest({
        center: cable.path[0],
        viewport: bounds,
        nonce: Date.now(),
      });
    }
  }

  function resolveNodeLineColorById(nodeIdStr: string): string | null {
    if (!nodeIdStr) return null;
    const node = nodeById[Number(nodeIdStr)];
    if (!node) return null;
    const customer = node.customer_name
      ? customerByKey[`${node.branch_id}:${node.customer_name}`]
      : undefined;
    return getPinAppearance(node, customer).lineColor;
  }

  function openEditCableInfo(cable: NetworkMapCable) {
    setEditingCable(cable);
    setCableFormError(null);
    setCableForm({
      branchId: String(cable.branch_id),
      name: cable.name,
      cableType: cable.cable_type,
      coreSpec: cable.core_spec,
      fromNodeId: cable.from_node_id ? String(cable.from_node_id) : '',
      toNodeId: cable.to_node_id ? String(cable.to_node_id) : '',
      color: getEffectiveCableColor(cable, nodeById, customerByKey),
      notes: cable.notes,
      path: cable.path || [],
    });
    setShowCableModal(true);
  }

  function handleAddCableVertex(lat: number, lng: number, snappedNodeId?: number) {
    setDraftCablePath((prev) => {
      const next = [...prev, { lat, lng }];
      if (snappedNodeId) {
        const snappedNode = nodeById[snappedNodeId];
        if (prev.length === 0 && !draftFromNodeId) {
          setDraftFromNodeId(String(snappedNodeId));
          if (snappedNode) {
            const uplinkColor = resolveNodeLineColorById(String(snappedNodeId));
            setCableForm((cf) => ({
              ...cf,
              branchId: !editingCable ? String(snappedNode.branch_id) : cf.branchId,
              color: uplinkColor || cf.color,
            }));
          }
        } else {
          setDraftToNodeId(String(snappedNodeId));
        }
      }
      return next;
    });
  }

  function handleFinishCableDraft() {
    if (draftCablePath.length < 2) return;
    setDrawCableMode(false);
    setCableFormError(null);
    setCableForm((prev) => {
      const nextFromId = prev.fromNodeId || draftFromNodeId;
      const uplinkColor = resolveNodeLineColorById(nextFromId);
      return {
        ...prev,
        branchId: prev.branchId || getDefaultBranchId(),
        fromNodeId: nextFromId,
        toNodeId: draftToNodeId || prev.toNodeId,
        color: uplinkColor || prev.color,
        path: draftCablePath,
      };
    });
    setShowCableModal(true);
  }

  async function handleSaveCable(e: FormEvent) {
    e.preventDefault();
    setCableFormError(null);

    const branchIdNum = Number(cableForm.branchId);
    if (!Number.isFinite(branchIdNum) || branchIdNum <= 0) {
      setCableFormError('Pilih cabang terlebih dahulu.');
      return;
    }

    let resolvedPath = cableForm.path;
    if (resolvedPath.length < 2 && cableForm.fromNodeId && cableForm.toNodeId) {
      const fromNode = nodeById[Number(cableForm.fromNodeId)];
      const toNode = nodeById[Number(cableForm.toNodeId)];
      if (fromNode && toNode && fromNode.id !== toNode.id) {
        resolvedPath = [
          { lat: fromNode.latitude, lng: fromNode.longitude },
          { lat: toNode.latitude, lng: toNode.longitude },
        ];
      }
    }

    if (resolvedPath.length < 2) {
      setCableFormError('Jalur kabel minimal harus memiliki 2 titik koordinat di peta.');
      return;
    }

    setSavingCable(true);
    try {
      const uplinkColor = resolveNodeLineColorById(cableForm.fromNodeId);
      const payload = {
        branch_id: branchIdNum,
        name: cableForm.name.trim(),
        cable_type: cableForm.cableType,
        core_spec: cableForm.coreSpec.trim(),
        from_node_id: cableForm.fromNodeId ? Number(cableForm.fromNodeId) : null,
        to_node_id: cableForm.toNodeId ? Number(cableForm.toNodeId) : null,
        path: resolvedPath,
        color: uplinkColor || cableForm.color,
        notes: cableForm.notes.trim(),
      };

      let savedCable: NetworkMapCable;
      if (editingCable) {
        const res = await apiRequest<{ cable: NetworkMapCable }>(
          `/api/map-cables/${editingCable.id}`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          }
        );
        savedCable = res.cable;
      } else {
        const res = await apiRequest<{ cable: NetworkMapCable }>('/api/map-cables', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        savedCable = res.cable;
      }

      setShowCableModal(false);
      setEditingCable(null);
      setDraftCablePath([]);
      setShowCables(true);
      setSidebarTab('cables');
      await loadData();
      setSelectedNodeId(null);
      setSelectedCableId(savedCable.id);

      const mid = getCableMidpoint(savedCable.path);
      if (mid) {
        const bounds = new google.maps.LatLngBounds();
        for (const pt of savedCable.path) {
          bounds.extend(pt);
        }
        setFocusRequest({
          center: mid,
          viewport: bounds,
          nonce: Date.now(),
        });
      }
    } catch (err) {
      setCableFormError(err instanceof Error ? err.message : 'Gagal menyimpan jalur kabel.');
    } finally {
      setSavingCable(false);
    }
  }

  async function handleConfirmDeleteCable() {
    if (!deleteCableTarget) return;
    setDeletingCable(true);
    try {
      await apiRequest(`/api/map-cables/${deleteCableTarget.id}`, { method: 'DELETE' });
      if (selectedCableId === deleteCableTarget.id) {
        setSelectedCableId(null);
      }
      setDeleteCableTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus jalur kabel.');
      setDeleteCableTarget(null);
    } finally {
      setDeletingCable(false);
    }
  }

  function handleMapClickPick(lat: number, lng: number) {
    setPickMode(false);
    if (resumeEditAfterPick) {
      setEditingNode(resumeEditAfterPick);
      setForm((prev) => ({
        ...prev,
        latitude: lat.toFixed(6),
        longitude: lng.toFixed(6),
      }));
      setResumeEditAfterPick(null);
      setShowModal(true);
      return;
    }

    if (form.name || form.address || form.capacity || form.notes) {
      setForm((prev) => ({
        ...prev,
        latitude: lat.toFixed(6),
        longitude: lng.toFixed(6),
      }));
      setShowModal(true);
      return;
    }

    openAddModal({ lat, lng });
  }

  function handleLocateUser(fillForm: boolean) {
    if (!navigator.geolocation) {
      setError('Peramban tidak mendukung layanan lokasi GPS.');
      return;
    }
    setLocatingGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setLocatingGps(false);
        setFocusRequest({
          center: { lat, lng },
          zoom: 17,
          nonce: Date.now(),
        });
        if (fillForm) {
          setForm((prev) => ({
            ...prev,
            latitude: lat.toFixed(6),
            longitude: lng.toFixed(6),
          }));
        }
      },
      (geoErr) => {
        setLocatingGps(false);
        const msg =
          geoErr.code === geoErr.PERMISSION_DENIED
            ? 'Izin lokasi GPS ditolak oleh peramban.'
            : 'Tidak dapat memperoleh posisi GPS saat ini.';
        if (fillForm) setFormError(msg);
        else setError(msg);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function handleSaveNode(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const branchIdNum = Number(form.branchId);
    if (!Number.isFinite(branchIdNum) || branchIdNum <= 0) {
      setFormError('Pilih cabang terlebih dahulu.');
      return;
    }

    const lat = Number(form.latitude);
    const lng = Number(form.longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      setFormError('Koordinat latitude dan longitude harus berupa angka yang valid.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        branch_id: branchIdNum,
        node_type: form.nodeType,
        odp_level: form.nodeType === 'odp' ? form.odpLevel : '',
        odp_ratio: form.nodeType === 'odp' ? form.odpRatio : '',
        pin_initials:
          form.nodeType === 'pelanggan'
            ? form.pinInitials.trim().toUpperCase().slice(0, 4)
            : '',
        name: form.name.trim(),
        customer_name: form.customerName.trim(),
        parent_node_id: form.parentNodeId ? Number(form.parentNodeId) : null,
        latitude: lat,
        longitude: lng,
        address: form.address.trim(),
        capacity: form.capacity.trim(),
        notes: form.notes.trim(),
      };

      let savedNode: NetworkMapNode;
      if (editingNode) {
        const res = await apiRequest<{ node: NetworkMapNode }>(`/api/map-nodes/${editingNode.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        savedNode = res.node;
      } else {
        const res = await apiRequest<{ node: NetworkMapNode }>('/api/map-nodes', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        savedNode = res.node;
      }

      setShowModal(false);
      setEditingNode(null);
      setSearchedPreview(null);
      setSidebarTab('nodes');
      await loadData();
      setSelectedCableId(null);
      setSelectedNodeId(savedNode.id);
      setFocusRequest({
        center: { lat: savedNode.latitude, lng: savedNode.longitude },
        zoom: 17,
        nonce: Date.now(),
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal menyimpan titik peta.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/map-nodes/${deleteTarget.id}`, { method: 'DELETE' });
      if (selectedNodeId === deleteTarget.id) {
        setSelectedNodeId(null);
      }
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus titik peta.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  const formBranchCustomers = useMemo(() => {
    const id = Number(form.branchId);
    return Number.isFinite(id) ? customersByBranch[id] || [] : [];
  }, [form.branchId, customersByBranch]);

  const formParentCandidates = useMemo(() => {
    const id = Number(form.branchId);
    return nodes.filter(
      (n) => n.branch_id === id && (!editingNode || n.id !== editingNode.id)
    );
  }, [nodes, form.branchId, editingNode]);

  const cableFormBranchNodes = useMemo(() => {
    const id = Number(cableForm.branchId);
    return nodes.filter((n) => n.branch_id === id);
  }, [nodes, cableForm.branchId]);

  const cableFormFromNode = cableForm.fromNodeId
    ? nodeById[Number(cableForm.fromNodeId)]
    : undefined;
  const cableFormUplinkColor = resolveNodeLineColorById(cableForm.fromNodeId);
  const draftCableLineColor =
    resolveNodeLineColorById(draftFromNodeId || cableForm.fromNodeId) || cableForm.color;

  const mapFullscreenRef = useRef<HTMLDivElement | null>(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const isMapFullscreen = nativeFullscreen || pseudoFullscreen;

  useEffect(() => {
    function handleFullscreenChange() {
      setNativeFullscreen(document.fullscreenElement === mapFullscreenRef.current);
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  useEffect(() => {
    if (!pseudoFullscreen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !showModal &&
        !showCableModal &&
        !deleteTarget &&
        !deleteCableTarget
      ) {
        setPseudoFullscreen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [pseudoFullscreen, showModal, showCableModal, deleteTarget, deleteCableTarget]);

  async function toggleMapFullscreen() {
    if (document.fullscreenElement === mapFullscreenRef.current) {
      try {
        await document.exitFullscreen();
      } catch {
        // ignore
      }
      setPseudoFullscreen(false);
      return;
    }

    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }

    const el = mapFullscreenRef.current;
    if (el && typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // Fallback for restricted iframes
      }
    }
    setPseudoFullscreen(true);
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Peta Jaringan &amp; Jalur Kabel
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Pemetaan lokasi cabang, OLT, ODP bertingkat (1:2–1:16), pelanggan PPPoE, serta jalur kabel mengikuti warna uplink induk.
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Ringkasan Statistik */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Titik Terpeta</p>
          <p className="text-2xl font-bold font-display text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
            {summary.total}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {branches.length} cabang terdaftar
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Router &amp; OLT</p>
          <p className="text-2xl font-bold font-display text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
            {summary.coreInfraCount}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Perangkat inti cabang
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">ODP Distribusi</p>
          <p className="text-2xl font-bold font-display text-amber-600 dark:text-amber-400 mt-1 tabular-nums">
            {summary.odpCount}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {summary.totalOdpPorts > 0
              ? `${summary.totalOdpRemainingPorts}/${summary.totalOdpPorts} port tersisa`
              : 'Splitter 1:2, 1:4, 1:8, 1:16'}
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Pelanggan Terpeta</p>
          <p className="text-2xl font-bold font-display text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
            {summary.customerNodeCount}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {summary.activeCustomerNodes} aktif · {summary.inactiveCustomerNodes} nonaktif
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Jalur Kabel</p>
          <p className="text-2xl font-bold font-display text-violet-600 dark:text-violet-400 mt-1 tabular-nums">
            {summary.totalCables}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            Total {formatDistanceMeters(summary.totalCableMeters)}
          </p>
        </div>
      </div>

      {/* Area Utama: Peta & Daftar Titik/Kabel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div
          ref={mapFullscreenRef}
          className={
            pseudoFullscreen
              ? 'fixed inset-0 z-50 w-screen h-screen bg-white dark:bg-slate-950 flex flex-col'
              : nativeFullscreen
                ? 'w-full h-full bg-white dark:bg-slate-950 flex flex-col'
                : 'xl:col-span-8 bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]'
          }
        >
          <MapCanvasPanel
            nodes={nodes}
            filteredNodes={filteredNodes}
            cables={cables}
            filteredCables={filteredCables}
            nodeById={nodeById}
            customerByKey={customerByKey}
            odpStatsById={odpStatsById}
            selectedNodeId={selectedNodeId}
            onSelectNode={setSelectedNodeId}
            selectedCableId={selectedCableId}
            onSelectCable={setSelectedCableId}
            mapTypeId={mapTypeId}
            showLinks={showLinks}
            showCables={showCables}
            pickMode={pickMode}
            onMapClickPick={handleMapClickPick}
            drawCableMode={drawCableMode}
            draftCablePath={draftCablePath}
            draftCableColor={draftCableLineColor}
            onAddCableVertex={handleAddCableVertex}
            onRemoveCableVertex={(index) =>
              setDraftCablePath((prev) => prev.filter((_, i) => i !== index))
            }
            onUndoCableVertex={() => setDraftCablePath((prev) => prev.slice(0, -1))}
            onClearCableDraft={() => {
              setDraftCablePath([]);
              setDraftFromNodeId('');
              setDraftToNodeId('');
            }}
            onFinishCableDraft={handleFinishCableDraft}
            onCancelCableDraft={() => {
              setDrawCableMode(false);
              setDraftCablePath([]);
              setEditingCable(null);
            }}
            onEditCableInfo={openEditCableInfo}
            onEditCableRoute={startEditCableRoute}
            onDeleteCable={setDeleteCableTarget}
            focusRequest={focusRequest}
            fitNonce={fitNonce}
            searchedPreview={searchedPreview}
            onClearSearchedPreview={() => setSearchedPreview(null)}
            onAddFromSearchedPreview={(preview) =>
              openAddModal({
                lat: preview.location.lat,
                lng: preview.location.lng,
                address: preview.address,
                name: preview.name,
              })
            }
            onAddAtSameLocation={openAddAtSameLocation}
            onEditNode={openEditModal}
            onDeleteNode={setDeleteTarget}
            userRole={user.role}
            branches={branches}
            selectedBranchId={selectedBranchId}
            onChangeBranchId={(nextBranchId) => {
              setSelectedBranchId(nextBranchId);
              setSelectedNodeId(null);
              setSelectedCableId(null);
            }}
            typeFilter={typeFilter}
            onChangeTypeFilter={setTypeFilter}
            onChangeMapTypeId={setMapTypeId}
            onToggleCables={() => setShowCables((prev) => !prev)}
            onToggleLinks={() => setShowLinks((prev) => !prev)}
            onFitMap={() => setFitNonce((n) => n + 1)}
            hasDataForFit={filteredNodes.length > 0 || filteredCables.length > 0}
            onReloadData={() => {
              void loadData();
            }}
            loading={loading}
            onLocateUser={() => handleLocateUser(false)}
            locatingGps={locatingGps}
            onTogglePickMode={() => {
              setDrawCableMode(false);
              setResumeEditAfterPick(null);
              setPickMode((prev) => !prev);
            }}
            onStartDrawCable={startDrawNewCable}
            onOpenAddModal={() => openAddModal()}
            onPlaceChosen={(preview, viewport) => {
              setSearchedPreview(preview);
              setSelectedNodeId(null);
              setSelectedCableId(null);
              setFocusRequest({
                center: preview.location,
                zoom: 17,
                viewport,
                nonce: Date.now(),
              });
            }}
            isFullscreen={isMapFullscreen}
            onToggleFullscreen={() => {
              void toggleMapFullscreen();
            }}
          />

          {/* Modal ditempatkan di dalam container fullscreen agar tetap tampil saat mode full screen */}
          {showModal && (
            <div className="fixed inset-0 z-[60] bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-lg max-h-[92vh] overflow-y-auto">
                <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {editingNode ? `Edit Titik · ${editingNode.name}` : 'Tambah Titik Peta Jaringan'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg cursor-pointer"
                    aria-label="Tutup modal"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <form onSubmit={handleSaveNode} className="p-6 space-y-4">
                  {formError && (
                    <div className="rounded-lg border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                      {formError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Cabang
                      </label>
                      <select
                        value={form.branchId}
                        disabled={user.role === 'staff'}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            branchId: e.target.value,
                            parentNodeId: '',
                            customerName: '',
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-70"
                      >
                        {branches.map((b) => (
                          <option key={b.id} value={String(b.id)}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Tipe Titik
                      </label>
                      <select
                        value={form.nodeType}
                        onChange={(e) => {
                          const nextType = e.target.value as NetworkMapNodeType;
                          setForm((prev) => ({
                            ...prev,
                            nodeType: nextType,
                            odpLevel: nextType === 'odp' ? prev.odpLevel || '1' : '',
                            odpRatio: nextType === 'odp' ? prev.odpRatio : '',
                            pinInitials: nextType === 'pelanggan' ? prev.pinInitials : '',
                          }));
                        }}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="cabang">Cabang / Router</option>
                        <option value="olt">OLT</option>
                        <option value="odp">ODP</option>
                        <option value="pelanggan">Pelanggan / ONT</option>
                      </select>
                    </div>
                  </div>

                  {form.nodeType === 'odp' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Tingkat ODP
                        </label>
                        <select
                          value={form.odpLevel}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, odpLevel: e.target.value as OdpLevel }))
                          }
                          className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                        >
                          <option value="">-- Pilih Tingkat ODP --</option>
                          <option value="1">{ODP_LEVEL_LABELS['1']}</option>
                          <option value="2">{ODP_LEVEL_LABELS['2']}</option>
                          <option value="3">{ODP_LEVEL_LABELS['3']}</option>
                          <option value="4">{ODP_LEVEL_LABELS['4']}</option>
                          <option value="5">{ODP_LEVEL_LABELS['5']}</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Jenis Splitter ODP
                        </label>
                        <select
                          value={form.odpRatio}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, odpRatio: e.target.value as OdpRatio }))
                          }
                          className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                        >
                          <option value="">-- Pilih Splitter --</option>
                          {ODP_RATIO_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {(() => {
                        const modalTotalPorts = parseOdpTotalPorts(form.odpRatio);
                        const modalUsedPorts = editingNode
                          ? odpStatsById[editingNode.id]?.usedPorts || 0
                          : 0;
                        const modalRemaining =
                          modalTotalPorts !== null
                            ? Math.max(0, modalTotalPorts - modalUsedPorts)
                            : null;
                        if (modalTotalPorts === null && modalUsedPorts === 0) return null;
                        return (
                          <div className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3.5 py-2 text-xs text-slate-700 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
                            <span>
                              Status Port Otomatis:{' '}
                              <strong className="font-semibold text-slate-900 dark:text-slate-100">
                                {modalUsedPorts} terpasang
                              </strong>
                            </span>
                            {modalTotalPorts !== null && modalRemaining !== null && (
                              <span
                                className={`font-semibold tabular-nums ${
                                  modalRemaining === 0 || modalUsedPorts > modalTotalPorts
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-emerald-600 dark:text-emerald-400'
                                }`}
                              >
                                {modalUsedPorts > modalTotalPorts
                                  ? `Melebihi kapasitas (${modalUsedPorts}/${modalTotalPorts})`
                                  : `Tersisa ${modalRemaining} / ${modalTotalPorts} port`}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {form.nodeType === 'pelanggan' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="sm:col-span-2">
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Tautkan Pelanggan PPPoE (Opsional)
                        </label>
                        <select
                          value={form.customerName}
                          onChange={(e) => {
                            const nextCust = e.target.value;
                            setForm((prev) => ({
                              ...prev,
                              customerName: nextCust,
                              name: !prev.name.trim() && nextCust ? nextCust : prev.name,
                            }));
                          }}
                          className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                        >
                          <option value="">-- Tidak ditautkan ke secret PPPoE --</option>
                          {formBranchCustomers.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name} ({c.profile} · {c.status === 'aktif' ? 'Aktif' : 'Nonaktif'})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                          Inisial Pin (Opsional)
                        </label>
                        <input
                          type="text"
                          maxLength={4}
                          value={form.pinInitials}
                          onChange={(e) =>
                            setForm((prev) => ({
                              ...prev,
                              pinInitials: e.target.value.toUpperCase().slice(0, 4),
                            }))
                          }
                          placeholder={`Otomatis: ${computeAutoCustomerInitials(
                            form.name,
                            form.customerName
                          )}`}
                          className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 font-mono font-semibold uppercase text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                          Kosongkan untuk otomatis (maks. 4 karakter).
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Nama Titik Infrastruktur
                      </label>
                      <input
                        type="text"
                        required
                        value={form.name}
                        onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                        placeholder="Contoh: ODP-BlokA-01"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Uplink Induk (Opsional)
                      </label>
                      <select
                        value={form.parentNodeId}
                        onChange={(e) => setForm((prev) => ({ ...prev, parentNodeId: e.target.value }))}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="">-- Tanpa uplink induk --</option>
                        {formParentCandidates.map((n) => (
                          <option key={n.id} value={String(n.id)}>
                            {formatNodeSelectOption(n, odpStatsById)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                        Koordinat Lokasi (Lat / Lng)
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleLocateUser(true)}
                          disabled={locatingGps}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <LocateFixed className="w-3.5 h-3.5" />
                          <span>{locatingGps ? 'Mencari...' : 'Gunakan GPS'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResumeEditAfterPick(editingNode);
                            setShowModal(false);
                            setPickMode(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-blue-200 dark:border-blue-800/60 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-xs font-medium text-blue-700 dark:text-blue-300 cursor-pointer"
                        >
                          <Crosshair className="w-3.5 h-3.5" />
                          <span>Klik di Peta</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <input
                        type="number"
                        step="any"
                        required
                        value={form.latitude}
                        onChange={(e) => setForm((prev) => ({ ...prev, latitude: e.target.value }))}
                        placeholder="-6.917500"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                      <input
                        type="number"
                        step="any"
                        required
                        value={form.longitude}
                        onChange={(e) => setForm((prev) => ({ ...prev, longitude: e.target.value }))}
                        placeholder="107.619100"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Alamat / Patokan
                      </label>
                      <input
                        type="text"
                        value={form.address}
                        onChange={(e) => setForm((prev) => ({ ...prev, address: e.target.value }))}
                        placeholder="Contoh: Jl. Melati No. 12"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Kapasitas / Port (Opsional)
                      </label>
                      <input
                        type="text"
                        value={form.capacity}
                        onChange={(e) => setForm((prev) => ({ ...prev, capacity: e.target.value }))}
                        placeholder="Contoh: 5/8 port terpakai"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Catatan Teknis (Opsional)
                    </label>
                    <textarea
                      rows={2}
                      value={form.notes}
                      onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                      placeholder="Contoh: Redaman -18 dBm, port 1-4 aktif"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <div className="pt-2 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setShowModal(false)}
                      className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium cursor-pointer disabled:opacity-60"
                    >
                      {saving ? 'Menyimpan...' : editingNode ? 'Simpan Perubahan' : 'Simpan Titik'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {showCableModal && (
            <div className="fixed inset-0 z-[60] bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-lg max-h-[92vh] overflow-y-auto">
                <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {editingCable ? `Edit Kabel · ${editingCable.name}` : 'Simpan Jalur Kabel Jaringan'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowCableModal(false)}
                    className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg cursor-pointer"
                    aria-label="Tutup modal kabel"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <form onSubmit={handleSaveCable} className="p-6 space-y-4">
                  {cableFormError && (
                    <div className="rounded-lg border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                      {cableFormError}
                    </div>
                  )}

                  <div className="rounded-lg border border-violet-200 dark:border-violet-800/60 bg-violet-50/70 dark:bg-violet-950/35 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium text-violet-900 dark:text-violet-200">
                        Jalur Peta: {cableForm.path.length} titik belok ·{' '}
                        <span className="font-mono font-bold">
                          {formatDistanceMeters(computePathMeters(cableForm.path))}
                        </span>
                      </p>
                      <p className="text-[11px] text-violet-700 dark:text-violet-300 mt-0.5">
                        Estimasi kebutuhan +10% slack: {formatDistanceMeters(computePathMeters(cableForm.path) * 1.1)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowCableModal(false);
                        setDraftCablePath(cableForm.path);
                        setDraftFromNodeId(cableForm.fromNodeId);
                        setDraftToNodeId(cableForm.toNodeId);
                        setDrawCableMode(true);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-white dark:bg-slate-800 border border-violet-300 dark:border-violet-700 text-xs font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-50 cursor-pointer"
                    >
                      <Route className="w-3.5 h-3.5" />
                      <span>Ubah Jalur</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Cabang
                      </label>
                      <select
                        value={cableForm.branchId}
                        disabled={user.role === 'staff'}
                        onChange={(e) =>
                          setCableForm((prev) => ({
                            ...prev,
                            branchId: e.target.value,
                            fromNodeId: '',
                            toNodeId: '',
                          }))
                        }
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-70"
                      >
                        {branches.map((b) => (
                          <option key={b.id} value={String(b.id)}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Tipe Kabel
                      </label>
                      <select
                        value={cableForm.cableType}
                        onChange={(e) => {
                          const nextType = e.target.value as NetworkCableType;
                          setCableForm((prev) => ({
                            ...prev,
                            cableType: nextType,
                            color: prev.fromNodeId
                              ? prev.color
                              : CABLE_TYPE_DEFAULT_COLORS[nextType],
                          }));
                        }}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="backbone">Backbone / Feeder</option>
                        <option value="distribusi">Distribusi</option>
                        <option value="dropcore">Dropcore Pelanggan</option>
                        <option value="utp">Kabel LAN / UTP</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Nama Jalur Kabel
                      </label>
                      <input
                        type="text"
                        required
                        value={cableForm.name}
                        onChange={(e) => setCableForm((prev) => ({ ...prev, name: e.target.value }))}
                        placeholder="Contoh: Feeder OLT ke ODP Blok A"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Kapasitas / Spesifikasi Core
                      </label>
                      <input
                        type="text"
                        value={cableForm.coreSpec}
                        onChange={(e) => setCableForm((prev) => ({ ...prev, coreSpec: e.target.value }))}
                        placeholder="Contoh: 12 Core ADSS / 1 Core"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Titik Awal / Uplink Induk (Opsional)
                      </label>
                      <select
                        value={cableForm.fromNodeId}
                        onChange={(e) => {
                          const nextFromId = e.target.value;
                          const nextColor = resolveNodeLineColorById(nextFromId);
                          setCableForm((prev) => ({
                            ...prev,
                            fromNodeId: nextFromId,
                            color: nextColor || CABLE_TYPE_DEFAULT_COLORS[prev.cableType],
                          }));
                        }}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="">-- Titik Bebas --</option>
                        {cableFormBranchNodes.map((n) => (
                          <option key={n.id} value={String(n.id)}>
                            {formatNodeSelectOption(n, odpStatsById)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Titik Akhir (Opsional)
                      </label>
                      <select
                        value={cableForm.toNodeId}
                        onChange={(e) => setCableForm((prev) => ({ ...prev, toNodeId: e.target.value }))}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="">-- Titik Bebas --</option>
                        {cableFormBranchNodes.map((n) => (
                          <option key={n.id} value={String(n.id)}>
                            {formatNodeSelectOption(n, odpStatsById)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Warna Garis Kabel
                    </label>
                    {cableFormUplinkColor && cableFormFromNode ? (
                      <div className="flex items-center gap-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3 py-2 text-xs text-slate-700 dark:text-slate-300">
                        <span
                          className="w-5 h-5 rounded-full shrink-0 border border-white dark:border-slate-900 shadow-xs"
                          style={{ backgroundColor: cableFormUplinkColor }}
                        />
                        <span>
                          Mengikuti warna uplink induk (
                          <strong className="font-semibold text-slate-900 dark:text-slate-100">
                            {cableFormFromNode.name}
                          </strong>
                          )
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {CABLE_COLOR_SWATCHES.map((swatch) => (
                          <button
                            key={swatch}
                            type="button"
                            onClick={() => setCableForm((prev) => ({ ...prev, color: swatch }))}
                            className={`w-7 h-7 rounded-full border-2 transition-transform cursor-pointer ${
                              cableForm.color === swatch
                                ? 'border-slate-900 dark:border-white scale-110'
                                : 'border-transparent opacity-80 hover:opacity-100'
                            }`}
                            style={{ backgroundColor: swatch }}
                            aria-label={`Pilih warna ${swatch}`}
                          />
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Catatan Jalur (Opsional)
                    </label>
                    <textarea
                      rows={2}
                      value={cableForm.notes}
                      onChange={(e) => setCableForm((prev) => ({ ...prev, notes: e.target.value }))}
                      placeholder="Contoh: Tarikan udara Jl. Anggrek, core 1-4 aktif"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <div className="pt-2 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setShowCableModal(false)}
                      className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={savingCable}
                      className="h-10 px-4 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium cursor-pointer disabled:opacity-60"
                    >
                      {savingCable ? 'Menyimpan...' : editingCable ? 'Simpan Perubahan' : 'Simpan Kabel'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {deleteTarget && (
            <div className="fixed inset-0 z-[60] bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md p-6 space-y-4">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Hapus Titik Peta
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  Apakah Anda yakin ingin menghapus titik{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {deleteTarget.name}
                  </span>
                  ? Titik hilir yang terhubung dengannya akan tetap tersimpan tanpa jalur uplink.
                </p>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(null)}
                    className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmDelete}
                    disabled={deleting}
                    className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium cursor-pointer disabled:opacity-60"
                  >
                    {deleting ? 'Menghapus...' : 'Ya, Hapus Titik'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {deleteCableTarget && (
            <div className="fixed inset-0 z-[60] bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md p-6 space-y-4">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Hapus Jalur Kabel
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  Apakah Anda yakin ingin menghapus jalur kabel{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {deleteCableTarget.name}
                  </span>
                  ? Data rute sepanjang {formatDistanceMeters(deleteCableTarget.length_meters)} ini akan dihapus permanen.
                </p>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setDeleteCableTarget(null)}
                    className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmDeleteCable}
                    disabled={deletingCable}
                    className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium cursor-pointer disabled:opacity-60"
                  >
                    {deletingCable ? 'Menghapus...' : 'Ya, Hapus Kabel'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Panel Daftar Titik & Kabel */}
        <div className="xl:col-span-4 bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col h-[520px] lg:h-[620px] overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
              <button
                type="button"
                onClick={() => setSidebarTab('nodes')}
                className={`h-8 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  sidebarTab === 'nodes'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Titik ({filteredNodes.length})
              </button>
              <button
                type="button"
                onClick={() => setSidebarTab('cables')}
                className={`h-8 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  sidebarTab === 'cables'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Jalur Kabel ({filteredCables.length})
              </button>
            </div>

            {sidebarTab === 'nodes' ? (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={nodeSearch}
                  onChange={(e) => setNodeSearch(e.target.value)}
                  placeholder="Filter nama titik, pelanggan, alamat..."
                  className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={cableSearch}
                    onChange={(e) => setCableSearch(e.target.value)}
                    placeholder="Filter nama kabel, core, rute..."
                    className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <button
                  type="button"
                  onClick={startDrawNewCable}
                  disabled={branches.length === 0}
                  className="inline-flex items-center gap-1 h-9 px-2.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Kabel</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {loading ? (
              <div className="p-4 space-y-2.5">
                <div className="h-14 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
                <div className="h-14 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
                <div className="h-14 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
              </div>
            ) : sidebarTab === 'nodes' ? (
              filteredNodes.length === 0 ? (
                <div className="p-8 text-center">
                  <MapPin className="w-7 h-7 text-slate-400 dark:text-slate-500 mx-auto mb-2" />
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Belum ada titik pada peta
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Klik &ldquo;Pilih Titik di Peta&rdquo; atau &ldquo;Tambah Titik&rdquo; untuk mulai memetakan router, OLT, ODP, dan pelanggan.
                  </p>
                </div>
              ) : (
                filteredNodes.map((node) => {
                  const isSelected = selectedNodeId === node.id;
                  const parentNode = node.parent_node_id ? nodeById[node.parent_node_id] : undefined;
                  const customerStatus = node.customer_name
                    ? customerByKey[`${node.branch_id}:${node.customer_name}`]
                    : undefined;
                  const appearance = getPinAppearance(node, customerStatus);
                  const distance = parentNode ? haversineMeters(node, parentNode) : null;
                  const sameSpotCount = sameSpotCountById[node.id] || 1;
                  const odpStats =
                    node.node_type === 'odp' ? odpStatsById[node.id] : undefined;

                  return (
                    <div
                      key={node.id}
                      onClick={() => {
                        setSelectedCableId(null);
                        setSelectedNodeId(node.id);
                        setFocusRequest({
                          center: { lat: node.latitude, lng: node.longitude },
                          zoom: 17,
                          nonce: Date.now(),
                        });
                      }}
                      className={`p-3.5 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50/80 dark:bg-blue-950/35'
                          : 'hover:bg-slate-50/90 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full mt-1.5 shrink-0"
                            style={{ backgroundColor: appearance.background }}
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {node.name}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                              {formatNodeTypeDisplay(node)} · {node.branch_name}
                            </p>
                            {odpStats && (
                              <p
                                className={`text-[11px] font-medium mt-0.5 truncate tabular-nums ${
                                  odpStats.totalPorts === null
                                    ? 'text-slate-500 dark:text-slate-400'
                                    : odpStats.remainingPorts === 0 || odpStats.overCapacity
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : odpStats.remainingPorts === 1
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-emerald-600 dark:text-emerald-400'
                                }`}
                              >
                                {odpStats.totalPorts !== null
                                  ? odpStats.overCapacity
                                    ? `Port penuh (${odpStats.usedPorts}/${odpStats.totalPorts} terpasang)`
                                    : odpStats.remainingPorts === 0
                                      ? `Port penuh (0/${odpStats.totalPorts} tersisa)`
                                      : `Sisa ${odpStats.remainingPorts}/${odpStats.totalPorts} port · ${odpStats.usedPorts} terpasang`
                                  : `${odpStats.usedPorts} terpasang`}
                              </p>
                            )}
                            {sameSpotCount > 1 && (
                              <p className="text-[11px] font-medium text-blue-600 dark:text-blue-400 mt-0.5 truncate">
                                Titik bersama · {sameSpotCount} perangkat
                              </p>
                            )}
                            {node.customer_name && (
                              <p className="text-xs font-mono mt-0.5 truncate">
                                <span className="text-slate-600 dark:text-slate-300">{node.customer_name}</span>
                                {customerStatus && (
                                  <span
                                    className={
                                      customerStatus.status === 'aktif'
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }
                                  >
                                    {' · '}
                                    {customerStatus.status === 'aktif' ? 'Aktif' : 'Nonaktif'}
                                  </span>
                                )}
                              </p>
                            )}
                            {parentNode && (
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                                Uplink: {parentNode.name}
                                {distance !== null && (
                                  <span className="font-mono"> · ±{formatDistanceMeters(distance)}</span>
                                )}
                              </p>
                            )}
                          </div>
                        </div>

                        <div
                          className="flex items-center gap-1 shrink-0"
                          onClick={(ev) => ev.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => openAddAtSameLocation(node)}
                            className="p-1.5 rounded-lg text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-950/50 cursor-pointer"
                            title="Tambah perangkat lain di titik ini"
                            aria-label={`Tambah perangkat di titik ${node.name}`}
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(node)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Edit titik"
                            aria-label={`Edit ${node.name}`}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(node)}
                            className="p-1.5 rounded-lg text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                            title="Hapus titik"
                            aria-label={`Hapus ${node.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )
            ) : filteredCables.length === 0 ? (
              <div className="p-8 text-center">
                <Route className="w-7 h-7 text-slate-400 dark:text-slate-500 mx-auto mb-2" />
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Belum ada jalur kabel
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Klik &ldquo;Gambar Kabel&rdquo; lalu klik titik-titik jalur di peta untuk mengukur dan menyimpan rute kabel fiber atau UTP.
                </p>
                <button
                  type="button"
                  onClick={startDrawNewCable}
                  disabled={branches.length === 0}
                  className="mt-4 inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <Route className="w-3.5 h-3.5" />
                  <span>Mulai Gambar Kabel</span>
                </button>
              </div>
            ) : (
              filteredCables.map((cable) => {
                const isSelected = selectedCableId === cable.id;
                return (
                  <div
                    key={cable.id}
                    onClick={() => {
                      setShowCables(true);
                      setSelectedNodeId(null);
                      setSelectedCableId(cable.id);
                      const mid = getCableMidpoint(cable.path);
                      if (mid) {
                        const bounds = new google.maps.LatLngBounds();
                        for (const pt of cable.path) {
                          bounds.extend(pt);
                        }
                        setFocusRequest({
                          center: mid,
                          viewport: bounds,
                          nonce: Date.now(),
                        });
                      }
                    }}
                    className={`p-3.5 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-violet-50/80 dark:bg-violet-950/35'
                        : 'hover:bg-slate-50/90 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span
                          className="w-3.5 h-1.5 rounded-full mt-2 shrink-0"
                          style={{
                            backgroundColor: getEffectiveCableColor(
                              cable,
                              nodeById,
                              customerByKey
                            ),
                          }}
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {cable.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            {CABLE_TYPE_LABELS[cable.cable_type]} · {cable.branch_name}
                          </p>
                          <p className="text-xs font-mono text-slate-700 dark:text-slate-300 mt-0.5 tabular-nums truncate">
                            {formatDistanceMeters(cable.length_meters)} · {cable.path.length} titik
                            {cable.core_spec ? ` · ${cable.core_spec}` : ''}
                          </p>
                          {(cable.from_node_name || cable.to_node_name) && (
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                              {cable.from_node_name || 'Bebas'} &rarr; {cable.to_node_name || 'Bebas'}
                            </p>
                          )}
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-1 shrink-0"
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => startEditCableRoute(cable)}
                          className="p-1.5 rounded-lg text-violet-600 hover:text-violet-800 dark:text-violet-400 dark:hover:text-violet-200 hover:bg-violet-50 dark:hover:bg-violet-950/50 cursor-pointer"
                          title="Ubah jalur di peta"
                          aria-label={`Ubah jalur ${cable.name}`}
                        >
                          <Route className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditCableInfo(cable)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          title="Edit info kabel"
                          aria-label={`Edit ${cable.name}`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteCableTarget(cable)}
                          className="p-1.5 rounded-lg text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                          title="Hapus kabel"
                          aria-label={`Hapus ${cable.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function NetworkMapView({ user }: NetworkMapViewProps) {
  if (!MAPS_API_KEY) {
    return (
      <div className="space-y-6">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Peta Jaringan &amp; Topologi
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Pemetaan lokasi cabang, OLT, ODP bertingkat (1:2–1:16), dan pelanggan PPPoE.
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl p-8 text-center max-w-xl">
          <MapPin className="w-8 h-8 text-amber-600 dark:text-amber-400 mx-auto mb-3" />
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Kunci API Google Maps belum tersedia
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1.5">
            Atur environment variable <span className="font-mono">VITE_GOOGLE_MAPS_API_KEY</span> pada pengaturan aplikasi agar peta interaktif dapat ditampilkan.
          </p>
        </div>
      </div>
    );
  }

  return (
    <APIProvider
      apiKey={MAPS_API_KEY}
      libraries={['marker', 'places']}
      language="id"
      region="ID"
    >
      <NetworkMapContent user={user} />
    </APIProvider>
  );
}
