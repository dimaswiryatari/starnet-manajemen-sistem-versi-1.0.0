import type {
  Branch,
  NetworkCableLatLng,
  NetworkCableType,
  NetworkMapCable,
  NetworkMapNode,
  NetworkMapNodeType,
  OdpRatio,
  PppoeCustomer,
} from '../types';

export type MapLayerType = 'roadmap' | 'hybrid' | 'satellite';
export type MapProviderType = 'google' | 'osm' | 'esri' | 'maptiler';
export type FreeSatelliteSource = 'esri' | 'maptiler';
export type SidebarTab = 'nodes' | 'cables';

export interface MapViewPreset {
  id: string;
  provider: MapProviderType;
  layer: MapLayerType;
  label: string;
  groupLabel: string;
}

export function getAvailableMapPresets(options: {
  hasGoogleMapsKey: boolean;
  hasMapTilerKey: boolean;
}): MapViewPreset[] {
  const presets: MapViewPreset[] = [];

  if (options.hasGoogleMapsKey) {
    presets.push(
      {
        id: 'google:roadmap',
        provider: 'google',
        layer: 'roadmap',
        label: 'Google: Peta Jalan',
        groupLabel: 'Google Maps',
      },
      {
        id: 'google:hybrid',
        provider: 'google',
        layer: 'hybrid',
        label: 'Google: Satelit + Label',
        groupLabel: 'Google Maps',
      },
      {
        id: 'google:satellite',
        provider: 'google',
        layer: 'satellite',
        label: 'Google: Satelit',
        groupLabel: 'Google Maps',
      }
    );
  }

  presets.push({
    id: 'osm:roadmap',
    provider: 'osm',
    layer: 'roadmap',
    label: 'OSM: Peta Jalan',
    groupLabel: 'Gratis (OSM & Esri)',
  });

  if (options.hasMapTilerKey) {
    presets.push(
      {
        id: 'maptiler:hybrid',
        provider: 'maptiler',
        layer: 'hybrid',
        label: 'MapTiler: Satelit + Label',
        groupLabel: 'MapTiler',
      },
      {
        id: 'maptiler:satellite',
        provider: 'maptiler',
        layer: 'satellite',
        label: 'MapTiler: Satelit',
        groupLabel: 'MapTiler',
      }
    );
  }

  presets.push(
    {
      id: 'esri:hybrid',
      provider: 'esri',
      layer: 'hybrid',
      label: 'Esri: Satelit + Label',
      groupLabel: 'Gratis (OSM & Esri)',
    },
    {
      id: 'esri:satellite',
      provider: 'esri',
      layer: 'satellite',
      label: 'Esri: Satelit',
      groupLabel: 'Gratis (OSM & Esri)',
    }
  );

  return presets;
}

export function groupMapPresets(
  presets: MapViewPreset[]
): Array<{ groupLabel: string; items: MapViewPreset[] }> {
  const order: string[] = [];
  const map: Record<string, MapViewPreset[]> = {};
  for (const preset of presets) {
    if (!map[preset.groupLabel]) {
      map[preset.groupLabel] = [];
      order.push(preset.groupLabel);
    }
    map[preset.groupLabel].push(preset);
  }
  return order.map((groupLabel) => ({ groupLabel, items: map[groupLabel] }));
}

export function getDefaultMapPresetId(options: { hasGoogleMapsKey: boolean }): string {
  return options.hasGoogleMapsKey ? 'google:roadmap' : 'osm:roadmap';
}

export interface LatLngLiteral {
  lat: number;
  lng: number;
}

