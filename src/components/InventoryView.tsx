import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Boxes,
  ClipboardCheck,
  History,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../api';
import type {
  AuthUser,
  Branch,
  InventoryCategory,
  InventoryItem,
  InventoryMovement,
  InventoryMovementType,
} from '../types';
import { formatDateTime, formatRupiah } from '../utils/format';

interface InventoryViewProps {
  user: AuthUser;
}

const CATEGORY_LABELS: Record<InventoryCategory, string> = {
  ont_router: 'ONT / Router',
  kabel_fiber: 'Kabel Fiber',
  odp_splitter: 'ODP & Splitter',
  aksesoris: 'Aksesoris Fiber',
  alat_kerja: 'Alat Kerja',
  lainnya: 'Lainnya',
};

const UNIT_OPTIONS = ['pcs', 'unit', 'meter', 'roll', 'box', 'pack', 'set'];

function formatQty(qty: number): string {
  if (!Number.isFinite(qty)) return '0';
  if (Number.isInteger(qty)) return String(qty);
  return qty.toLocaleString('id-ID', { maximumFractionDigits: 2 });
}

function getStockStatus(item: InventoryItem): 'habis' | 'menipis' | 'aman' {
  if (item.stock_qty <= 0) return 'habis';
  if (item.min_stock > 0 && item.stock_qty <= item.min_stock) return 'menipis';
  return 'aman';
}