export interface MapBoundsLiteral {
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface FocusRequest {
  center: LatLngLiteral;
  zoom?: number;
  viewport?: MapBoundsLiteral | null;
  nonce: number;
}

export interface SearchedPlacePreview {
  name: string;
  address: string;
  location: LatLngLiteral;
}

export interface NodeLocationGroup {
  key: string;
  latitude: number;
  longitude: number;
  nodes: NetworkMapNode[];
}

export interface OdpPortStats {
  totalPorts: number | null;
  usedPorts: number;
  remainingPorts: number | null;
  overCapacity: boolean;
  connectedNames: string[];
}

export interface MapCanvasPanelProps {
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
  freeSatelliteSource?: FreeSatelliteSource;
  mapPresets: MapViewPreset[];
  mapPresetId: string;
  onChangeMapPresetId: (presetId: string) => void;
  isDefaultMapPreset: boolean;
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
  onPlaceChosen: (preview: SearchedPlacePreview, viewport: MapBoundsLiteral | null) => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

export const DEFAULT_CENTER: LatLngLiteral = { lat: -6.9175, lng: 107.6191 };

export const NODE_TYPE_LABELS: Record<NetworkMapNodeType, string> = {
  cabang: 'Cabang / Router',
  olt: 'OLT',
  odp: 'ODP',
  pelanggan: 'Pelanggan / ONT',
};

export const NODE_TYPE_GLYPHS: Record<NetworkMapNodeType, string> = {
  cabang: 'R',
  olt: 'OLT',
  odp: 'ODP',
  pelanggan: 'P',
};

export const ODP_LEVEL_LABELS: Record<'1' | '2' | '3' | '4' | '5', string> = {
  '1': 'Tingkat 1 (Primer)',
  '2': 'Tingkat 2 (Sekunder)',
  '3': 'Tingkat 3 (Tersier)',
  '4': 'Tingkat 4',
  '5': 'Tingkat 5',
};

export const ODP_RATIO_OPTIONS: Array<{ value: Exclude<OdpRatio, ''>; label: string }> = [
  { value: '1:2', label: '1:2 (2 Port)' },
  { value: '1:4', label: '1:4 (4 Port)' },
  { value: '1:8', label: '1:8 (8 Port)' },
  { value: '1:16', label: '1:16 (16 Port)' },
];

export const ODP_LEVEL_COLORS: Record<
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

export const NODE_TYPE_COLORS: Record<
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

export const CABLE_TYPE_LABELS: Record<NetworkCableType, string> = {
  backbone: 'Backbone / Feeder',
  distribusi: 'Distribusi',
  dropcore: 'Dropcore Pelanggan',
  utp: 'Kabel LAN / UTP',
};

export const CABLE_TYPE_DEFAULT_COLORS: Record<NetworkCableType, string> = {
  backbone: '#7c3aed',
  distribusi: '#d97706',
  dropcore: '#059669',
  utp: '#0891b2',
};

export const CABLE_COLOR_SWATCHES = [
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

export function haversineMeters(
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

export function computePathMeters(path: NetworkCableLatLng[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i += 1) {
    total += haversineMeters(
      { latitude: path[i - 1].lat, longitude: path[i - 1].lng },
      { latitude: path[i].lat, longitude: path[i].lng }
    );
  }
  return total;
}

export function computeBoundsFromPath(path: NetworkCableLatLng[]): MapBoundsLiteral | null {
  if (!path || path.length === 0) return null;
  let north = -90;
  let south = 90;
  let east = -180;
  let west = 180;
  for (const pt of path) {
    if (pt.lat > north) north = pt.lat;
    if (pt.lat < south) south = pt.lat;
    if (pt.lng > east) east = pt.lng;
    if (pt.lng < west) west = pt.lng;
  }
  return { north, south, east, west };
}

export function getCableMidpoint(path: NetworkCableLatLng[]): LatLngLiteral | null {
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

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '-';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

export function getPinAppearance(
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

export function computeAutoCustomerInitials(name: string, customerName = ''): string {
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

export function getCustomerInitials(node: NetworkMapNode): string {
  const custom = (node.pin_initials || '').trim().toUpperCase().slice(0, 4);
  if (custom) return custom;
  return computeAutoCustomerInitials(node.name, node.customer_name);
}

export function getNodePinGlyph(node: NetworkMapNode): string {
  if (node.node_type === 'odp') {
    return node.odp_ratio || 'ODP';
  }
  if (node.node_type === 'pelanggan') {
    return getCustomerInitials(node);
  }
  return NODE_TYPE_GLYPHS[node.node_type] || '?';
}

export function formatNodeTypeDisplay(node: NetworkMapNode): string {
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

export function getEffectiveCableColor(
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

const NODE_TYPE_PRIORITY: Record<NetworkMapNodeType, number> = {
  cabang: 0,
  olt: 1,
  odp: 2,
  pelanggan: 3,
};

export function sortNodesInGroup(list: NetworkMapNode[]): NetworkMapNode[] {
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

export function groupNodesByLocation(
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

export function parseOdpTotalPorts(ratio: OdpRatio | string): number | null {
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

export function computeOdpPortStatsMap(
  allNodes: NetworkMapNode[],
  allCables: NetworkMapCable[]
): Record<number, OdpPortStats> {
  const nodeMap: Record<number, NetworkMapNode> = {};
  for (const n of allNodes) {
    nodeMap[n.id] = n;
  }

  const usedEntriesByOdp: Record<number, Map<string, string>> = {};
  for (const n of allNodes) {
    if (n.node_type === 'odp') {
      usedEntriesByOdp[n.id] = new Map<string, string>();
    }
  }

  for (const child of allNodes) {
    if (child.parent_node_id && usedEntriesByOdp[child.parent_node_id]) {
      usedEntriesByOdp[child.parent_node_id].set(`node:${child.id}`, child.name);
    }
  }

  for (const cable of allCables) {
    if (cable.from_node_id && usedEntriesByOdp[cable.from_node_id]) {
      if (cable.to_node_id && nodeMap[cable.to_node_id]) {
        const targetNode = nodeMap[cable.to_node_id];
        usedEntriesByOdp[cable.from_node_id].set(`node:${targetNode.id}`, targetNode.name);
      } else {
        usedEntriesByOdp[cable.from_node_id].set(`cable:${cable.id}`, cable.name);
      }
    }
  }

  const stats: Record<number, OdpPortStats> = {};
  for (const n of allNodes) {
    if (n.node_type !== 'odp') continue;
    const totalPorts = parseOdpTotalPorts(n.odp_ratio);
    const connectedNames = Array.from(usedEntriesByOdp[n.id]?.values() || []);
    const usedPorts = connectedNames.length;
    const remainingPorts =
      totalPorts !== null ? Math.max(0, totalPorts - usedPorts) : null;
    const overCapacity = totalPorts !== null && usedPorts > totalPorts;
    stats[n.id] = {
      totalPorts,
      usedPorts,
      remainingPorts,
      overCapacity,
      connectedNames,
    };
  }
  return stats;
}