export function InventoryView({ user }: InventoryViewProps) {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    user.role === 'staff' && user.branch_id ? String(user.branch_id) : 'all'
  );
  const [activeTab, setActiveTab] = useState<'items' | 'movements'>('items');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | InventoryCategory>('all');
  const [stockFilter, setStockFilter] = useState<'all' | 'aman' | 'menipis' | 'habis' | 'alert'>('all');
  const [selectedItemId, setSelectedItemId] = useState<string>('all');
  const [movementTypeFilter, setMovementTypeFilter] = useState<'all' | InventoryMovementType>('all');

  // Add / Edit Item Modal
  const [showItemModal, setShowItemModal] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [savingItem, setSavingItem] = useState(false);
  const [itemFormError, setItemFormError] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState({
    branchId: '',
    sku: '',
    name: '',
    category: 'ont_router' as InventoryCategory,
    unit: 'unit',
    stockQty: '0',
    minStock: '2',
    unitPriceIdr: '0',
    locationNote: '',
    notes: '',
  });

  // Stock Movement Modal
  const [movementTarget, setMovementTarget] = useState<InventoryItem | null>(null);
  const [movementType, setMovementType] = useState<InventoryMovementType>('masuk');
  const [movementQty, setMovementQty] = useState('1');
  const [movementNewStock, setMovementNewStock] = useState('0');
  const [movementRecipient, setMovementRecipient] = useState('');
  const [movementNote, setMovementNote] = useState('');
  const [savingMovement, setSavingMovement] = useState(false);
  const [movementError, setMovementError] = useState<string | null>(null);

  // Delete Item Modal
  const [deleteTarget, setDeleteTarget] = useState<InventoryItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Edit Movement Modal
  const [editingMovement, setEditingMovement] = useState<InventoryMovement | null>(null);
  const [editMovementType, setEditMovementType] = useState<InventoryMovementType>('masuk');
  const [editMovementQty, setEditMovementQty] = useState('1');
  const [editMovementNewStock, setEditMovementNewStock] = useState('0');
  const [editMovementRecipient, setEditMovementRecipient] = useState('');
  const [editMovementNote, setEditMovementNote] = useState('');
  const [savingEditMovement, setSavingEditMovement] = useState(false);
  const [editMovementError, setEditMovementError] = useState<string | null>(null);

  // Delete Movement Modal
  const [deleteMovementTarget, setDeleteMovementTarget] = useState<InventoryMovement | null>(null);
  const [deletingMovement, setDeletingMovement] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const branchQuery = selectedBranchId !== 'all' ? `?branchId=${selectedBranchId}` : '';
      const [branchRes, itemRes, moveRes] = await Promise.all([
        apiRequest<{ branches: Branch[] }>('/api/branches'),
        apiRequest<{ items: InventoryItem[] }>(`/api/inventory/items${branchQuery}`),
        apiRequest<{ movements: InventoryMovement[] }>(`/api/inventory/movements${branchQuery}`),
      ]);
      setBranches(branchRes.branches);
      setItems(itemRes.items);
      setMovements(moveRes.movements);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data inventory.');
    } finally {
      setLoading(false);
    }
  }, [selectedBranchId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function getDefaultBranchId(): string {
    if (selectedBranchId !== 'all') return selectedBranchId;
    if (branches[0]) return String(branches[0].id);
    if (user.branch_id) return String(user.branch_id);
    return '';
  }

  function openAddItemModal() {
    setEditingItem(null);
    setItemFormError(null);
    setItemForm({
      branchId: getDefaultBranchId(),
      sku: '',
      name: '',
      category: 'ont_router',
      unit: 'unit',
      stockQty: '0',
      minStock: '2',
      unitPriceIdr: '0',
      locationNote: '',
      notes: '',
    });
    setShowItemModal(true);
  }

  function openEditItemModal(item: InventoryItem) {
    setEditingItem(item);
    setItemFormError(null);
    setItemForm({
      branchId: String(item.branch_id),
      sku: item.sku,
      name: item.name,
      category: item.category,
      unit: item.unit || 'pcs',
      stockQty: String(item.stock_qty),
      minStock: String(item.min_stock),
      unitPriceIdr: String(item.unit_price_idr || 0),
      locationNote: item.location_note,
      notes: item.notes,
    });
    setShowItemModal(true);
  }

  function openMovementModal(item: InventoryItem, type: InventoryMovementType) {
    setMovementTarget(item);
    setMovementType(type);
    setMovementQty('1');
    setMovementNewStock(String(item.stock_qty));
    setMovementRecipient('');
    setMovementNote('');
    setMovementError(null);
  }

  async function handleSaveItem(e: FormEvent) {
    e.preventDefault();
    setItemFormError(null);

    const branchIdNum = Number(itemForm.branchId);
    if (!Number.isFinite(branchIdNum) || branchIdNum <= 0) {
      setItemFormError('Pilih cabang terlebih dahulu.');
      return;
    }

    const stockNum = Number(itemForm.stockQty);
    const minStockNum = Number(itemForm.minStock);
    const priceNum = Number(itemForm.unitPriceIdr || 0);
    if (!Number.isFinite(stockNum) || stockNum < 0) {
      setItemFormError('Jumlah stok harus bernilai 0 atau lebih.');
      return;
    }
    if (!Number.isFinite(minStockNum) || minStockNum < 0) {
      setItemFormError('Batas stok minimum harus bernilai 0 atau lebih.');
      return;
    }
    if (!Number.isFinite(priceNum) || priceNum < 0) {
      setItemFormError('Harga satuan harus bernilai 0 atau lebih.');
      return;
    }

    setSavingItem(true);
    try {
      const payload = {
        branch_id: branchIdNum,
        sku: itemForm.sku.trim(),
        name: itemForm.name.trim(),
        category: itemForm.category,
        unit: itemForm.unit.trim() || 'pcs',
        stock_qty: stockNum,
        min_stock: minStockNum,
        unit_price_idr: Math.round(priceNum),
        location_note: itemForm.locationNote.trim(),
        notes: itemForm.notes.trim(),
      };

      if (editingItem) {
        await apiRequest<{ item: InventoryItem }>(`/api/inventory/items/${editingItem.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setNotice(`Barang "${payload.name}" berhasil diperbarui.`);
      } else {
        await apiRequest<{ item: InventoryItem }>('/api/inventory/items', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice(`Barang "${payload.name}" berhasil ditambahkan ke stok.`);
      }
      setShowItemModal(false);
      await loadData();
    } catch (err) {
      setItemFormError(err instanceof Error ? err.message : 'Gagal menyimpan data barang.');
    } finally {
      setSavingItem(false);
    }
  }

  async function handleSaveMovement(e: FormEvent) {
    e.preventDefault();
    if (!movementTarget) return;
    setMovementError(null);

    const payload: Record<string, unknown> = {
      movement_type: movementType,
      recipient_name: movementRecipient.trim(),
      reference_note: movementNote.trim(),
    };

    if (movementType === 'penyesuaian') {
      const targetQty = Number(movementNewStock);
      if (!Number.isFinite(targetQty) || targetQty < 0) {
        setMovementError('Stok fisik hasil opname harus 0 atau lebih.');
        return;
      }
      payload.new_stock = targetQty;
    } else {
      const qty = Number(movementQty);
      if (!Number.isFinite(qty) || qty <= 0) {
        setMovementError('Jumlah mutasi harus lebih dari 0.');
        return;
      }
      payload.quantity = qty;
    }

    setSavingMovement(true);
    try {
      await apiRequest(`/api/inventory/items/${movementTarget.id}/movement`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setNotice(
        movementType === 'masuk'
          ? `Stok masuk untuk "${movementTarget.name}" berhasil dicatat.`
          : movementType === 'keluar'
            ? `Stok keluar untuk "${movementTarget.name}" berhasil dicatat.`
            : `Penyesuaian stok "${movementTarget.name}" berhasil disimpan.`
      );
      setMovementTarget(null);
      await loadData();
    } catch (err) {
      setMovementError(err instanceof Error ? err.message : 'Gagal mencatat mutasi stok.');
    } finally {
      setSavingMovement(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/inventory/items/${deleteTarget.id}`, { method: 'DELETE' });
      setNotice(`Barang "${deleteTarget.name}" berhasil dihapus.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus barang.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  function openEditMovementModal(movement: InventoryMovement) {
    setEditingMovement(movement);
    setEditMovementType(movement.movement_type);
    setEditMovementQty(String(movement.quantity > 0 ? movement.quantity : 1));
    setEditMovementNewStock(String(movement.stock_after));
    setEditMovementRecipient(movement.recipient_name || '');
    setEditMovementNote(movement.reference_note || '');
    setEditMovementError(null);
  }

  async function handleSaveEditMovement(e: FormEvent) {
    e.preventDefault();
    if (!editingMovement) return;
    setEditMovementError(null);

    const payload: Record<string, unknown> = {
      movement_type: editMovementType,
      recipient_name: editMovementRecipient.trim(),
      reference_note: editMovementNote.trim(),
    };

    if (editMovementType === 'penyesuaian') {
      const targetQty = Number(editMovementNewStock);
      if (!Number.isFinite(targetQty) || targetQty < 0) {
        setEditMovementError('Jumlah stok opname harus bernilai 0 atau lebih.');
        return;
      }
      payload.new_stock = targetQty;
    } else {
      const qty = Number(editMovementQty);
      if (!Number.isFinite(qty) || qty <= 0) {
        setEditMovementError('Jumlah mutasi harus lebih dari 0.');
        return;
      }
      payload.quantity = qty;
    }

    setSavingEditMovement(true);
    try {
      await apiRequest(`/api/inventory/movements/${editingMovement.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setNotice(
        `Riwayat mutasi "${editingMovement.item_name}" berhasil diperbarui dan stok telah disesuaikan.`
      );
      setEditingMovement(null);
      await loadData();
    } catch (err) {
      setEditMovementError(
        err instanceof Error ? err.message : 'Gagal memperbarui riwayat mutasi.'
      );
    } finally {
      setSavingEditMovement(false);
    }
  }

  async function handleConfirmDeleteMovement() {
    if (!deleteMovementTarget) return;
    setDeletingMovement(true);
    setError(null);
    try {
      await apiRequest(`/api/inventory/movements/${deleteMovementTarget.id}`, {
        method: 'DELETE',
      });
      setNotice(
        `Riwayat mutasi "${deleteMovementTarget.item_name}" berhasil dihapus dan stok telah disesuaikan ulang.`
      );
      setDeleteMovementTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus riwayat mutasi.');
      setDeleteMovementTarget(null);
    } finally {
      setDeletingMovement(false);
    }
  }

  const summary = useMemo(() => {
    let totalUnits = 0;
    let lowOrEmptyCount = 0;
    let totalAssetValue = 0;

    for (const item of items) {
      totalUnits += Number(item.stock_qty) || 0;
      totalAssetValue += (Number(item.stock_qty) || 0) * (Number(item.unit_price_idr) || 0);
      if (getStockStatus(item) !== 'aman') {
        lowOrEmptyCount += 1;
      }
    }

    return {
      totalItems: items.length,
      totalUnits,
      lowOrEmptyCount,
      totalAssetValue,
    };
  }, [items]);

  const itemsById = useMemo(() => {
    const map = new Map<number, InventoryItem>();
    for (const item of items) {
      map.set(item.id, item);
    }
    return map;
  }, [items]);

  const stockScopedItems = useMemo(() => {
    return items.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      const status = getStockStatus(item);
      if (stockFilter === 'alert' && status === 'aman') return false;
      if (stockFilter !== 'all' && stockFilter !== 'alert' && status !== stockFilter) return false;
      return true;
    });
  }, [items, categoryFilter, stockFilter]);

  useEffect(() => {
    if (selectedItemId !== 'all') {
      const stillExists = stockScopedItems.some((item) => String(item.id) === selectedItemId);
      if (!stillExists) {
        setSelectedItemId('all');
      }
    }
  }, [selectedItemId, stockScopedItems]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return stockScopedItems.filter((item) => {
      if (selectedItemId !== 'all' && String(item.id) !== selectedItemId) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.branch_name.toLowerCase().includes(q) ||
        item.location_note.toLowerCase().includes(q) ||
        item.notes.toLowerCase().includes(q) ||
        CATEGORY_LABELS[item.category].toLowerCase().includes(q)
      );
    });
  }, [stockScopedItems, selectedItemId, searchQuery]);

  const filteredMovements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const scopedIds = new Set(stockScopedItems.map((item) => item.id));

    return movements.filter((m) => {
      if (!scopedIds.has(m.item_id)) return false;
      if (selectedItemId !== 'all' && String(m.item_id) !== selectedItemId) return false;
      if (movementTypeFilter !== 'all' && m.movement_type !== movementTypeFilter) return false;
      if (!q) return true;

      const linkedItem = itemsById.get(m.item_id);
      const categoryLabel = CATEGORY_LABELS[linkedItem?.category || m.item_category] || '';
      return (
        m.item_name.toLowerCase().includes(q) ||
        m.item_sku.toLowerCase().includes(q) ||
        m.branch_name.toLowerCase().includes(q) ||
        categoryLabel.toLowerCase().includes(q) ||
        (linkedItem?.location_note || '').toLowerCase().includes(q) ||
        (linkedItem?.notes || '').toLowerCase().includes(q) ||
        m.recipient_name.toLowerCase().includes(q) ||
        m.reference_note.toLowerCase().includes(q) ||
        m.created_by_name.toLowerCase().includes(q)
      );
    });
  }, [movements, stockScopedItems, itemsById, selectedItemId, movementTypeFilter, searchQuery]);

  const previewStockAfter = useMemo(() => {
    if (!movementTarget) return 0;
    const before = Number(movementTarget.stock_qty) || 0;
    if (movementType === 'masuk') {
      const qty = Number(movementQty);
      return Number.isFinite(qty) && qty > 0 ? before + qty : before;
    }
    if (movementType === 'keluar') {
      const qty = Number(movementQty);
      return Number.isFinite(qty) && qty > 0 ? Math.max(0, before - qty) : before;
    }
    const target = Number(movementNewStock);
    return Number.isFinite(target) && target >= 0 ? target : before;
  }, [movementTarget, movementType, movementQty, movementNewStock]);

  const previewEditStockAfter = useMemo(() => {
    if (!editingMovement) return 0;
    const before = Number(editingMovement.stock_before) || 0;
    if (editMovementType === 'masuk') {
      const qty = Number(editMovementQty);
      return Number.isFinite(qty) && qty > 0 ? before + qty : before;
    }
    if (editMovementType === 'keluar') {
      const qty = Number(editMovementQty);
      return Number.isFinite(qty) && qty > 0 ? Math.max(0, before - qty) : before;
    }
    const target = Number(editMovementNewStock);
    return Number.isFinite(target) && target >= 0 ? target : before;
  }, [editingMovement, editMovementType, editMovementQty, editMovementNewStock]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Inventory &amp; Stok Barang
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Kelola stok ONT/Router, kabel fiber, ODP, splitter, aksesoris, serta riwayat barang masuk dan keluar.
          </p>
        </div>

        <button
          type="button"
          onClick={openAddItemModal}
          disabled={branches.length === 0}
          className="inline-flex items-center justify-center gap-2 h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          <Plus className="w-4 h-4" />
          <span>Tambah Barang</span>
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-700 dark:text-emerald-300 hover:opacity-75 cursor-pointer"
            aria-label="Tutup pemberitahuan"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Ringkasan Statistik */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Jenis Barang</p>
          <p className="text-2xl font-bold font-display text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
            {summary.totalItems}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Item terdaftar di gudang
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Qty Stok</p>
          <p className="text-2xl font-bold font-display text-blue-600 dark:text-blue-400 mt-1 tabular-nums">
            {formatQty(summary.totalUnits)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Gabungan seluruh satuan
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setActiveTab('items');
            setStockFilter((prev) => (prev === 'alert' ? 'all' : 'alert'));
          }}
          className={`text-left bg-white dark:bg-slate-900 border rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors cursor-pointer ${
            stockFilter === 'alert'
              ? 'border-amber-500 ring-1 ring-amber-500/40'
              : 'border-slate-200/85 dark:border-slate-800 hover:border-amber-300 dark:hover:border-amber-700'
          }`}
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <span>Stok Menipis / Habis</span>
            {summary.lowOrEmptyCount > 0 && (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            )}
          </p>
          <p
            className={`text-2xl font-bold font-display mt-1 tabular-nums ${
              summary.lowOrEmptyCount > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {summary.lowOrEmptyCount}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {stockFilter === 'alert' ? 'Filter aktif (klik untuk reset)' : 'Klik untuk saring stok menipis'}
          </p>
        </button>

        <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Estimasi Nilai Stok</p>
          <p className="text-2xl font-bold font-display text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
            {formatRupiah(summary.totalAssetValue)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Berdasarkan harga satuan
          </p>
        </div>
      </div>

      {/* Sub-Tabs & Filter Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 self-start">
            <button
              type="button"
              onClick={() => setActiveTab('items')}
              className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === 'items'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Boxes className="w-3.5 h-3.5" />
              <span>Daftar Stok ({filteredItems.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('movements')}
              className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === 'movements'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <ClipboardCheck className="w-3.5 h-3.5" />
              <span>Riwayat Mutasi ({filteredMovements.length})</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px] sm:w-64">
              <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  activeTab === 'items'
                    ? 'Cari nama barang, SKU, rak...'
                    : 'Cari barang, teknisi, keterangan...'
                }
                className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {user.role === 'admin' && (
              <select
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                aria-label="Filter cabang inventory"
                className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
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
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'all' | InventoryCategory)}
              aria-label="Filter kategori barang"
              className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="all">Semua Kategori</option>
              {(Object.keys(CATEGORY_LABELS) as InventoryCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>

            <select
              value={stockFilter}
              onChange={(e) =>
                setStockFilter(
                  e.target.value as 'all' | 'aman' | 'menipis' | 'habis' | 'alert'
                )
              }
              aria-label="Filter status stok"
              className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="all">Semua Status Stok</option>
              <option value="aman">Stok Aman</option>
              <option value="menipis">Stok Menipis</option>
              <option value="habis">Stok Habis</option>
              <option value="alert">Menipis &amp; Habis</option>
            </select>

            <select
              value={selectedItemId}
              onChange={(e) => setSelectedItemId(e.target.value)}
              aria-label="Filter barang tertentu"
              className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm max-w-[220px] focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="all">Semua Barang</option>
              {stockScopedItems.map((item) => (
                <option key={item.id} value={String(item.id)}>
                  {item.name}
                </option>
              ))}
            </select>

            {activeTab === 'movements' && (
              <select
                value={movementTypeFilter}
                onChange={(e) =>
                  setMovementTypeFilter(e.target.value as 'all' | InventoryMovementType)
                }
                aria-label="Filter jenis mutasi"
                className="h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="all">Semua Mutasi</option>
                <option value="masuk">Barang Masuk</option>
                <option value="keluar">Barang Keluar</option>
                <option value="penyesuaian">Penyesuaian / Opname</option>
              </select>
            )}

            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-medium transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Muat Ulang</span>
            </button>
          </div>
        </div>

        {/* Table Content */}
        {loading ? (
          <div className="p-6 space-y-3">
            <div className="h-12 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
            <div className="h-12 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
            <div className="h-12 bg-slate-100 dark:bg-slate-800 rounded-lg animate-pulse" />
          </div>
        ) : activeTab === 'items' ? (
          filteredItems.length === 0 ? (
            <div className="p-12 text-center">
              <Package className="w-8 h-8 text-slate-400 dark:text-slate-500 mx-auto mb-3" />
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Belum ada data stok barang
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                Tambahkan stok perangkat seperti ONT, router, kabel dropcore, ODP, splitter, atau aksesoris lapangan agar pemakaian barang lebih terkontrol.
              </p>
              <button
                type="button"
                onClick={openAddItemModal}
                disabled={branches.length === 0}
                className="mt-4 inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah Barang Pertama</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                    <th className="py-3 px-4">Barang / SKU</th>
                    <th className="py-3 px-4">Kategori &amp; Cabang</th>
                    <th className="py-3 px-4">Lokasi Rak</th>
                    <th className="py-3 px-4 text-right">Stok Tersedia</th>
                    <th className="py-3 px-4 text-right">Harga Satuan</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Aksi Cepat</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {filteredItems.map((item) => {
                    const status = getStockStatus(item);
                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3.5 px-4 align-top">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">
                            {item.name}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            {item.sku && (
                              <span className="font-mono bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded text-[11px] text-slate-700 dark:text-slate-300">
                                {item.sku}
                              </span>
                            )}
                            {item.notes && <span className="truncate max-w-xs">{item.notes}</span>}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 align-top">
                          <p className="text-slate-800 dark:text-slate-200 font-medium">
                            {CATEGORY_LABELS[item.category]}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            {item.branch_name}
                          </p>
                        </td>
                        <td className="py-3.5 px-4 align-top text-slate-600 dark:text-slate-300 text-xs">
                          {item.location_note || '-'}
                        </td>
                        <td className="py-3.5 px-4 align-top text-right tabular-nums">
                          <p className="font-mono font-bold text-slate-900 dark:text-slate-100">
                            {formatQty(item.stock_qty)}{' '}
                            <span className="font-sans font-normal text-xs text-slate-500 dark:text-slate-400">
                              {item.unit}
                            </span>
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            Min: {formatQty(item.min_stock)} {item.unit}
                          </p>
                        </td>
                        <td className="py-3.5 px-4 align-top text-right tabular-nums">
                          <p className="font-medium text-slate-800 dark:text-slate-200">
                            {item.unit_price_idr > 0 ? formatRupiah(item.unit_price_idr) : '-'}
                          </p>
                          {item.unit_price_idr > 0 && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              Total: {formatRupiah(item.stock_qty * item.unit_price_idr)}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-4 align-top">
                          {status === 'habis' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                              Stok Habis
                            </span>
                          ) : status === 'menipis' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                              Stok Menipis
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                              Aman
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 align-top">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => openMovementModal(item, 'masuk')}
                              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 text-xs font-medium cursor-pointer"
                              title="Catat barang masuk"
                            >
                              <ArrowDownLeft className="w-3.5 h-3.5" />
                              <span>Masuk</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openMovementModal(item, 'keluar')}
                              disabled={item.stock_qty <= 0}
                              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-700 dark:text-amber-300 text-xs font-medium cursor-pointer disabled:opacity-45"
                              title="Catat barang keluar"
                            >
                              <ArrowUpRight className="w-3.5 h-3.5" />
                              <span>Keluar</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openMovementModal(item, 'penyesuaian')}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              title="Stok opname / penyesuaian"
                              aria-label={`Penyesuaian stok ${item.name}`}
                            >
                              <ClipboardCheck className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedItemId(String(item.id));
                                setActiveTab('movements');
                              }}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              title="Lihat riwayat barang ini"
                              aria-label={`Lihat riwayat ${item.name}`}
                            >
                              <History className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditItemModal(item)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              title="Edit data barang"
                              aria-label={`Edit ${item.name}`}
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(item)}
                              className="p-1.5 rounded-lg text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                              title="Hapus barang"
                              aria-label={`Hapus ${item.name}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : filteredMovements.length === 0 ? (
          <div className="p-12 text-center">
            <ClipboardCheck className="w-8 h-8 text-slate-400 dark:text-slate-500 mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Belum ada riwayat mutasi stok
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Setiap penambahan barang masuk, pengambilan oleh teknisi, maupun stok opname akan tercatat otomatis di sini.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-4">Barang &amp; Cabang</th>
                  <th className="py-3 px-4">Mutasi</th>
                  <th className="py-3 px-4 text-right">Jumlah</th>
                  <th className="py-3 px-4 text-right">Perubahan Stok</th>
                  <th className="py-3 px-4">Pihak &amp; Keterangan</th>
                  <th className="py-3 px-4">Dicatat Oleh</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {filteredMovements.map((m) => {
                  const linkedItem = itemsById.get(m.item_id);
                  const liveStock = linkedItem ? linkedItem.stock_qty : m.item_stock_qty;
                  const itemCategory = linkedItem ? linkedItem.category : m.item_category;
                  const adjustmentDelta = m.stock_after - m.stock_before;
                  return (
                  <tr
                    key={m.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4 align-top text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(m.created_at)}
                    </td>
                    <td className="py-3 px-4 align-top">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        {m.item_name}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {CATEGORY_LABELS[itemCategory] || 'Lainnya'} · {m.branch_name}
                        {m.item_sku ? ` · ${m.item_sku}` : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 align-top">
                      {m.movement_type === 'masuk' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                          <ArrowDownLeft className="w-3 h-3" />
                          <span>Masuk</span>
                        </span>
                      ) : m.movement_type === 'keluar' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                          <ArrowUpRight className="w-3 h-3" />
                          <span>Keluar</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60">
                          <ClipboardCheck className="w-3 h-3" />
                          <span>Opname</span>
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 align-top text-right font-mono font-semibold tabular-nums">
                      <span
                        className={
                          m.movement_type === 'masuk'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : m.movement_type === 'keluar'
                              ? 'text-amber-600 dark:text-amber-400'
                              : adjustmentDelta > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : adjustmentDelta < 0
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-blue-600 dark:text-blue-400'
                        }
                      >
                        {m.movement_type === 'masuk'
                          ? `+${formatQty(m.quantity)}`
                          : m.movement_type === 'keluar'
                            ? `-${formatQty(m.quantity)}`
                            : adjustmentDelta > 0
                              ? `+${formatQty(adjustmentDelta)}`
                              : adjustmentDelta < 0
                                ? `-${formatQty(Math.abs(adjustmentDelta))}`
                                : '0'}{' '}
                        {m.item_unit}
                      </span>
                    </td>
                    <td className="py-3 px-4 align-top text-right font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                      <div>
                        {formatQty(m.stock_before)} &rarr;{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {formatQty(m.stock_after)}
                        </strong>{' '}
                        {m.item_unit}
                      </div>
                      <p className="font-sans text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Stok saat ini: {formatQty(liveStock)} {m.item_unit}
                      </p>
                    </td>
                    <td className="py-3 px-4 align-top text-xs text-slate-600 dark:text-slate-300">
                      {m.recipient_name && (
                        <p className="font-medium text-slate-800 dark:text-slate-200">
                          {m.recipient_name}
                        </p>
                      )}
                      <p className="text-slate-500 dark:text-slate-400">
                        {m.reference_note || '-'}
                      </p>
                    </td>
                    <td className="py-3 px-4 align-top text-xs text-slate-600 dark:text-slate-300">
                      {m.created_by_name || '-'}
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openEditMovementModal(m)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          title="Edit riwayat mutasi"
                          aria-label={`Edit riwayat mutasi ${m.item_name}`}
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteMovementTarget(m)}
                          className="p-1.5 rounded-lg text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                          title="Hapus riwayat mutasi"
                          aria-label={`Hapus riwayat mutasi ${m.item_name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal Tambah / Edit Barang */}
      {showItemModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-lg max-h-[92vh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editingItem ? `Edit Barang · ${editingItem.name}` : 'Tambah Barang Inventory'}
              </h3>
              <button
                type="button"
                onClick={() => setShowItemModal(false)}
                className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg cursor-pointer"
                aria-label="Tutup modal barang"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveItem} className="p-6 space-y-4">
              {itemFormError && (
                <div className="rounded-lg border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                  {itemFormError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Cabang / Gudang
                  </label>
                  <select
                    value={itemForm.branchId}
                    disabled={user.role === 'staff'}
                    onChange={(e) =>
                      setItemForm((prev) => ({ ...prev, branchId: e.target.value }))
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
                    Kategori
                  </label>
                  <select
                    value={itemForm.category}
                    onChange={(e) =>
                      setItemForm((prev) => ({
                        ...prev,
                        category: e.target.value as InventoryCategory,
                      }))
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    {(Object.keys(CATEGORY_LABELS) as InventoryCategory[]).map((cat) => (
                      <option key={cat} value={cat}>
                        {CATEGORY_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nama Barang
                  </label>
                  <input
                    type="text"
                    required
                    value={itemForm.name}
                    onChange={(e) => setItemForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="Contoh: ONT ZTE F609 Dual Band"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Kode / SKU (Opsional)
                  </label>
                  <input
                    type="text"
                    value={itemForm.sku}
                    onChange={(e) =>
                      setItemForm((prev) => ({ ...prev, sku: e.target.value.toUpperCase() }))
                    }
                    placeholder="ONT-F609"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 font-mono text-sm uppercase focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Satuan
                  </label>
                  <select
                    value={itemForm.unit}
                    onChange={(e) => setItemForm((prev) => ({ ...prev, unit: e.target.value }))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    {UNIT_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {editingItem ? 'Stok Saat Ini' : 'Stok Awal'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={itemForm.stockQty}
                    onChange={(e) => setItemForm((prev) => ({ ...prev, stockQty: e.target.value }))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Batas Min. Stok
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={itemForm.minStock}
                    onChange={(e) => setItemForm((prev) => ({ ...prev, minStock: e.target.value }))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Harga Satuan (Rp, Opsional)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={itemForm.unitPriceIdr}
                    onChange={(e) =>
                      setItemForm((prev) => ({ ...prev, unitPriceIdr: e.target.value }))
                    }
                    placeholder="185000"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Lokasi / Rak Gudang (Opsional)
                  </label>
                  <input
                    type="text"
                    value={itemForm.locationNote}
                    onChange={(e) =>
                      setItemForm((prev) => ({ ...prev, locationNote: e.target.value }))
                    }
                    placeholder="Contoh: Rak A2 · Kantor Cabang"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Catatan / Spesifikasi (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={itemForm.notes}
                  onChange={(e) => setItemForm((prev) => ({ ...prev, notes: e.target.value }))}
                  placeholder="Contoh: Garansi supplier 6 bulan, tipe SC-APC"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowItemModal(false)}
                  className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingItem}
                  className="h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium cursor-pointer disabled:opacity-60"
                >
                  {savingItem ? 'Menyimpan...' : editingItem ? 'Simpan Perubahan' : 'Simpan Barang'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Mutasi Stok (Masuk / Keluar / Opname) */}
      {movementTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {movementType === 'masuk'
                    ? 'Catat Barang Masuk'
                    : movementType === 'keluar'
                      ? 'Catat Barang Keluar'
                      : 'Stok Opname / Penyesuaian'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {movementTarget.name} · {movementTarget.branch_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMovementTarget(null)}
                className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg cursor-pointer"
                aria-label="Tutup modal mutasi stok"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveMovement} className="p-6 space-y-4">
              {movementError && (
                <div className="rounded-lg border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                  {movementError}
                </div>
              )}

              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                {(['masuk', 'keluar', 'penyesuaian'] as InventoryMovementType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setMovementType(t);
                      setMovementError(null);
                    }}
                    className={`h-8 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      movementType === t
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {t === 'masuk' ? 'Masuk' : t === 'keluar' ? 'Keluar' : 'Opname'}
                  </button>
                ))}
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3.5 py-2.5 flex items-center justify-between text-xs">
                <span className="text-slate-600 dark:text-slate-300">
                  Stok saat ini:{' '}
                  <strong className="font-mono text-slate-900 dark:text-slate-100">
                    {formatQty(movementTarget.stock_qty)} {movementTarget.unit}
                  </strong>
                </span>
                <span className="text-slate-600 dark:text-slate-300">
                  Sesudah:{' '}
                  <strong className="font-mono text-blue-600 dark:text-blue-400">
                    {formatQty(previewStockAfter)} {movementTarget.unit}
                  </strong>
                </span>
              </div>

              {movementType === 'penyesuaian' ? (
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Jumlah Stok Fisik Sebenarnya ({movementTarget.unit})
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={movementNewStock}
                    onChange={(e) => setMovementNewStock(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Jumlah ({movementTarget.unit})
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    required
                    value={movementQty}
                    onChange={(e) => setMovementQty(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {movementType === 'masuk'
                    ? 'Supplier / Sumber Barang (Opsional)'
                    : movementType === 'keluar'
                      ? 'Teknisi / Pelanggan Penerima (Opsional)'
                      : 'Petugas Opname (Opsional)'}
                </label>
                <input
                  type="text"
                  value={movementRecipient}
                  onChange={(e) => setMovementRecipient(e.target.value)}
                  placeholder={
                    movementType === 'masuk'
                      ? 'Contoh: PT Fiberindo / Gudang Pusat'
                      : movementType === 'keluar'
                        ? 'Contoh: Teknisi Andi · PSB Pelanggan Budi'
                        : 'Contoh: Staf Gudang'
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Keterangan (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={movementNote}
                  onChange={(e) => setMovementNote(e.target.value)}
                  placeholder="Contoh: Pemasangan ODP Blok B atau restok mingguan"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setMovementTarget(null)}
                  className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingMovement}
                  className={`h-10 px-4 rounded-lg text-white text-sm font-medium cursor-pointer disabled:opacity-60 ${
                    movementType === 'masuk'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : movementType === 'keluar'
                        ? 'bg-amber-600 hover:bg-amber-700'
                        : 'bg-blue-600 hover:bg-blue-700'
                  }`}
                >
                  {savingMovement ? 'Menyimpan...' : 'Simpan Mutasi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Konfirmasi Hapus Barang */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Hapus Barang Inventory
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Apakah Anda yakin ingin menghapus barang{' '}
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {deleteTarget.name}
              </span>{' '}
              beserta seluruh riwayat mutasi stoknya?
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
                {deleting ? 'Menghapus...' : 'Ya, Hapus Barang'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Edit Riwayat Mutasi */}
      {editingMovement && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Edit Riwayat Mutasi Stok
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {editingMovement.item_name} · {editingMovement.branch_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingMovement(null)}
                className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg cursor-pointer"
                aria-label="Tutup modal edit riwayat mutasi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEditMovement} className="p-6 space-y-4">
              {editMovementError && (
                <div className="rounded-lg border border-red-200 dark:border-red-800/60 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                  {editMovementError}
                </div>
              )}

              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                {(['masuk', 'keluar', 'penyesuaian'] as InventoryMovementType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setEditMovementType(t);
                      setEditMovementError(null);
                    }}
                    className={`h-8 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      editMovementType === t
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {t === 'masuk' ? 'Masuk' : t === 'keluar' ? 'Keluar' : 'Opname'}
                  </button>
                ))}
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3.5 py-2.5 flex items-center justify-between text-xs">
                <span className="text-slate-600 dark:text-slate-300">
                  Stok sebelum:{' '}
                  <strong className="font-mono text-slate-900 dark:text-slate-100">
                    {formatQty(editingMovement.stock_before)} {editingMovement.item_unit}
                  </strong>
                </span>
                <span className="text-slate-600 dark:text-slate-300">
                  Sesudah:{' '}
                  <strong className="font-mono text-blue-600 dark:text-blue-400">
                    {formatQty(previewEditStockAfter)} {editingMovement.item_unit}
                  </strong>
                </span>
              </div>

              {editMovementType === 'penyesuaian' ? (
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Stok Akhir Hasil Opname ({editingMovement.item_unit})
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    required
                    value={editMovementNewStock}
                    onChange={(e) => setEditMovementNewStock(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Jumlah ({editingMovement.item_unit})
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    required
                    value={editMovementQty}
                    onChange={(e) => setEditMovementQty(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {editMovementType === 'masuk'
                    ? 'Supplier / Sumber Barang (Opsional)'
                    : editMovementType === 'keluar'
                      ? 'Teknisi / Pelanggan Penerima (Opsional)'
                      : 'Petugas Opname (Opsional)'}
                </label>
                <input
                  type="text"
                  value={editMovementRecipient}
                  onChange={(e) => setEditMovementRecipient(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Keterangan (Opsional)
                </label>
                <textarea
                  rows={2}
                  value={editMovementNote}
                  onChange={(e) => setEditMovementNote(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400">
                Stok barang saat ini akan dihitung ulang secara otomatis berdasarkan perubahan riwayat ini.
              </p>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingMovement(null)}
                  className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingEditMovement}
                  className="h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium cursor-pointer disabled:opacity-60"
                >
                  {savingEditMovement ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Konfirmasi Hapus Riwayat Mutasi */}
      {deleteMovementTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-slate-950/75 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Hapus Riwayat Mutasi Stok
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Apakah Anda yakin ingin menghapus riwayat{' '}
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {deleteMovementTarget.movement_type === 'masuk'
                  ? 'Barang Masuk'
                  : deleteMovementTarget.movement_type === 'keluar'
                    ? 'Barang Keluar'
                    : 'Penyesuaian'}
              </span>{' '}
              untuk{' '}
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {deleteMovementTarget.item_name}
              </span>{' '}
              ({formatQty(deleteMovementTarget.quantity)} {deleteMovementTarget.item_unit})? Stok barang akan dihitung ulang secara otomatis.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteMovementTarget(null)}
                className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteMovement}
                disabled={deletingMovement}
                className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium cursor-pointer disabled:opacity-60"
              >
                {deletingMovement ? 'Menghapus...' : 'Ya, Hapus Riwayat'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
