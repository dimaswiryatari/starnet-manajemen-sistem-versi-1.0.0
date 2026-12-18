import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearSessionCookie,
  createSessionToken,
  loadUserById,
  requireAdmin,
  requireAuth,
  setSessionCookie,
  type AuthedRequest,
} from './server/auth.ts';
import {
  currentPeriod,
  db,
  deleteCustomerContact,
  getAllowedPackageMap,
  getAllBranchBillingSettings,
  getBillingSettings,
  getBranchBillingSettings,
  getBranchWhatsAppMap,
  getPackagePriceMap,
  hashPassword,
  isPackageAllowed,
  normalizeOltHttpUrl,
  normalizeRemoteUrl,
  normalizeStarlinkRemoteUrl,
  nowIso,
  recordAuditLog,
  seedSandboxEnvironment,
  setCustomerWhatsApp,
  setPackagePrices,
  setPackagesAllowed,
  syncPaidInvoicesToTransactions,
  updateBillingSettings,
  updateBranchBillingSettings,
  verifyPassword,
  type ConnectionMode,
  type DbAuditLog,
  type DbBranch,
  type DbUser,
} from './server/db.ts';
import {
  generateInvoicesForBranch,
  restoreCustomerProfileIfEligible,
  runBillingAutomationCycle,
} from './server/billingAutomation.ts';
import {
  addBranchCustomer,
  addBranchProfile,
  deleteBranchCustomer,
  deleteBranchProfile,
  getBranchCustomers,
  getBranchOnuRemoteData,
  getBranchProfiles,
  getBranchStatus,
  pingFromBranch,
  setBranchOnuRemoteTarget,
  updateBranchCustomer,
  updateBranchProfile,
} from './server/mikrotik.ts';
import {
  getStarlinkStatusViaRemote,
  rebootStarlinkViaRemote,
  testStarlinkViaRemote,
} from './server/starlink.ts';

function parseCliArg(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === `--${name}` && i + 1 < args.length) {
      return args[i + 1];
    }
    if (arg.startsWith(`--${name}=`)) {
      return arg.slice(name.length + 3);
    }
  }
  return undefined;
}

const cliPort = Number(parseCliArg('port'));
const PORT = Number.isFinite(cliPort) && cliPort > 0 ? cliPort : Number(process.env.PORT) || 3000;
const HOST = parseCliArg('host') || '0.0.0.0';
const VALID_MODES = new Set<ConnectionMode>(['api', 'api-ssl', 'rest-http', 'rest-https', 'sandbox']);

function sanitizeBranch(b: DbBranch) {
  return {
    id: b.id,
    name: b.name,
    location: b.location,
    connection_mode: b.connection_mode,
    host: b.host,
    port: b.port,
    username: b.username,
    remote_url: b.remote_url || '',
    created_at: b.created_at,
  };
}

function getBranchForUser(req: AuthedRequest, branchId: number): DbBranch | null {
  const user = req.authUser;
  if (!user) return null;
  if (user.role === 'staff' && user.branch_id !== branchId) {
    return null;
  }
  const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(branchId) as DbBranch | undefined;
  return branch ?? null;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // --- Auth Routes ---

  app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body as { username?: string; password?: string };
    if (!username || !password) {
      res.status(400).json({ error: 'Username dan password wajib diisi.' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)')
      .get(username.trim()) as DbUser | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      res.status(401).json({ error: 'Username atau password salah.' });
      return;
    }
    if (row.is_active !== 1) {
      res.status(403).json({ error: 'Akun ini sedang dinonaktifkan oleh Admin.' });
      return;
    }

    const user = loadUserById(row.id);
    if (!user) {
      res.status(401).json({ error: 'Akun tidak valid.' });
      return;
    }

    const token = createSessionToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  });

  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // --- Dashboard ---

  app.get('/api/dashboard', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    let branches: DbBranch[] = [];
    let logs: DbAuditLog[] = [];

    if (user.role === 'admin') {
      branches = db.prepare('SELECT * FROM branches ORDER BY id ASC').all() as DbBranch[];
      logs = db
        .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 50')
        .all() as DbAuditLog[];
    } else {
      if (user.branch_id) {
        const b = db.prepare('SELECT * FROM branches WHERE id = ?').get(user.branch_id) as
          | DbBranch
          | undefined;
        if (b) branches = [b];
        logs = db
          .prepare(
            "SELECT * FROM audit_logs WHERE user_role = 'staff' AND branch_id = ? ORDER BY id DESC LIMIT 50"
          )
          .all(user.branch_id) as DbAuditLog[];
      }
    }

    const branchStatuses = await Promise.all(branches.map((b) => getBranchStatus(b)));

    syncPaidInvoicesToTransactions();
    const profitPeriod = currentPeriod();
    const profitMap = new Map<number, { totalIncome: number; totalExpense: number }>();

    if (branches.length > 0) {
      const branchIds = branches.map((b) => b.id);
      const placeholders = branchIds.map(() => '?').join(', ');
      const profitRows = db
        .prepare(
          `SELECT ft.branch_id AS branch_id,
                  SUM(CASE WHEN ft.type = 'pemasukan' THEN ft.amount_idr ELSE 0 END) AS total_income,
                  SUM(CASE WHEN ft.type = 'pengeluaran' THEN ft.amount_idr ELSE 0 END) AS total_expense
           FROM finance_transactions ft
           LEFT JOIN customer_invoices ci ON ci.id = ft.invoice_id
           WHERE ft.branch_id IN (${placeholders})
             AND (
               (ft.invoice_id IS NOT NULL AND ci.period = ?)
               OR (ft.invoice_id IS NULL AND ft.transaction_date LIKE ?)
             )
           GROUP BY ft.branch_id`
        )
        .all(...branchIds, profitPeriod, `${profitPeriod}-%`) as Array<{
        branch_id: number;
        total_income: number;
        total_expense: number;
      }>;

      for (const row of profitRows) {
        profitMap.set(row.branch_id, {
          totalIncome: Number(row.total_income) || 0,
          totalExpense: Number(row.total_expense) || 0,
        });
      }
    }

    const branchProfits = branches.map((b) => {
      const stats = profitMap.get(b.id) || { totalIncome: 0, totalExpense: 0 };
      return {
        branchId: b.id,
        branchName: b.name,
        totalIncome: stats.totalIncome,
        totalExpense: stats.totalExpense,
        netProfit: stats.totalIncome - stats.totalExpense,
      };
    });

    res.json({
      branches: branchStatuses,
      logs,
      profitPeriod,
      branchProfits,
    });
  });

  // --- Branches (Cabang) ---

  app.get('/api/branches', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (user.role === 'admin') {
      const rows = db.prepare('SELECT * FROM branches ORDER BY id ASC').all() as DbBranch[];
      res.json({ branches: rows.map(sanitizeBranch) });
      return;
    }
    if (!user.branch_id) {
      res.json({ branches: [] });
      return;
    }
    const row = db.prepare('SELECT * FROM branches WHERE id = ?').get(user.branch_id) as
      | DbBranch
      | undefined;
    res.json({ branches: row ? [sanitizeBranch(row)] : [] });
  });

  app.post('/api/branches/test', requireAuth, requireAdmin, async (req, res) => {
    const { connection_mode, host, port, username, password } = req.body as {
      connection_mode?: ConnectionMode;
      host?: string;
      port?: number;
      username?: string;
      password?: string;
    };

    if (!connection_mode || !VALID_MODES.has(connection_mode) || !host) {
      res.status(400).json({ error: 'Host dan metode koneksi wajib diisi.' });
      return;
    }

    const tempBranch: DbBranch = {
      id: 0,
      name: 'Uji Koneksi',
      location: '-',
      connection_mode,
      host: host.trim(),
      port: Number(port) || 8728,
      username: (username || '').trim(),
      password: password || '',
      remote_url: '',
      created_at: nowIso(),
    };

    const status = await getBranchStatus(tempBranch);
    res.json(status);
  });

  app.post('/api/branches/seed-sandbox', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const result = seedSandboxEnvironment(req.authUser!);
    res.json(result);
  });

  app.post('/api/branches', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const { name, location, connection_mode, host, port, username, password, remote_url } =
      req.body as {
        name?: string;
        location?: string;
        connection_mode?: ConnectionMode;
        host?: string;
        port?: number;
        username?: string;
        password?: string;
        remote_url?: string;
      };

    if (!name?.trim() || !location?.trim() || !host?.trim()) {
      res.status(400).json({ error: 'Nama cabang, lokasi, dan host MikroTik wajib diisi.' });
      return;
    }
    const mode: ConnectionMode =
      connection_mode && VALID_MODES.has(connection_mode) ? connection_mode : 'api';

    if (mode !== 'sandbox' && !username?.trim()) {
      res.status(400).json({ error: 'Username API MikroTik wajib diisi.' });
      return;
    }

    let normalizedRemoteUrl = '';
    try {
      normalizedRemoteUrl = normalizeRemoteUrl(remote_url || '');
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Format alamat remote cabang tidak valid.',
      });
      return;
    }

    const defaultPort =
      mode === 'api-ssl'
        ? 8729
        : mode === 'rest-http'
          ? 80
          : mode === 'rest-https'
            ? 443
            : 8728;

    const resolvedPort = Number(port) > 0 ? Number(port) : defaultPort;

    const info = db
      .prepare(
        `INSERT INTO branches (name, location, connection_mode, host, port, username, password, remote_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        name.trim(),
        location.trim(),
        mode,
        host.trim(),
        resolvedPort,
        (username || 'sandbox').trim(),
        password || '',
        normalizedRemoteUrl,
        nowIso()
      );

    const newId = Number(info.lastInsertRowid);
    if (mode === 'sandbox') {
      const insertProf = db.prepare('INSERT INTO sandbox_profiles (branch_id, name) VALUES (?, ?)');
      for (const p of ['10Mbps-Rumahan', '20Mbps-Keluarga', '35Mbps-Bisnis', 'default']) {
        insertProf.run(newId, p);
      }
    }

    const created = db.prepare('SELECT * FROM branches WHERE id = ?').get(newId) as DbBranch;

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: newId,
      branchName: created.name,
      action: 'TAMBAH_CABANG',
      target: created.name,
      details: `Menambahkan cabang ${created.name} (${created.host}:${created.port} · ${created.connection_mode}${normalizedRemoteUrl ? ` · Remote: ${normalizedRemoteUrl}` : ''}).`,
    });

    res.status(201).json({ branch: sanitizeBranch(created) });
  });

  app.put('/api/branches/:id/remote-url', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(id) as DbBranch | undefined;
    if (!branch) {
      res.status(404).json({ error: 'Cabang tidak ditemukan.' });
      return;
    }

    const { remote_url } = req.body as { remote_url?: string };
    let normalizedRemoteUrl = '';
    try {
      normalizedRemoteUrl = normalizeRemoteUrl(remote_url || '');
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Format alamat remote cabang tidak valid.',
      });
      return;
    }

    db.prepare('UPDATE branches SET remote_url = ? WHERE id = ?').run(normalizedRemoteUrl, id);
    const updated = db.prepare('SELECT * FROM branches WHERE id = ?').get(id) as DbBranch;

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: branch.id,
      branchName: branch.name,
      action: 'ATUR_REMOTE_CABANG',
      target: branch.name,
      details: normalizedRemoteUrl
        ? `Mengatur alamat remote ONU cabang ${branch.name} menjadi ${normalizedRemoteUrl}.`
        : `Menghapus alamat remote ONU cabang ${branch.name}.`,
    });

    res.json({ branch: sanitizeBranch(updated) });
  });

  app.delete('/api/branches/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(id) as DbBranch | undefined;
    if (!branch) {
      res.status(404).json({ error: 'Cabang tidak ditemukan.' });
      return;
    }

    db.prepare('DELETE FROM branches WHERE id = ?').run(id);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: null,
      branchName: branch.name,
      action: 'HAPUS_CABANG',
      target: branch.name,
      details: `Menghapus cabang ${branch.name} (${branch.host}).`,
    });

    res.json({ ok: true });
  });

  // --- Pelanggan (PPPoE Secrets) ---

  app.get('/api/branches/:id/customers', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const data = await getBranchCustomers(branch);
    const allowedMap = getAllowedPackageMap(branch.id);
    const waMap = getBranchWhatsAppMap(branch.id);
    const allowedProfiles = data.profiles.filter((name) =>
      allowedMap.has(name) ? allowedMap.get(name)! : true
    );
    const customersWithContacts = data.customers.map((c) => ({
      ...c,
      whatsappNumber: waMap.get(c.name) || '',
    }));

    res.json({
      branch: sanitizeBranch(branch),
      ...data,
      customers: customersWithContacts,
      profiles: allowedProfiles,
    });
  });

  // --- Remote ONU Pelanggan (IP > Firewall > NAT comment=remot-onu) ---

  app.get('/api/branches/:id/onu-remote', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const data = await getBranchOnuRemoteData(branch);
    res.json({
      branch: sanitizeBranch(branch),
      ...data,
    });
  });

  app.post('/api/branches/:id/onu-remote', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const { ipAddress, customerName } = req.body as {
      ipAddress?: string;
      customerName?: string;
    };

    if (!ipAddress?.trim()) {
      res.status(400).json({ error: 'IP pelanggan yang akan di-remote wajib diisi.' });
      return;
    }

    try {
      const natRule = await setBranchOnuRemoteTarget(branch, ipAddress.trim());
      const targetLabel = customerName?.trim()
        ? `${customerName.trim()} (${natRule.toAddresses})`
        : natRule.toAddresses;

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: req.authUser!.role,
        branchId: branch.id,
        branchName: branch.name,
        action: 'REMOTE_ONU_PELANGGAN',
        target: targetLabel,
        details: `Mengubah action to-addresses NAT (komen: remot-onu) cabang ${branch.name} ke IP ${natRule.toAddresses}${customerName?.trim() ? ` untuk pelanggan "${customerName.trim()}"` : ''}.`,
      });

      res.json({
        ok: true,
        branch: sanitizeBranch(branch),
        natRule,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal memperbarui rule NAT remot-onu di MikroTik.',
      });
    }
  });

  app.post('/api/branches/:id/customers', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const { name, service, profile, wifiName, wifiPassword, whatsappNumber } = req.body as {
      name?: string;
      service?: string;
      profile?: string;
      wifiName?: string;
      wifiPassword?: string;
      whatsappNumber?: string;
    };

    if (!name?.trim() || !profile?.trim()) {
      res.status(400).json({ error: 'Nama user PPPoE dan profile wajib diisi.' });
      return;
    }

    if (!isPackageAllowed(branch.id, profile.trim())) {
      res.status(400).json({
        error: `Paket "${profile.trim()}" tidak diizinkan untuk digunakan pada cabang ini.`,
      });
      return;
    }

    // Sesuai catatan user: PASSWORD di buat fix menjadi Infinix1, service pppoe
    const fixedPassword = 'Infinix1';
    const fixedService = service?.trim() || 'pppoe';

    try {
      await addBranchCustomer(branch, {
        name: name.trim(),
        password: fixedPassword,
        service: fixedService,
        profile: profile.trim(),
        wifiName: (wifiName || '').trim(),
        wifiPassword: (wifiPassword || '').trim(),
      });

      const savedWa = whatsappNumber?.trim()
        ? setCustomerWhatsApp(branch.id, name.trim(), whatsappNumber)
        : '';

      const wifiNote = wifiName?.trim() ? `, WiFi: ${wifiName.trim()}` : '';
      const waNote = savedWa ? `, WA: ${savedWa}` : '';

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: req.authUser!.role,
        branchId: branch.id,
        branchName: branch.name,
        action: 'TAMBAH_PELANGGAN',
        target: name.trim(),
        details: `Menambah PPPoE secret "${name.trim()}" (service: ${fixedService}, profile: ${profile.trim()}, password: Infinix1${wifiNote}${waNote}).`,
      });

      res.status(201).json({ ok: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal menambah secret PPPoE ke MikroTik.',
      });
    }
  });

  app.put('/api/branches/:id/customers/:secretId', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const secretId = decodeURIComponent(req.params.secretId);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const { name, oldName, password, service, profile, wifiName, wifiPassword, whatsappNumber } =
      req.body as {
        name?: string;
        oldName?: string;
        password?: string;
        service?: string;
        profile?: string;
        wifiName?: string;
        wifiPassword?: string;
        whatsappNumber?: string;
      };

    if (!name?.trim() || !password?.trim() || !service?.trim() || !profile?.trim()) {
      res.status(400).json({ error: 'Keempat kolom (Name, Password, Service, Profile) wajib diisi.' });
      return;
    }

    if (!isPackageAllowed(branch.id, profile.trim())) {
      res.status(400).json({
        error: `Paket "${profile.trim()}" tidak diizinkan untuk digunakan. Pilih paket yang diizinkan.`,
      });
      return;
    }

    try {
      const { removedActiveCount } = await updateBranchCustomer(branch, secretId, {
        name: name.trim(),
        password: password.trim(),
        service: service.trim(),
        profile: profile.trim(),
        wifiName: (wifiName || '').trim(),
        wifiPassword: (wifiPassword || '').trim(),
      });

      if (whatsappNumber !== undefined) {
        setCustomerWhatsApp(branch.id, name.trim(), whatsappNumber, oldName);
      }

      const activeNote =
        removedActiveCount > 0
          ? ` (${removedActiveCount} active connection di-remove)`
          : '';
      const wifiNote = wifiName?.trim() ? `, WiFi: ${wifiName.trim()}` : '';

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: req.authUser!.role,
        branchId: branch.id,
        branchName: branch.name,
        action: 'EDIT_PELANGGAN',
        target: name.trim(),
        details: `Mengubah PPPoE secret "${name.trim()}" (service: ${service.trim()}, profile: ${profile.trim()}${wifiNote})${activeNote}.`,
      });

      res.json({ ok: true, removedActiveCount });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal mengubah secret PPPoE di MikroTik.',
      });
    }
  });

  app.put('/api/branches/:id/customers-whatsapp', requireAuth, (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const { customerName, whatsappNumber } = req.body as {
      customerName?: string;
      whatsappNumber?: string;
    };

    if (!customerName?.trim()) {
      res.status(400).json({ error: 'Nama pelanggan wajib diisi.' });
      return;
    }

    const saved = setCustomerWhatsApp(branch.id, customerName.trim(), whatsappNumber || '');

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'ATUR_WA_PELANGGAN',
      target: customerName.trim(),
      details: saved
        ? `Memperbarui nomor WhatsApp pelanggan "${customerName.trim()}" (${saved}).`
        : `Menghapus nomor WhatsApp pelanggan "${customerName.trim()}".`,
    });

    res.json({ ok: true, whatsappNumber: saved });
  });

  app.delete(
    '/api/branches/:id/customers/:secretId',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res) => {
      const branchId = Number(req.params.id);
      const secretId = decodeURIComponent(req.params.secretId);
      const branch = getBranchForUser(req, branchId);
      if (!branch) {
        res.status(404).json({ error: 'Cabang tidak ditemukan.' });
        return;
      }

      const targetName = (req.query.name as string) || secretId;

      try {
        await deleteBranchCustomer(branch, secretId);
        deleteCustomerContact(branch.id, targetName);

        recordAuditLog({
          userId: req.authUser!.id,
          username: req.authUser!.username,
          userFullName: req.authUser!.full_name,
          userRole: req.authUser!.role,
          branchId: branch.id,
          branchName: branch.name,
          action: 'HAPUS_PELANGGAN',
          target: targetName,
          details: `Menghapus PPPoE secret "${targetName}" dari cabang ${branch.name}.`,
        });

        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal menghapus secret PPPoE dari MikroTik.',
        });
      }
    }
  );

  // Sandbox connection state toggle for easy testing of active/inactive status
  app.post('/api/branches/:id/sandbox/toggle-active', requireAuth, (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch || branch.connection_mode !== 'sandbox') {
      res.status(400).json({ error: 'Fitur ini hanya berlaku untuk cabang mode Sandbox.' });
      return;
    }
    const { secretId } = req.body as { secretId?: string };
    const row = db
      .prepare('SELECT * FROM sandbox_secrets WHERE id = ? AND branch_id = ?')
      .get(Number(secretId), branchId) as { id: number; is_online: number } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Pelanggan tidak ditemukan.' });
      return;
    }
    const nextOnline = row.is_online === 1 ? 0 : 1;
    db.prepare(
      `UPDATE sandbox_secrets
       SET is_online = ?,
           active_address = CASE WHEN ? = 1 THEN COALESCE(active_address, '172.16.' || branch_id || '.' || (10 + (id % 200))) ELSE NULL END,
           uptime = CASE WHEN ? = 1 THEN COALESCE(uptime, '00:05:12') ELSE NULL END
       WHERE id = ?`
    ).run(nextOnline, nextOnline, nextOnline, row.id);
    res.json({ ok: true, is_online: nextOnline === 1 });
  });

  // --- Paket Internet (PPPoE Profiles) ---

  app.get('/api/branches/:id/packages', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const data = await getBranchProfiles(branch);
    const allowedMap = getAllowedPackageMap(branch.id);
    const packages = data.packages.map((pkg) => ({
      ...pkg,
      allowed: allowedMap.has(pkg.name) ? allowedMap.get(pkg.name)! : true,
    }));

    res.json({
      branch: sanitizeBranch(branch),
      ...data,
      packages,
    });
  });

  app.put(
    '/api/branches/:id/packages/allowed',
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      const branchId = Number(req.params.id);
      const branch = getBranchForUser(req, branchId);
      if (!branch) {
        res.status(404).json({ error: 'Cabang tidak ditemukan.' });
        return;
      }

      const body = req.body as {
        profileName?: string;
        allowed?: boolean;
        items?: Array<{ profileName: string; allowed: boolean }>;
      };

      const items: Array<{ profileName: string; allowed: boolean }> = Array.isArray(body.items)
        ? body.items
            .filter((i) => typeof i.profileName === 'string' && i.profileName.trim().length > 0)
            .map((i) => ({ profileName: i.profileName.trim(), allowed: Boolean(i.allowed) }))
        : body.profileName?.trim()
          ? [{ profileName: body.profileName.trim(), allowed: Boolean(body.allowed) }]
          : [];

      if (items.length === 0) {
        res.status(400).json({ error: 'Daftar pilihan paket wajib diisi.' });
        return;
      }

      setPackagesAllowed(branch.id, items);

      const summaryTarget =
        items.length === 1 ? items[0].profileName : `${items.length} paket internet`;
      const summaryDetail =
        items.length === 1
          ? `Mengatur paket "${items[0].profileName}" menjadi ${items[0].allowed ? 'boleh digunakan' : 'tidak diizinkan'}.`
          : `Memperbarui izin penggunaan untuk ${items.length} paket internet di cabang ${branch.name}.`;

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: req.authUser!.role,
        branchId: branch.id,
        branchName: branch.name,
        action: 'ATUR_PAKET_DIIZINKAN',
        target: summaryTarget,
        details: summaryDetail,
      });

      res.json({ ok: true });
    }
  );

  app.post('/api/branches/:id/packages', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(404).json({ error: 'Cabang tidak ditemukan.' });
      return;
    }

    const { name, localAddress, remoteAddress, rateLimit, dnsServer, onlyOne, parentQueue } = req.body as {
      name?: string;
      localAddress?: string;
      remoteAddress?: string;
      rateLimit?: string;
      dnsServer?: string;
      onlyOne?: string;
      parentQueue?: string;
    };

    if (!name?.trim()) {
      res.status(400).json({ error: 'Nama paket internet wajib diisi.' });
      return;
    }

    try {
      await addBranchProfile(branch, {
        name: name.trim(),
        localAddress: (localAddress || '').trim(),
        remoteAddress: (remoteAddress || '').trim(),
        rateLimit: (rateLimit || '').trim(),
        dnsServer: (dnsServer || '').trim(),
        onlyOne: (onlyOne || 'yes').trim(),
        parentQueue: (parentQueue || '').trim(),
      });

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: req.authUser!.role,
        branchId: branch.id,
        branchName: branch.name,
        action: 'TAMBAH_PAKET',
        target: name.trim(),
        details: `Menambah paket internet "${name.trim()}" (rate-limit: ${rateLimit?.trim() || 'unlimited'}).`,
      });

      res.status(201).json({ ok: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal menambah paket internet ke MikroTik.',
      });
    }
  });

  app.put(
    '/api/branches/:id/packages/:profileId',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res) => {
      const branchId = Number(req.params.id);
      const profileId = decodeURIComponent(req.params.profileId);
      const branch = getBranchForUser(req, branchId);
      if (!branch) {
        res.status(404).json({ error: 'Cabang tidak ditemukan.' });
        return;
      }

      const { name, localAddress, remoteAddress, rateLimit, dnsServer, onlyOne, parentQueue } = req.body as {
        name?: string;
        localAddress?: string;
        remoteAddress?: string;
        rateLimit?: string;
        dnsServer?: string;
        onlyOne?: string;
        parentQueue?: string;
      };

      if (!name?.trim()) {
        res.status(400).json({ error: 'Nama paket internet wajib diisi.' });
        return;
      }

      try {
        await updateBranchProfile(branch, profileId, {
          name: name.trim(),
          localAddress: (localAddress || '').trim(),
          remoteAddress: (remoteAddress || '').trim(),
          rateLimit: (rateLimit || '').trim(),
          dnsServer: (dnsServer || '').trim(),
          onlyOne: (onlyOne || 'default').trim(),
          parentQueue: (parentQueue || '').trim(),
        });

        recordAuditLog({
          userId: req.authUser!.id,
          username: req.authUser!.username,
          userFullName: req.authUser!.full_name,
          userRole: req.authUser!.role,
          branchId: branch.id,
          branchName: branch.name,
          action: 'EDIT_PAKET',
          target: name.trim(),
          details: `Mengubah paket internet "${name.trim()}" (rate-limit: ${rateLimit?.trim() || 'unlimited'}).`,
        });

        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal mengubah paket internet di MikroTik.',
        });
      }
    }
  );

  app.delete(
    '/api/branches/:id/packages/:profileId',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res) => {
      const branchId = Number(req.params.id);
      const profileId = decodeURIComponent(req.params.profileId);
      const branch = getBranchForUser(req, branchId);
      if (!branch) {
        res.status(404).json({ error: 'Cabang tidak ditemukan.' });
        return;
      }

      const targetName = (req.query.name as string) || profileId;

      try {
        await deleteBranchProfile(branch, profileId);

        recordAuditLog({
          userId: req.authUser!.id,
          username: req.authUser!.username,
          userFullName: req.authUser!.full_name,
          userRole: req.authUser!.role,
          branchId: branch.id,
          branchName: branch.name,
          action: 'HAPUS_PAKET',
          target: targetName,
          details: `Menghapus paket internet "${targetName}" dari cabang ${branch.name}.`,
        });

        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal menghapus paket internet dari MikroTik.',
        });
      }
    }
  );

  // --- Cek Jaringan & Ping ---

  app.get('/api/network-check', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    let branches: DbBranch[] = [];
    if (user.role === 'admin') {
      branches = db.prepare('SELECT * FROM branches ORDER BY id ASC').all() as DbBranch[];
    } else if (user.branch_id) {
      const b = db.prepare('SELECT * FROM branches WHERE id = ?').get(user.branch_id) as
        | DbBranch
        | undefined;
      if (b) branches = [b];
    }

    const statuses = await Promise.all(branches.map((b) => getBranchStatus(b)));
    res.json({ branches: statuses });
  });

  app.post('/api/branches/:id/ping', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const { target, count } = req.body as { target?: string; count?: number };
    if (!target?.trim()) {
      res.status(400).json({ error: 'Alamat tujuan ping (IP/domain) wajib diisi.' });
      return;
    }

    try {
      const result = await pingFromBranch(branch, target.trim(), Number(count) || 4);
      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: req.authUser!.role,
        branchId: branch.id,
        branchName: branch.name,
        action: 'CEK_PING',
        target: target.trim(),
        details: `Cek ping ke ${target.trim()} (${result.received}/${result.sent} diterima, avg ${result.avgRttMs ?? '-'} ms).`,
      });
      res.json({ result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal menjalankan ping pada MikroTik.',
      });
    }
  });

  // --- Link HTTP OLT per Cabang ---

  app.get('/api/olt-links', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (user.role === 'admin') {
      const rows = db
        .prepare(
          `SELECT o.*, b.name AS branch_name
           FROM olt_links o
           JOIN branches b ON b.id = o.branch_id
           ORDER BY b.id ASC, o.id ASC`
        )
        .all();
      res.json({ olts: rows });
      return;
    }

    if (!user.branch_id) {
      res.json({ olts: [] });
      return;
    }

    const rows = db
      .prepare(
        `SELECT o.*, b.name AS branch_name
         FROM olt_links o
         JOIN branches b ON b.id = o.branch_id
         WHERE o.branch_id = ?
         ORDER BY o.id ASC`
      )
      .all(user.branch_id);
    res.json({ olts: rows });
  });

  app.post('/api/olt-links', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const { branch_id, name, http_url, notes, login_username, login_password } = req.body as {
      branch_id?: number;
      name?: string;
      http_url?: string;
      notes?: string;
      login_username?: string;
      login_password?: string;
    };

    const branchId = Number(branch_id);
    if (!branchId) {
      res.status(400).json({ error: 'Cabang wajib dipilih.' });
      return;
    }
    const branch = db
      .prepare('SELECT id, name FROM branches WHERE id = ?')
      .get(branchId) as { id: number; name: string } | undefined;
    if (!branch) {
      res.status(404).json({ error: 'Cabang tidak ditemukan.' });
      return;
    }

    if (!name?.trim()) {
      res.status(400).json({ error: 'Nama OLT wajib diisi.' });
      return;
    }

    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeOltHttpUrl(http_url || '');
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Format link HTTP OLT tidak valid.',
      });
      return;
    }

    const now = nowIso();
    const result = db
      .prepare(
        `INSERT INTO olt_links (branch_id, name, http_url, notes, login_username, login_password, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        branch.id,
        name.trim(),
        normalizedUrl,
        (notes || '').trim(),
        (login_username || '').trim(),
        (login_password || '').trim(),
        now,
        now
      );

    const created = db
      .prepare(
        `SELECT o.*, b.name AS branch_name
         FROM olt_links o
         JOIN branches b ON b.id = o.branch_id
         WHERE o.id = ?`
      )
      .get(Number(result.lastInsertRowid));

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: branch.id,
      branchName: branch.name,
      action: 'TAMBAH_OLT',
      target: name.trim(),
      details: `Menambahkan link OLT ${name.trim()} (${normalizedUrl}) di ${branch.name}.`,
    });

    res.status(201).json({ olt: created });
  });

  app.put('/api/olt-links/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const oltId = Number(req.params.id);
    const existing = db
      .prepare('SELECT * FROM olt_links WHERE id = ?')
      .get(oltId) as
      | { id: number; branch_id: number; name: string; http_url: string; notes: string }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Data OLT tidak ditemukan.' });
      return;
    }

    const { branch_id, name, http_url, notes, login_username, login_password } = req.body as {
      branch_id?: number;
      name?: string;
      http_url?: string;
      notes?: string;
      login_username?: string;
      login_password?: string;
    };

    const branchId = Number(branch_id) || existing.branch_id;
    const branch = db
      .prepare('SELECT id, name FROM branches WHERE id = ?')
      .get(branchId) as { id: number; name: string } | undefined;
    if (!branch) {
      res.status(404).json({ error: 'Cabang tidak ditemukan.' });
      return;
    }

    if (!name?.trim()) {
      res.status(400).json({ error: 'Nama OLT wajib diisi.' });
      return;
    }

    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeOltHttpUrl(http_url || '');
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Format link HTTP OLT tidak valid.',
      });
      return;
    }

    db.prepare(
      `UPDATE olt_links
       SET branch_id = ?, name = ?, http_url = ?, notes = ?, login_username = ?, login_password = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      branch.id,
      name.trim(),
      normalizedUrl,
      (notes || '').trim(),
      (login_username || '').trim(),
      (login_password || '').trim(),
      nowIso(),
      oltId
    );

    const updated = db
      .prepare(
        `SELECT o.*, b.name AS branch_name
         FROM olt_links o
         JOIN branches b ON b.id = o.branch_id
         WHERE o.id = ?`
      )
      .get(oltId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: branch.id,
      branchName: branch.name,
      action: 'EDIT_OLT',
      target: name.trim(),
      details: `Memperbarui link OLT ${name.trim()} (${normalizedUrl}) di ${branch.name}.`,
    });

    res.json({ olt: updated });
  });

  app.delete('/api/olt-links/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const oltId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT o.id, o.branch_id, o.name, o.http_url, b.name AS branch_name
         FROM olt_links o
         JOIN branches b ON b.id = o.branch_id
         WHERE o.id = ?`
      )
      .get(oltId) as
      | { id: number; branch_id: number; name: string; http_url: string; branch_name: string }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Data OLT tidak ditemukan.' });
      return;
    }

    db.prepare('DELETE FROM olt_links WHERE id = ?').run(oltId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: existing.branch_id,
      branchName: existing.branch_name,
      action: 'HAPUS_OLT',
      target: existing.name,
      details: `Menghapus link OLT ${existing.name} (${existing.http_url}) dari ${existing.branch_name}.`,
    });

    res.json({ ok: true });
  });

  // --- Remote Starlink & Reboot per Cabang ---

  app.get('/api/starlink-remotes', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (user.role === 'admin') {
      const rows = db
        .prepare(
          `SELECT s.*, b.name AS branch_name
           FROM starlink_remotes s
           JOIN branches b ON b.id = s.branch_id
           ORDER BY b.id ASC, s.id ASC`
        )
        .all();
      res.json({ starlinks: rows });
      return;
    }

    if (!user.branch_id) {
      res.json({ starlinks: [] });
      return;
    }

    const rows = db
      .prepare(
        `SELECT s.*, b.name AS branch_name
         FROM starlink_remotes s
         JOIN branches b ON b.id = s.branch_id
         WHERE s.branch_id = ?
         ORDER BY s.id ASC`
      )
      .all(user.branch_id);
    res.json({ starlinks: rows });
  });

  app.get('/api/starlink-remotes/status', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    let rows: Array<{
      id: number;
      remote_url: string;
      last_reboot_at: string | null;
      created_at: string;
      branch_connection_mode: ConnectionMode;
    }> = [];

    if (user.role === 'admin') {
      rows = db
        .prepare(
          `SELECT s.id, s.remote_url, s.last_reboot_at, s.created_at,
                  b.connection_mode AS branch_connection_mode
           FROM starlink_remotes s
           JOIN branches b ON b.id = s.branch_id
           ORDER BY b.id ASC, s.id ASC`
        )
        .all() as typeof rows;
    } else if (user.branch_id) {
      rows = db
        .prepare(
          `SELECT s.id, s.remote_url, s.last_reboot_at, s.created_at,
                  b.connection_mode AS branch_connection_mode
           FROM starlink_remotes s
           JOIN branches b ON b.id = s.branch_id
           WHERE s.branch_id = ?
           ORDER BY s.id ASC`
        )
        .all(user.branch_id) as typeof rows;
    }

    const statuses = await Promise.all(
      rows.map((row) =>
        getStarlinkStatusViaRemote(
          row.id,
          row.remote_url,
          row.branch_connection_mode === 'sandbox',
          { lastRebootAt: row.last_reboot_at, createdAt: row.created_at }
        )
      )
    );

    res.json({ statuses });
  });

  app.post('/api/starlink-remotes', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const { branch_id, name, remote_url, local_ip, notes } = req.body as {
      branch_id?: number;
      name?: string;
      remote_url?: string;
      local_ip?: string;
      notes?: string;
    };

    const branchId = Number(branch_id);
    if (!branchId) {
      res.status(400).json({ error: 'Cabang wajib dipilih.' });
      return;
    }
    const branch = db
      .prepare('SELECT id, name FROM branches WHERE id = ?')
      .get(branchId) as { id: number; name: string } | undefined;
    if (!branch) {
      res.status(404).json({ error: 'Cabang tidak ditemukan.' });
      return;
    }

    if (!name?.trim()) {
      res.status(400).json({ error: 'Nama perangkat Starlink wajib diisi.' });
      return;
    }

    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeStarlinkRemoteUrl(remote_url || '');
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Format alamat remote Starlink tidak valid.',
      });
      return;
    }

    const cleanLocalIp = (local_ip || '192.168.100.1').trim() || '192.168.100.1';
    const now = nowIso();
    const result = db
      .prepare(
        `INSERT INTO starlink_remotes (branch_id, name, remote_url, local_ip, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(branch.id, name.trim(), normalizedUrl, cleanLocalIp, (notes || '').trim(), now, now);

    const created = db
      .prepare(
        `SELECT s.*, b.name AS branch_name
         FROM starlink_remotes s
         JOIN branches b ON b.id = s.branch_id
         WHERE s.id = ?`
      )
      .get(Number(result.lastInsertRowid));

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: branch.id,
      branchName: branch.name,
      action: 'TAMBAH_STARLINK',
      target: name.trim(),
      details: `Menambahkan remote Starlink ${name.trim()} (${normalizedUrl} -> ${cleanLocalIp}) di ${branch.name}.`,
    });

    res.status(201).json({ starlink: created });
  });

  app.put('/api/starlink-remotes/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const starlinkId = Number(req.params.id);
    const existing = db
      .prepare('SELECT * FROM starlink_remotes WHERE id = ?')
      .get(starlinkId) as
      | { id: number; branch_id: number; name: string; remote_url: string; local_ip: string; notes: string }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Data remote Starlink tidak ditemukan.' });
      return;
    }

    const { branch_id, name, remote_url, local_ip, notes } = req.body as {
      branch_id?: number;
      name?: string;
      remote_url?: string;
      local_ip?: string;
      notes?: string;
    };

    const branchId = Number(branch_id) || existing.branch_id;
    const branch = db
      .prepare('SELECT id, name FROM branches WHERE id = ?')
      .get(branchId) as { id: number; name: string } | undefined;
    if (!branch) {
      res.status(404).json({ error: 'Cabang tidak ditemukan.' });
      return;
    }

    if (!name?.trim()) {
      res.status(400).json({ error: 'Nama perangkat Starlink wajib diisi.' });
      return;
    }

    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeStarlinkRemoteUrl(remote_url || '');
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Format alamat remote Starlink tidak valid.',
      });
      return;
    }

    const cleanLocalIp = (local_ip || '192.168.100.1').trim() || '192.168.100.1';

    db.prepare(
      `UPDATE starlink_remotes
       SET branch_id = ?, name = ?, remote_url = ?, local_ip = ?, notes = ?, updated_at = ?
       WHERE id = ?`
    ).run(branch.id, name.trim(), normalizedUrl, cleanLocalIp, (notes || '').trim(), nowIso(), starlinkId);

    const updated = db
      .prepare(
        `SELECT s.*, b.name AS branch_name
         FROM starlink_remotes s
         JOIN branches b ON b.id = s.branch_id
         WHERE s.id = ?`
      )
      .get(starlinkId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: branch.id,
      branchName: branch.name,
      action: 'EDIT_STARLINK',
      target: name.trim(),
      details: `Memperbarui remote Starlink ${name.trim()} (${normalizedUrl} -> ${cleanLocalIp}) di ${branch.name}.`,
    });

    res.json({ starlink: updated });
  });

  app.delete('/api/starlink-remotes/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const starlinkId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT s.id, s.branch_id, s.name, s.remote_url, b.name AS branch_name
         FROM starlink_remotes s
         JOIN branches b ON b.id = s.branch_id
         WHERE s.id = ?`
      )
      .get(starlinkId) as
      | { id: number; branch_id: number; name: string; remote_url: string; branch_name: string }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Data remote Starlink tidak ditemukan.' });
      return;
    }

    db.prepare('DELETE FROM starlink_remotes WHERE id = ?').run(starlinkId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: existing.branch_id,
      branchName: existing.branch_name,
      action: 'HAPUS_STARLINK',
      target: existing.name,
      details: `Menghapus remote Starlink ${existing.name} (${existing.remote_url}) dari ${existing.branch_name}.`,
    });

    res.json({ ok: true });
  });

  app.post('/api/starlink-remotes/:id/reboot', requireAuth, async (req: AuthedRequest, res) => {
    const starlinkId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT s.*, b.name AS branch_name, b.connection_mode AS branch_connection_mode
         FROM starlink_remotes s
         JOIN branches b ON b.id = s.branch_id
         WHERE s.id = ?`
      )
      .get(starlinkId) as
      | {
          id: number;
          branch_id: number;
          name: string;
          remote_url: string;
          local_ip: string;
          branch_name: string;
          branch_connection_mode: ConnectionMode;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Data remote Starlink tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, existing.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Akses cabang ditolak.' });
      return;
    }

    try {
      const result = await rebootStarlinkViaRemote(
        existing.remote_url,
        existing.branch_connection_mode === 'sandbox'
      );
      const now = nowIso();
      db.prepare(
        `UPDATE starlink_remotes
         SET last_reboot_at = ?, last_reboot_by = ?, updated_at = ?
         WHERE id = ?`
      ).run(now, req.authUser!.full_name, now, starlinkId);

      const updated = db
        .prepare(
          `SELECT s.*, b.name AS branch_name
           FROM starlink_remotes s
           JOIN branches b ON b.id = s.branch_id
           WHERE s.id = ?`
        )
        .get(starlinkId);

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: req.authUser!.role,
        branchId: existing.branch_id,
        branchName: existing.branch_name,
        action: 'REBOOT_STARLINK',
        target: existing.name,
        details: `Mengirim perintah reboot Starlink "${existing.name}" melalui remote ${existing.remote_url} (IP lokal ${existing.local_ip}).`,
      });

      res.json({
        ok: true,
        message: result.message,
        starlink: updated,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal mengirim perintah reboot Starlink.',
      });
    }
  });

  app.post('/api/starlink-remotes/:id/test', requireAuth, async (req: AuthedRequest, res) => {
    const starlinkId = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT s.*, b.name AS branch_name, b.connection_mode AS branch_connection_mode
         FROM starlink_remotes s
         JOIN branches b ON b.id = s.branch_id
         WHERE s.id = ?`
      )
      .get(starlinkId) as
      | {
          id: number;
          branch_id: number;
          name: string;
          remote_url: string;
          local_ip: string;
          last_reboot_at: string | null;
          created_at: string;
          branch_name: string;
          branch_connection_mode: ConnectionMode;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Data remote Starlink tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, existing.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Akses cabang ditolak.' });
      return;
    }

    try {
      const result = await testStarlinkViaRemote(
        existing.remote_url,
        existing.branch_connection_mode === 'sandbox',
        { lastRebootAt: existing.last_reboot_at, createdAt: existing.created_at }
      );
      res.json({
        ok: true,
        ...result,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal menguji koneksi remote Starlink.',
      });
    }
  });

  // --- Akun Staf (Admin Only) ---

  app.get('/api/staff', requireAuth, requireAdmin, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.role, u.branch_id, u.is_active, u.created_at, u.updated_at,
                b.name AS branch_name
         FROM users u
         LEFT JOIN branches b ON b.id = u.branch_id
         WHERE u.role = 'staff'
         ORDER BY u.id DESC`
      )
      .all();
    res.json({ staff: rows });
  });

  app.post('/api/staff', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const { username, password, full_name, branch_id, is_active } = req.body as {
      username?: string;
      password?: string;
      full_name?: string;
      branch_id?: number | null;
      is_active?: boolean;
    };

    if (!username?.trim() || !password?.trim() || !full_name?.trim() || !branch_id) {
      res.status(400).json({ error: 'Nama lengkap, username, password, dan cabang staf wajib diisi.' });
      return;
    }

    const branch = db.prepare('SELECT id, name FROM branches WHERE id = ?').get(Number(branch_id)) as
      | { id: number; name: string }
      | undefined;
    if (!branch) {
      res.status(400).json({ error: 'Cabang yang dipilih tidak ditemukan.' });
      return;
    }

    const existing = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(username.trim());
    if (existing) {
      res.status(409).json({ error: `Username "${username.trim()}" sudah digunakan.` });
      return;
    }

    const now = nowIso();
    const info = db
      .prepare(
        `INSERT INTO users (username, password_hash, full_name, role, branch_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'staff', ?, ?, ?, ?)`
      )
      .run(
        username.trim(),
        hashPassword(password),
        full_name.trim(),
        branch.id,
        is_active === false ? 0 : 1,
        now,
        now
      );

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: branch.id,
      branchName: branch.name,
      action: 'BUAT_STAF',
      target: username.trim(),
      details: `Membuat akun staf "${full_name.trim()}" (${username.trim()}) untuk cabang ${branch.name}.`,
    });

    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  app.put('/api/staff/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const staffId = Number(req.params.id);
    const existing = db
      .prepare("SELECT * FROM users WHERE id = ? AND role = 'staff'")
      .get(staffId) as DbUser | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Akun staf tidak ditemukan.' });
      return;
    }

    const { username, password, full_name, branch_id, is_active } = req.body as {
      username?: string;
      password?: string;
      full_name?: string;
      branch_id?: number | null;
      is_active?: boolean;
    };

    if (!username?.trim() || !full_name?.trim() || !branch_id) {
      res.status(400).json({ error: 'Nama lengkap, username, dan cabang staf wajib diisi.' });
      return;
    }

    const branch = db.prepare('SELECT id, name FROM branches WHERE id = ?').get(Number(branch_id)) as
      | { id: number; name: string }
      | undefined;
    if (!branch) {
      res.status(400).json({ error: 'Cabang yang dipilih tidak ditemukan.' });
      return;
    }

    const dup = db
      .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
      .get(username.trim(), staffId);
    if (dup) {
      res.status(409).json({ error: `Username "${username.trim()}" sudah digunakan akun lain.` });
      return;
    }

    const nextHash = password?.trim() ? hashPassword(password) : existing.password_hash;
    const nextActive = is_active === undefined ? existing.is_active : is_active ? 1 : 0;

    db.prepare(
      `UPDATE users SET username = ?, password_hash = ?, full_name = ?, branch_id = ?, is_active = ?, updated_at = ? WHERE id = ?`
    ).run(username.trim(), nextHash, full_name.trim(), branch.id, nextActive, nowIso(), staffId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: branch.id,
      branchName: branch.name,
      action: 'EDIT_STAF',
      target: username.trim(),
      details: `Memperbarui akun staf "${full_name.trim()}" (${username.trim()}) · Cabang ${branch.name} · ${nextActive === 1 ? 'Aktif' : 'Nonaktif'}.`,
    });

    res.json({ ok: true });
  });

  // --- Akun Admin (Admin Only) ---

  app.put('/api/account/admin', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const adminId = req.authUser!.id;
    const current = db.prepare('SELECT * FROM users WHERE id = ?').get(adminId) as DbUser | undefined;
    if (!current) {
      res.status(404).json({ error: 'Akun admin tidak ditemukan.' });
      return;
    }

    const { username, full_name, current_password, new_password } = req.body as {
      username?: string;
      full_name?: string;
      current_password?: string;
      new_password?: string;
    };

    if (!username?.trim() || !full_name?.trim()) {
      res.status(400).json({ error: 'Nama lengkap dan username wajib diisi.' });
      return;
    }

    const dup = db
      .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
      .get(username.trim(), adminId);
    if (dup) {
      res.status(409).json({ error: `Username "${username.trim()}" sudah digunakan.` });
      return;
    }

    let nextHash = current.password_hash;
    if (new_password && new_password.trim().length > 0) {
      if (!current_password || !verifyPassword(current_password, current.password_hash)) {
        res.status(400).json({ error: 'Password saat ini tidak cocok.' });
        return;
      }
      if (new_password.trim().length < 5) {
        res.status(400).json({ error: 'Password baru minimal 5 karakter.' });
        return;
      }
      nextHash = hashPassword(new_password.trim());
    }

    db.prepare('UPDATE users SET username = ?, full_name = ?, password_hash = ?, updated_at = ? WHERE id = ?').run(
      username.trim(),
      full_name.trim(),
      nextHash,
      nowIso(),
      adminId
    );

    const updatedUser = loadUserById(adminId);

    recordAuditLog({
      userId: adminId,
      username: username.trim(),
      userFullName: full_name.trim(),
      userRole: 'admin',
      branchId: null,
      branchName: null,
      action: 'EDIT_ADMIN',
      target: username.trim(),
      details: `Memperbarui profil akun administrator (${username.trim()}).`,
    });

    res.json({ user: updatedUser });
  });

  // --- Keuangan (Tagihan, Tarif Paket, & Arus Kas) ---

  app.get('/api/finance/summary', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rawPeriod = typeof req.query.period === 'string' ? req.query.period.trim() : '';
    const isAllPeriods = rawPeriod === 'all';
    const periodParam = isAllPeriods
      ? 'all'
      : /^\d{4}-\d{2}$/.test(rawPeriod)
        ? rawPeriod
        : currentPeriod();

    const branchParam =
      typeof req.query.branchId === 'string' && req.query.branchId !== '' && req.query.branchId !== 'all'
        ? Number(req.query.branchId)
        : null;

    let accessibleBranchIds: number[] = [];
    if (user.role === 'admin') {
      if (branchParam && !Number.isNaN(branchParam)) {
        const exists = db.prepare('SELECT id FROM branches WHERE id = ?').get(branchParam) as
          | { id: number }
          | undefined;
        accessibleBranchIds = exists ? [exists.id] : [];
      } else {
        const rows = db.prepare('SELECT id FROM branches ORDER BY id ASC').all() as Array<{ id: number }>;
        accessibleBranchIds = rows.map((r) => r.id);
      }
    } else {
      accessibleBranchIds = user.branch_id ? [user.branch_id] : [];
    }

    const baseAutomationSettings = getBillingSettings();
    const branchAutomationSettings = getAllBranchBillingSettings(
      user.role === 'staff' ? user.branch_id : null
    );
    const automationSettings =
      accessibleBranchIds.length === 1
        ? {
            ...baseAutomationSettings,
            ...getBranchBillingSettings(accessibleBranchIds[0]),
          }
        : baseAutomationSettings;

    if (accessibleBranchIds.length === 0) {
      res.json({
        period: periodParam,
        automationSettings,
        branchAutomationSettings,
        summary: {
          totalPaidInvoices: 0,
          totalOtherIncome: 0,
          totalIncome: 0,
          totalExpense: 0,
          netProfit: 0,
          unpaidAmount: 0,
          paidCount: 0,
          unpaidCount: 0,
        },
        invoices: [],
        transactions: [],
        monthlyTrend: [],
      });
      return;
    }

    syncPaidInvoicesToTransactions();

    const placeholders = accessibleBranchIds.map(() => '?').join(',');

    type InvoiceRow = {
      id: number;
      branch_id: number;
      branch_name: string;
      customer_name: string;
      profile_name: string;
      period: string;
      amount_idr: number;
      status: 'belum_bayar' | 'lunas';
      payment_method: string | null;
      paid_at: string | null;
      paid_by_name: string | null;
      notes: string;
      is_isolated: number;
      whatsapp_number: string;
      created_at: string;
      updated_at: string;
    };

    const invoices = (
      isAllPeriods
        ? db
            .prepare(
              `SELECT ci.*, b.name AS branch_name, COALESCE(cbp.is_isolated, 0) AS is_isolated,
                      COALESCE(cc.whatsapp_number, '') AS whatsapp_number
               FROM customer_invoices ci
               JOIN branches b ON b.id = ci.branch_id
               LEFT JOIN customer_billing_profiles cbp
                 ON cbp.branch_id = ci.branch_id AND cbp.customer_name = ci.customer_name
               LEFT JOIN customer_contacts cc
                 ON cc.branch_id = ci.branch_id AND cc.customer_name = ci.customer_name
               WHERE ci.branch_id IN (${placeholders})
               ORDER BY ci.period DESC, CASE WHEN ci.status = 'belum_bayar' THEN 0 ELSE 1 END, ci.customer_name ASC`
            )
            .all(...accessibleBranchIds)
        : db
            .prepare(
              `SELECT ci.*, b.name AS branch_name, COALESCE(cbp.is_isolated, 0) AS is_isolated,
                      COALESCE(cc.whatsapp_number, '') AS whatsapp_number
               FROM customer_invoices ci
               JOIN branches b ON b.id = ci.branch_id
               LEFT JOIN customer_billing_profiles cbp
                 ON cbp.branch_id = ci.branch_id AND cbp.customer_name = ci.customer_name
               LEFT JOIN customer_contacts cc
                 ON cc.branch_id = ci.branch_id AND cc.customer_name = ci.customer_name
               WHERE ci.period = ? AND ci.branch_id IN (${placeholders})
               ORDER BY CASE WHEN ci.status = 'belum_bayar' THEN 0 ELSE 1 END, ci.customer_name ASC`
            )
            .all(periodParam, ...accessibleBranchIds)
    ) as InvoiceRow[];

    type TransactionRow = {
      id: number;
      branch_id: number;
      branch_name: string;
      type: 'pemasukan' | 'pengeluaran';
      category: string;
      description: string;
      amount_idr: number;
      transaction_date: string;
      payment_method: string;
      invoice_id: number | null;
      created_by_id: number | null;
      created_by_name: string;
      created_at: string;
    };

    const transactions = (
      isAllPeriods
        ? db
            .prepare(
              `SELECT ft.*, b.name AS branch_name
               FROM finance_transactions ft
               JOIN branches b ON b.id = ft.branch_id
               WHERE ft.branch_id IN (${placeholders})
               ORDER BY ft.transaction_date DESC, ft.id DESC`
            )
            .all(...accessibleBranchIds)
        : db
            .prepare(
              `SELECT ft.*, b.name AS branch_name
               FROM finance_transactions ft
               JOIN branches b ON b.id = ft.branch_id
               LEFT JOIN customer_invoices ci ON ci.id = ft.invoice_id
               WHERE ft.branch_id IN (${placeholders})
                 AND (
                   (ft.invoice_id IS NOT NULL AND ci.period = ?)
                   OR (ft.invoice_id IS NULL AND ft.transaction_date LIKE ?)
                 )
               ORDER BY ft.transaction_date DESC, ft.id DESC`
            )
            .all(...accessibleBranchIds, periodParam, `${periodParam}-%`)
    ) as TransactionRow[];

    // Hitung perkembangan bulanan untuk seluruh periode cabang terpilih
    const invoiceStatsRows = db
      .prepare(
        `SELECT ci.period AS period,
                SUM(CASE WHEN ci.status = 'lunas' THEN 1 ELSE 0 END) AS paid_count,
                SUM(CASE WHEN ci.status = 'belum_bayar' THEN 1 ELSE 0 END) AS unpaid_count,
                SUM(CASE WHEN ci.status = 'belum_bayar' THEN ci.amount_idr ELSE 0 END) AS unpaid_amount
         FROM customer_invoices ci
         WHERE ci.branch_id IN (${placeholders})
         GROUP BY ci.period`
      )
      .all(...accessibleBranchIds) as Array<{
      period: string;
      paid_count: number;
      unpaid_count: number;
      unpaid_amount: number;
    }>;

    const txStatsRows = db
      .prepare(
        `SELECT CASE
                  WHEN ft.invoice_id IS NOT NULL AND ci.period IS NOT NULL THEN ci.period
                  ELSE substr(ft.transaction_date, 1, 7)
                END AS effective_period,
                SUM(CASE WHEN ft.type = 'pemasukan' AND ft.invoice_id IS NOT NULL THEN ft.amount_idr ELSE 0 END) AS paid_invoices_amount,
                SUM(CASE WHEN ft.type = 'pemasukan' AND ft.invoice_id IS NULL THEN ft.amount_idr ELSE 0 END) AS other_income_amount,
                SUM(CASE WHEN ft.type = 'pengeluaran' THEN ft.amount_idr ELSE 0 END) AS total_expense
         FROM finance_transactions ft
         LEFT JOIN customer_invoices ci ON ci.id = ft.invoice_id
         WHERE ft.branch_id IN (${placeholders})
         GROUP BY effective_period`
      )
      .all(...accessibleBranchIds) as Array<{
      effective_period: string;
      paid_invoices_amount: number;
      other_income_amount: number;
      total_expense: number;
    }>;

    const trendMap = new Map<
      string,
      {
        period: string;
        paidInvoicesAmount: number;
        otherIncomeAmount: number;
        totalIncome: number;
        totalExpense: number;
        netProfit: number;
        paidCount: number;
        unpaidCount: number;
        unpaidAmount: number;
      }
    >();

    for (const row of invoiceStatsRows) {
      if (!/^\d{4}-\d{2}$/.test(row.period)) continue;
      const existing = trendMap.get(row.period) || {
        period: row.period,
        paidInvoicesAmount: 0,
        otherIncomeAmount: 0,
        totalIncome: 0,
        totalExpense: 0,
        netProfit: 0,
        paidCount: 0,
        unpaidCount: 0,
        unpaidAmount: 0,
      };
      existing.paidCount += Number(row.paid_count) || 0;
      existing.unpaidCount += Number(row.unpaid_count) || 0;
      existing.unpaidAmount += Number(row.unpaid_amount) || 0;
      trendMap.set(row.period, existing);
    }

    for (const row of txStatsRows) {
      const p = row.effective_period;
      if (!/^\d{4}-\d{2}$/.test(p)) continue;
      const existing = trendMap.get(p) || {
        period: p,
        paidInvoicesAmount: 0,
        otherIncomeAmount: 0,
        totalIncome: 0,
        totalExpense: 0,
        netProfit: 0,
        paidCount: 0,
        unpaidCount: 0,
        unpaidAmount: 0,
      };
      existing.paidInvoicesAmount += Number(row.paid_invoices_amount) || 0;
      existing.otherIncomeAmount += Number(row.other_income_amount) || 0;
      existing.totalIncome = existing.paidInvoicesAmount + existing.otherIncomeAmount;
      existing.totalExpense += Number(row.total_expense) || 0;
      existing.netProfit = existing.totalIncome - existing.totalExpense;
      trendMap.set(p, existing);
    }

    const monthlyTrend = Array.from(trendMap.values()).sort((a, b) =>
      a.period.localeCompare(b.period)
    );

    let totalPaidInvoices = 0;
    let totalOtherIncome = 0;
    let totalExpense = 0;
    let unpaidAmount = 0;
    let paidCount = 0;
    let unpaidCount = 0;

    for (const inv of invoices) {
      if (inv.status === 'lunas') {
        paidCount += 1;
      } else {
        unpaidCount += 1;
        unpaidAmount += inv.amount_idr;
      }
    }

    for (const tx of transactions) {
      if (tx.type === 'pemasukan') {
        if (tx.invoice_id) {
          totalPaidInvoices += tx.amount_idr;
        } else {
          totalOtherIncome += tx.amount_idr;
        }
      } else {
        totalExpense += tx.amount_idr;
      }
    }

    const totalIncome = totalPaidInvoices + totalOtherIncome;
    const netProfit = totalIncome - totalExpense;

    res.json({
      period: periodParam,
      automationSettings,
      branchAutomationSettings,
      summary: {
        totalPaidInvoices,
        totalOtherIncome,
        totalIncome,
        totalExpense,
        netProfit,
        unpaidAmount,
        paidCount,
        unpaidCount,
      },
      invoices,
      transactions,
      monthlyTrend,
    });
  });

  app.get('/api/branches/:id/finance/tariffs', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const profileData = await getBranchProfiles(branch);
    const priceMap = getPackagePriceMap(branch.id);

    const seen = new Set<string>();
    const tariffs = profileData.packages.map((pkg) => {
      seen.add(pkg.name);
      return {
        profileName: pkg.name,
        rateLimit: pkg.rateLimit,
        isDefault: pkg.isDefault,
        priceIdr: priceMap.get(pkg.name) ?? 0,
      };
    });

    for (const [profileName, priceIdr] of priceMap.entries()) {
      if (!seen.has(profileName)) {
        tariffs.push({
          profileName,
          rateLimit: '',
          isDefault: false,
          priceIdr,
        });
      }
    }

    res.json({
      branch: sanitizeBranch(branch),
      online: profileData.online,
      error: profileData.error,
      tariffs,
    });
  });

  app.put(
    '/api/branches/:id/finance/tariffs',
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      const branchId = Number(req.params.id);
      const branch = getBranchForUser(req, branchId);
      if (!branch) {
        res.status(404).json({ error: 'Cabang tidak ditemukan.' });
        return;
      }

      const { items } = req.body as {
        items?: Array<{ profileName: string; priceIdr: number }>;
      };

      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Daftar tarif paket wajib diisi.' });
        return;
      }

      const validItems = items
        .filter((i) => typeof i.profileName === 'string' && i.profileName.trim().length > 0)
        .map((i) => ({
          profileName: i.profileName.trim(),
          priceIdr: Math.max(0, Math.round(Number(i.priceIdr) || 0)),
        }));

      setPackagePrices(branch.id, validItems);

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: 'admin',
        branchId: branch.id,
        branchName: branch.name,
        action: 'ATUR_TARIF_PAKET',
        target: `${validItems.length} paket`,
        details: `Memperbarui tarif bulanan untuk ${validItems.length} paket internet pada cabang ${branch.name}.`,
      });

      res.json({ ok: true });
    }
  );

  app.post('/api/branches/:id/finance/invoices/generate', requireAuth, async (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const { period } = req.body as { period?: string };
    const resolvedPeriod =
      typeof period === 'string' && /^\d{4}-\d{2}$/.test(period) ? period : currentPeriod();

    try {
      const { createdCount, skippedCount } = await generateInvoicesForBranch(
        branch,
        resolvedPeriod,
        {
          userId: req.authUser!.id,
          username: req.authUser!.username,
          userFullName: req.authUser!.full_name,
          userRole: req.authUser!.role,
        }
      );

      res.json({ ok: true, createdCount, skippedCount, period: resolvedPeriod });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal membuat tagihan otomatis.',
      });
    }
  });

  app.post('/api/branches/:id/finance/invoices', requireAuth, (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const { customerName, profileName, period, amountIdr, notes } = req.body as {
      customerName?: string;
      profileName?: string;
      period?: string;
      amountIdr?: number;
      notes?: string;
    };

    if (!customerName?.trim() || !profileName?.trim()) {
      res.status(400).json({ error: 'Nama pelanggan dan paket wajib diisi.' });
      return;
    }

    const resolvedPeriod =
      typeof period === 'string' && /^\d{4}-\d{2}$/.test(period) ? period : currentPeriod();
    const cleanAmount = Math.max(0, Math.round(Number(amountIdr) || 0));

    const existing = db
      .prepare('SELECT id FROM customer_invoices WHERE branch_id = ? AND customer_name = ? AND period = ?')
      .get(branch.id, customerName.trim(), resolvedPeriod);
    if (existing) {
      res.status(409).json({
        error: `Tagihan untuk "${customerName.trim()}" pada periode ${resolvedPeriod} sudah ada.`,
      });
      return;
    }

    const now = nowIso();
    const info = db
      .prepare(
        `INSERT INTO customer_invoices
          (branch_id, customer_name, profile_name, period, amount_idr, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'belum_bayar', ?, ?, ?)`
      )
      .run(
        branch.id,
        customerName.trim(),
        profileName.trim(),
        resolvedPeriod,
        cleanAmount,
        (notes || '').trim(),
        now,
        now
      );

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'BUAT_TAGIHAN',
      target: customerName.trim(),
      details: `Membuat tagihan manual "${customerName.trim()}" (${profileName.trim()}) periode ${resolvedPeriod} sebesar Rp ${cleanAmount.toLocaleString('id-ID')}.`,
    });

    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  app.put('/api/finance/invoices/:invoiceId/pay', requireAuth, async (req: AuthedRequest, res) => {
    const invoiceId = Number(req.params.invoiceId);
    const invoice = db
      .prepare(
        `SELECT ci.*, b.name AS branch_name
         FROM customer_invoices ci
         JOIN branches b ON b.id = ci.branch_id
         WHERE ci.id = ?`
      )
      .get(invoiceId) as
      | {
          id: number;
          branch_id: number;
          branch_name: string;
          customer_name: string;
          profile_name: string;
          period: string;
          amount_idr: number;
          status: 'belum_bayar' | 'lunas';
        }
      | undefined;

    if (!invoice) {
      res.status(404).json({ error: 'Tagihan tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, invoice.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Akses cabang ditolak.' });
      return;
    }

    const { paymentMethod, paidDate, amountIdr, notes } = req.body as {
      paymentMethod?: string;
      paidDate?: string;
      amountIdr?: number;
      notes?: string;
    };

    const resolvedMethod = paymentMethod?.trim() || 'Tunai';
    const resolvedDate =
      typeof paidDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(paidDate)
        ? paidDate
        : nowIso().slice(0, 10);
    const resolvedAmount =
      amountIdr !== undefined && !Number.isNaN(Number(amountIdr))
        ? Math.max(0, Math.round(Number(amountIdr)))
        : invoice.amount_idr;
    const now = nowIso();

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE customer_invoices
         SET status = 'lunas', amount_idr = ?, payment_method = ?, paid_at = ?, paid_by_name = ?, notes = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        resolvedAmount,
        resolvedMethod,
        `${resolvedDate}T12:00:00.000Z`,
        req.authUser!.full_name,
        (notes || '').trim(),
        now,
        invoice.id
      );

      db.prepare('DELETE FROM finance_transactions WHERE invoice_id = ?').run(invoice.id);
      db.prepare(
        `INSERT INTO finance_transactions
          (branch_id, type, category, description, amount_idr, transaction_date, payment_method, invoice_id, created_by_id, created_by_name, created_at)
         VALUES (?, 'pemasukan', 'Iuran Bulanan PPPoE', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        invoice.branch_id,
        `Pembayaran ${invoice.customer_name} (${invoice.profile_name} · ${invoice.period})`,
        resolvedAmount,
        resolvedDate,
        resolvedMethod,
        invoice.id,
        req.authUser!.id,
        req.authUser!.full_name,
        now
      );
    });
    tx();

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: invoice.branch_id,
      branchName: invoice.branch_name,
      action: 'BAYAR_TAGIHAN',
      target: invoice.customer_name,
      details: `Mencatat pembayaran lunas "${invoice.customer_name}" periode ${invoice.period} sebesar Rp ${resolvedAmount.toLocaleString('id-ID')} (${resolvedMethod}).`,
    });

    const restoreResult = await restoreCustomerProfileIfEligible(
      branch,
      invoice.customer_name,
      invoice.profile_name,
      {
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: req.authUser!.role,
      }
    );

    res.json({
      ok: true,
      restored: restoreResult.restored,
      restoredProfile: restoreResult.restoredProfile,
      restoreWarning: restoreResult.warning,
    });
  });

  app.put(
    '/api/finance/invoices/:invoiceId/unpay',
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      const invoiceId = Number(req.params.invoiceId);
      const invoice = db
        .prepare(
          `SELECT ci.*, b.name AS branch_name
           FROM customer_invoices ci
           JOIN branches b ON b.id = ci.branch_id
           WHERE ci.id = ?`
        )
        .get(invoiceId) as
        | {
            id: number;
            branch_id: number;
            branch_name: string;
            customer_name: string;
            period: string;
          }
        | undefined;

      if (!invoice) {
        res.status(404).json({ error: 'Tagihan tidak ditemukan.' });
        return;
      }

      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE customer_invoices
           SET status = 'belum_bayar', payment_method = NULL, paid_at = NULL, paid_by_name = NULL, updated_at = ?
           WHERE id = ?`
        ).run(nowIso(), invoice.id);
        db.prepare('DELETE FROM finance_transactions WHERE invoice_id = ?').run(invoice.id);
      });
      tx();

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: 'admin',
        branchId: invoice.branch_id,
        branchName: invoice.branch_name,
        action: 'BATAL_BAYAR_TAGIHAN',
        target: invoice.customer_name,
        details: `Membatalkan status lunas tagihan "${invoice.customer_name}" periode ${invoice.period}.`,
      });

      res.json({ ok: true });
    }
  );

  app.delete(
    '/api/finance/invoices/:invoiceId',
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      const invoiceId = Number(req.params.invoiceId);
      const invoice = db
        .prepare(
          `SELECT ci.*, b.name AS branch_name
           FROM customer_invoices ci
           JOIN branches b ON b.id = ci.branch_id
           WHERE ci.id = ?`
        )
        .get(invoiceId) as
        | {
            id: number;
            branch_id: number;
            branch_name: string;
            customer_name: string;
            period: string;
          }
        | undefined;

      if (!invoice) {
        res.status(404).json({ error: 'Tagihan tidak ditemukan.' });
        return;
      }

      db.prepare('DELETE FROM customer_invoices WHERE id = ?').run(invoice.id);

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: 'admin',
        branchId: invoice.branch_id,
        branchName: invoice.branch_name,
        action: 'HAPUS_TAGIHAN',
        target: invoice.customer_name,
        details: `Menghapus tagihan "${invoice.customer_name}" periode ${invoice.period}.`,
      });

      res.json({ ok: true });
    }
  );

  app.post('/api/branches/:id/finance/transactions', requireAuth, (req: AuthedRequest, res) => {
    const branchId = Number(req.params.id);
    const branch = getBranchForUser(req, branchId);
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau akses ditolak.' });
      return;
    }

    const { type, category, description, amountIdr, transactionDate, paymentMethod } = req.body as {
      type?: 'pemasukan' | 'pengeluaran';
      category?: string;
      description?: string;
      amountIdr?: number;
      transactionDate?: string;
      paymentMethod?: string;
    };

    if (type !== 'pemasukan' && type !== 'pengeluaran') {
      res.status(400).json({ error: 'Tipe transaksi harus pemasukan atau pengeluaran.' });
      return;
    }
    if (!category?.trim() || !description?.trim()) {
      res.status(400).json({ error: 'Kategori dan keterangan transaksi wajib diisi.' });
      return;
    }

    const cleanAmount = Math.round(Number(amountIdr) || 0);
    if (cleanAmount <= 0) {
      res.status(400).json({ error: 'Nominal transaksi harus lebih dari Rp 0.' });
      return;
    }

    const resolvedDate =
      typeof transactionDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(transactionDate)
        ? transactionDate
        : nowIso().slice(0, 10);
    const resolvedMethod = paymentMethod?.trim() || 'Tunai';

    const info = db
      .prepare(
        `INSERT INTO finance_transactions
          (branch_id, type, category, description, amount_idr, transaction_date, payment_method, invoice_id, created_by_id, created_by_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
      )
      .run(
        branch.id,
        type,
        category.trim(),
        description.trim(),
        cleanAmount,
        resolvedDate,
        resolvedMethod,
        req.authUser!.id,
        req.authUser!.full_name,
        nowIso()
      );

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'TAMBAH_TRANSAKSI',
      target: category.trim(),
      details: `Mencatat ${type} (${category.trim()}) sebesar Rp ${cleanAmount.toLocaleString('id-ID')}: ${description.trim()}.`,
    });

    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  app.delete(
    '/api/finance/transactions/:txId',
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      const txId = Number(req.params.txId);
      const row = db
        .prepare(
          `SELECT ft.*, b.name AS branch_name
           FROM finance_transactions ft
           JOIN branches b ON b.id = ft.branch_id
           WHERE ft.id = ?`
        )
        .get(txId) as
        | {
            id: number;
            branch_id: number;
            branch_name: string;
            type: string;
            category: string;
            amount_idr: number;
            invoice_id: number | null;
          }
        | undefined;

      if (!row) {
        res.status(404).json({ error: 'Transaksi tidak ditemukan.' });
        return;
      }

      if (row.invoice_id) {
        res.status(400).json({
          error: 'Transaksi ini terhubung dengan tagihan pelanggan. Batalkan status lunas pada tab Tagihan Pelanggan.',
        });
        return;
      }

      db.prepare('DELETE FROM finance_transactions WHERE id = ?').run(row.id);

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: 'admin',
        branchId: row.branch_id,
        branchName: row.branch_name,
        action: 'HAPUS_TRANSAKSI',
        target: row.category,
        details: `Menghapus transaksi ${row.type} (${row.category}) sebesar Rp ${row.amount_idr.toLocaleString('id-ID')}.`,
      });

      res.json({ ok: true });
    }
  );

  // --- Otomatisasi Tagihan Tanggal 1 & Isolir Setelah Tanggal 5 ---

  app.get('/api/finance/automation', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const branchSettings = getAllBranchBillingSettings(
      user.role === 'staff' ? user.branch_id : null
    );
    res.json({
      settings: getBillingSettings(),
      branchSettings,
    });
  });

  app.put('/api/finance/automation', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    const body = req.body as {
      branch_id?: number;
      auto_invoice_enabled?: boolean;
      auto_isolir_enabled?: boolean;
      isolir_cutoff_day?: number;
      isolir_profile_name?: string;
      wa_template_unpaid?: string;
      wa_template_paid?: string;
    };

    const branchId = body.branch_id !== undefined && body.branch_id !== null ? Number(body.branch_id) : null;

    if (branchId && !Number.isNaN(branchId)) {
      const branch = db
        .prepare('SELECT id, name FROM branches WHERE id = ?')
        .get(branchId) as { id: number; name: string } | undefined;

      if (!branch) {
        res.status(404).json({ error: 'Cabang tidak ditemukan.' });
        return;
      }

      const currentBranch = getBranchBillingSettings(branch.id);
      const updatedBranch = updateBranchBillingSettings(branch.id, {
        auto_invoice_enabled:
          body.auto_invoice_enabled !== undefined
            ? Boolean(body.auto_invoice_enabled)
            : currentBranch.auto_invoice_enabled,
        auto_isolir_enabled:
          body.auto_isolir_enabled !== undefined
            ? Boolean(body.auto_isolir_enabled)
            : currentBranch.auto_isolir_enabled,
        isolir_cutoff_day:
          body.isolir_cutoff_day !== undefined
            ? Number(body.isolir_cutoff_day)
            : currentBranch.isolir_cutoff_day,
        isolir_profile_name:
          body.isolir_profile_name !== undefined
            ? String(body.isolir_profile_name)
            : currentBranch.isolir_profile_name,
      });

      recordAuditLog({
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: 'admin',
        branchId: branch.id,
        branchName: branch.name,
        action: 'ATUR_OTOMATISASI_TAGIHAN',
        target: `${branch.name} (${updatedBranch.isolir_profile_name})`,
        details: `Cabang ${branch.name} · Tagihan otomatis tgl 1: ${updatedBranch.auto_invoice_enabled ? 'Aktif' : 'Nonaktif'} · Isolir otomatis > tgl ${updatedBranch.isolir_cutoff_day} (${updatedBranch.isolir_profile_name}): ${updatedBranch.auto_isolir_enabled ? 'Aktif' : 'Nonaktif'}.`,
      });

      res.json({
        settings: getBillingSettings(),
        branchSetting: updatedBranch,
        branchSettings: getAllBranchBillingSettings(),
      });
      return;
    }

    const current = getBillingSettings();
    const hasTemplateUpdate =
      body.wa_template_unpaid !== undefined || body.wa_template_paid !== undefined;

    const updated = updateBillingSettings({
      auto_invoice_enabled:
        body.auto_invoice_enabled !== undefined
          ? Boolean(body.auto_invoice_enabled)
          : current.auto_invoice_enabled,
      auto_isolir_enabled:
        body.auto_isolir_enabled !== undefined
          ? Boolean(body.auto_isolir_enabled)
          : current.auto_isolir_enabled,
      isolir_cutoff_day:
        body.isolir_cutoff_day !== undefined
          ? Number(body.isolir_cutoff_day)
          : current.isolir_cutoff_day,
      isolir_profile_name:
        body.isolir_profile_name !== undefined
          ? String(body.isolir_profile_name)
          : current.isolir_profile_name,
      wa_template_unpaid:
        body.wa_template_unpaid !== undefined
          ? String(body.wa_template_unpaid)
          : undefined,
      wa_template_paid:
        body.wa_template_paid !== undefined
          ? String(body.wa_template_paid)
          : undefined,
    });

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: 'admin',
      branchId: null,
      branchName: null,
      action: 'ATUR_OTOMATISASI_TAGIHAN',
      target: hasTemplateUpdate ? 'Template WA & Otomatisasi' : updated.isolir_profile_name,
      details: hasTemplateUpdate
        ? `Memperbarui template teks penagihan WhatsApp (Belum Bayar / Lunas).`
        : `Tagihan otomatis tgl 1: ${updated.auto_invoice_enabled ? 'Aktif' : 'Nonaktif'} · Isolir otomatis > tgl ${updated.isolir_cutoff_day} (${updated.isolir_profile_name}): ${updated.auto_isolir_enabled ? 'Aktif' : 'Nonaktif'}.`,
    });

    res.json({ settings: updated, branchSettings: getAllBranchBillingSettings() });
  });

  app.post('/api/finance/automation/run', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const { forceInvoice, forceIsolir, branchId } = (req.body || {}) as {
      forceInvoice?: boolean;
      forceIsolir?: boolean;
      branchId?: number | null;
    };

    const parsedBranchId =
      branchId !== undefined && branchId !== null && !Number.isNaN(Number(branchId))
        ? Number(branchId)
        : null;

    const result = await runBillingAutomationCycle({
      forceInvoice: Boolean(forceInvoice),
      forceIsolir: Boolean(forceIsolir),
      branchId: parsedBranchId,
      actor: {
        userId: req.authUser!.id,
        username: req.authUser!.username,
        userFullName: req.authUser!.full_name,
        userRole: 'admin',
      },
    });

    res.json(result);
  });

  // --- Network Map Nodes (Peta Jaringan & Topologi) ---

  const VALID_MAP_NODE_TYPES = new Set(['cabang', 'olt', 'odp', 'pelanggan']);
  const VALID_ODP_LEVELS = new Set(['', '1', '2', '3', '4', '5']);
  const VALID_ODP_RATIOS = new Set(['', '1:2', '1:4', '1:8', '1:16']);

  function resolveNodeDefaultColor(nodeType: string, odpLevel?: string): string {
    if (nodeType === 'cabang') return '#2563eb';
    if (nodeType === 'olt') return '#4f46e5';
    if (nodeType === 'odp') {
      if (odpLevel === '2') return '#0891b2';
      if (odpLevel === '3') return '#9333ea';
      if (odpLevel === '4') return '#db2777';
      if (odpLevel === '5') return '#ea580c';
      return '#d97706';
    }
    if (nodeType === 'pelanggan') return '#0d9488';
    return '#7c3aed';
  }

  interface DbMapNodeRow {
    id: number;
    branch_id: number;
    branch_name: string;
    node_type: string;
    odp_level: string;
    odp_ratio: string;
    pin_initials: string;
    name: string;
    customer_name: string;
    parent_node_id: number | null;
    parent_node_name: string | null;
    latitude: number;
    longitude: number;
    address: string;
    capacity: string;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  function fetchMapNodeById(id: number): DbMapNodeRow | undefined {
    return db
      .prepare(
        `SELECT n.*, b.name AS branch_name, p.name AS parent_node_name
         FROM network_map_nodes n
         JOIN branches b ON b.id = n.branch_id
         LEFT JOIN network_map_nodes p ON p.id = n.parent_node_id
         WHERE n.id = ?`
      )
      .get(id) as DbMapNodeRow | undefined;
  }

  function wouldCreateMapNodeCycle(nodeId: number, candidateParentId: number): boolean {
    let currentId: number | null = candidateParentId;
    const visited = new Set<number>();
    let steps = 0;
    while (currentId !== null && steps < 100) {
      if (currentId === nodeId) return true;
      if (visited.has(currentId)) break;
      visited.add(currentId);
      const row = db
        .prepare('SELECT parent_node_id FROM network_map_nodes WHERE id = ?')
        .get(currentId) as { parent_node_id: number | null } | undefined;
      currentId = row ? row.parent_node_id : null;
      steps += 1;
    }
    return false;
  }

  app.get('/api/map-nodes', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rawBranchId = req.query.branchId;
    const parsedBranchId =
      rawBranchId !== undefined && rawBranchId !== '' && !Number.isNaN(Number(rawBranchId))
        ? Number(rawBranchId)
        : null;

    if (user.role === 'staff') {
      if (!user.branch_id) {
        res.json({ nodes: [] });
        return;
      }
      const rows = db
        .prepare(
          `SELECT n.*, b.name AS branch_name, p.name AS parent_node_name
           FROM network_map_nodes n
           JOIN branches b ON b.id = n.branch_id
           LEFT JOIN network_map_nodes p ON p.id = n.parent_node_id
           WHERE n.branch_id = ? AND n.node_type != 'tiang'
           ORDER BY n.node_type ASC, n.name ASC, n.id ASC`
        )
        .all(user.branch_id) as DbMapNodeRow[];
      res.json({ nodes: rows });
      return;
    }

    if (parsedBranchId) {
      const rows = db
        .prepare(
          `SELECT n.*, b.name AS branch_name, p.name AS parent_node_name
           FROM network_map_nodes n
           JOIN branches b ON b.id = n.branch_id
           LEFT JOIN network_map_nodes p ON p.id = n.parent_node_id
           WHERE n.branch_id = ? AND n.node_type != 'tiang'
           ORDER BY n.node_type ASC, n.name ASC, n.id ASC`
        )
        .all(parsedBranchId) as DbMapNodeRow[];
      res.json({ nodes: rows });
      return;
    }

    const rows = db
      .prepare(
        `SELECT n.*, b.name AS branch_name, p.name AS parent_node_name
         FROM network_map_nodes n
         JOIN branches b ON b.id = n.branch_id
         LEFT JOIN network_map_nodes p ON p.id = n.parent_node_id
         WHERE n.node_type != 'tiang'
         ORDER BY b.id ASC, n.node_type ASC, n.name ASC, n.id ASC`
      )
      .all() as DbMapNodeRow[];
    res.json({ nodes: rows });
  });

  app.post('/api/map-nodes', requireAuth, (req: AuthedRequest, res) => {
    const body = (req.body || {}) as {
      branch_id?: number;
      node_type?: string;
      odp_level?: string;
      odp_ratio?: string;
      pin_initials?: string;
      name?: string;
      customer_name?: string;
      parent_node_id?: number | null;
      latitude?: number;
      longitude?: number;
      address?: string;
      capacity?: string;
      notes?: string;
    };

    const branchId = Number(body.branch_id);
    const branch = Number.isFinite(branchId) ? getBranchForUser(req, branchId) : null;
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau tidak diizinkan untuk akun ini.' });
      return;
    }

    const nodeType = String(body.node_type || '').trim().toLowerCase();
    if (!VALID_MAP_NODE_TYPES.has(nodeType)) {
      res.status(400).json({ error: 'Tipe titik peta tidak valid.' });
      return;
    }

    const rawOdpLevel = nodeType === 'odp' ? String(body.odp_level || '').trim() : '';
    const rawOdpRatio = nodeType === 'odp' ? String(body.odp_ratio || '').trim() : '';
    if (!VALID_ODP_LEVELS.has(rawOdpLevel)) {
      res.status(400).json({ error: 'Tingkat ODP tidak valid (pilih 1 sampai 5).' });
      return;
    }
    if (!VALID_ODP_RATIOS.has(rawOdpRatio)) {
      res.status(400).json({ error: 'Jenis splitter ODP tidak valid (pilih 1:2, 1:4, 1:8, atau 1:16).' });
      return;
    }

    const cleanName = String(body.name || '').trim();
    if (!cleanName) {
      res.status(400).json({ error: 'Nama titik infrastruktur wajib diisi.' });
      return;
    }

    const lat = Number(body.latitude);
    const lng = Number(body.longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      res.status(400).json({ error: 'Koordinat latitude (-90..90) dan longitude (-180..180) tidak valid.' });
      return;
    }

    let parentNodeId: number | null = null;
    if (body.parent_node_id !== undefined && body.parent_node_id !== null && String(body.parent_node_id) !== '') {
      const candidateParentId = Number(body.parent_node_id);
      if (!Number.isFinite(candidateParentId)) {
        res.status(400).json({ error: 'Titik uplink induk tidak valid.' });
        return;
      }
      const parentRow = db
        .prepare('SELECT id, branch_id FROM network_map_nodes WHERE id = ?')
        .get(candidateParentId) as { id: number; branch_id: number } | undefined;
      if (!parentRow || parentRow.branch_id !== branch.id) {
        res.status(400).json({ error: 'Titik uplink induk harus berada pada cabang yang sama.' });
        return;
      }
      parentNodeId = parentRow.id;
    }

    const cleanCustomerName = String(body.customer_name || '').trim();
    const cleanPinInitials =
      nodeType === 'pelanggan'
        ? String(body.pin_initials || '')
            .trim()
            .toUpperCase()
            .slice(0, 4)
        : '';
    const cleanAddress = String(body.address || '').trim();
    const cleanCapacity = String(body.capacity || '').trim();
    const cleanNotes = String(body.notes || '').trim();
    const now = nowIso();

    const info = db
      .prepare(
        `INSERT INTO network_map_nodes
          (branch_id, node_type, odp_level, odp_ratio, pin_initials, name, customer_name, parent_node_id, latitude, longitude, address, capacity, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        branch.id,
        nodeType,
        rawOdpLevel,
        rawOdpRatio,
        cleanPinInitials,
        cleanName,
        cleanCustomerName,
        parentNodeId,
        lat,
        lng,
        cleanAddress,
        cleanCapacity,
        cleanNotes,
        now,
        now
      );

    const created = fetchMapNodeById(Number(info.lastInsertRowid));

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'TAMBAH_TITIK_PETA',
      target: cleanName,
      details: `Menambahkan titik ${nodeType.toUpperCase()} "${cleanName}" pada koordinat ${lat.toFixed(6)}, ${lng.toFixed(6)}.`,
    });

    res.status(201).json({ node: created });
  });

  app.put('/api/map-nodes/:id', requireAuth, (req: AuthedRequest, res) => {
    const nodeId = Number(req.params.id);
    if (!Number.isFinite(nodeId)) {
      res.status(400).json({ error: 'ID titik peta tidak valid.' });
      return;
    }

    const existing = fetchMapNodeById(nodeId);
    if (!existing) {
      res.status(404).json({ error: 'Titik peta tidak ditemukan.' });
      return;
    }

    const existingBranch = getBranchForUser(req, existing.branch_id);
    if (!existingBranch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk mengubah titik peta cabang ini.' });
      return;
    }

    const body = (req.body || {}) as {
      branch_id?: number;
      node_type?: string;
      odp_level?: string;
      odp_ratio?: string;
      pin_initials?: string;
      name?: string;
      customer_name?: string;
      parent_node_id?: number | null;
      latitude?: number;
      longitude?: number;
      address?: string;
      capacity?: string;
      notes?: string;
    };

    const nextBranchId =
      req.authUser!.role === 'admin' && body.branch_id !== undefined
        ? Number(body.branch_id)
        : existing.branch_id;
    const targetBranch = Number.isFinite(nextBranchId) ? getBranchForUser(req, nextBranchId) : null;
    if (!targetBranch) {
      res.status(400).json({ error: 'Cabang tujuan tidak valid.' });
      return;
    }

    const nextType =
      body.node_type !== undefined
        ? String(body.node_type).trim().toLowerCase()
        : existing.node_type;
    if (!VALID_MAP_NODE_TYPES.has(nextType)) {
      res.status(400).json({ error: 'Tipe titik peta tidak valid.' });
      return;
    }

    const nextOdpLevel =
      nextType === 'odp'
        ? body.odp_level !== undefined
          ? String(body.odp_level).trim()
          : existing.odp_level || ''
        : '';
    const nextOdpRatio =
      nextType === 'odp'
        ? body.odp_ratio !== undefined
          ? String(body.odp_ratio).trim()
          : existing.odp_ratio || ''
        : '';
    if (!VALID_ODP_LEVELS.has(nextOdpLevel)) {
      res.status(400).json({ error: 'Tingkat ODP tidak valid (pilih 1 sampai 5).' });
      return;
    }
    if (!VALID_ODP_RATIOS.has(nextOdpRatio)) {
      res.status(400).json({ error: 'Jenis splitter ODP tidak valid (pilih 1:2, 1:4, 1:8, atau 1:16).' });
      return;
    }

    const nextName =
      body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!nextName) {
      res.status(400).json({ error: 'Nama titik infrastruktur wajib diisi.' });
      return;
    }

    const nextLat = body.latitude !== undefined ? Number(body.latitude) : existing.latitude;
    const nextLng = body.longitude !== undefined ? Number(body.longitude) : existing.longitude;
    if (
      !Number.isFinite(nextLat) ||
      nextLat < -90 ||
      nextLat > 90 ||
      !Number.isFinite(nextLng) ||
      nextLng < -180 ||
      nextLng > 180
    ) {
      res.status(400).json({ error: 'Koordinat latitude/longitude tidak valid.' });
      return;
    }

    let nextParentId: number | null = existing.parent_node_id;
    if (body.parent_node_id !== undefined) {
      if (body.parent_node_id === null || String(body.parent_node_id) === '') {
        nextParentId = null;
      } else {
        const candidateParentId = Number(body.parent_node_id);
        if (!Number.isFinite(candidateParentId) || candidateParentId === nodeId) {
          res.status(400).json({ error: 'Titik uplink induk tidak dapat menunjuk dirinya sendiri.' });
          return;
        }
        const parentRow = db
          .prepare('SELECT id, branch_id FROM network_map_nodes WHERE id = ?')
          .get(candidateParentId) as { id: number; branch_id: number } | undefined;
        if (!parentRow || parentRow.branch_id !== targetBranch.id) {
          res.status(400).json({ error: 'Titik uplink induk harus berada pada cabang yang sama.' });
          return;
        }
        if (wouldCreateMapNodeCycle(nodeId, parentRow.id)) {
          res.status(400).json({ error: 'Relasi uplink induk membentuk siklus topologi yang tidak valid.' });
          return;
        }
        nextParentId = parentRow.id;
      }
    } else if (nextParentId !== null && targetBranch.id !== existing.branch_id) {
      nextParentId = null;
    }

    const nextCustomerName =
      body.customer_name !== undefined ? String(body.customer_name).trim() : existing.customer_name;
    const nextPinInitials =
      nextType === 'pelanggan'
        ? (body.pin_initials !== undefined
            ? String(body.pin_initials)
            : existing.pin_initials || ''
          )
            .trim()
            .toUpperCase()
            .slice(0, 4)
        : '';
    const nextAddress = body.address !== undefined ? String(body.address).trim() : existing.address;
    const nextCapacity = body.capacity !== undefined ? String(body.capacity).trim() : existing.capacity;
    const nextNotes = body.notes !== undefined ? String(body.notes).trim() : existing.notes;
    const now = nowIso();

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE network_map_nodes
         SET branch_id = ?, node_type = ?, odp_level = ?, odp_ratio = ?, pin_initials = ?, name = ?, customer_name = ?, parent_node_id = ?,
             latitude = ?, longitude = ?, address = ?, capacity = ?, notes = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        targetBranch.id,
        nextType,
        nextOdpLevel,
        nextOdpRatio,
        nextPinInitials,
        nextName,
        nextCustomerName,
        nextParentId,
        nextLat,
        nextLng,
        nextAddress,
        nextCapacity,
        nextNotes,
        now,
        nodeId
      );

      if (nextType !== 'pelanggan') {
        const syncedColor = resolveNodeDefaultColor(nextType, nextOdpLevel);
        db.prepare(
          'UPDATE network_map_cables SET color = ?, updated_at = ? WHERE from_node_id = ?'
        ).run(syncedColor, now, nodeId);
      }

      if (targetBranch.id !== existing.branch_id) {
        db.prepare(
          'UPDATE network_map_nodes SET parent_node_id = NULL WHERE parent_node_id = ? AND branch_id != ?'
        ).run(nodeId, targetBranch.id);
      }
    });
    tx();

    const updated = fetchMapNodeById(nodeId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: targetBranch.id,
      branchName: targetBranch.name,
      action: 'EDIT_TITIK_PETA',
      target: nextName,
      details: `Memperbarui titik ${nextType.toUpperCase()} "${nextName}" (${nextLat.toFixed(6)}, ${nextLng.toFixed(6)}).`,
    });

    res.json({ node: updated });
  });

  app.delete('/api/map-nodes/:id', requireAuth, (req: AuthedRequest, res) => {
    const nodeId = Number(req.params.id);
    if (!Number.isFinite(nodeId)) {
      res.status(400).json({ error: 'ID titik peta tidak valid.' });
      return;
    }

    const existing = fetchMapNodeById(nodeId);
    if (!existing) {
      res.status(404).json({ error: 'Titik peta tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, existing.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk menghapus titik peta cabang ini.' });
      return;
    }

    db.prepare('DELETE FROM network_map_nodes WHERE id = ?').run(nodeId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'HAPUS_TITIK_PETA',
      target: existing.name,
      details: `Menghapus titik ${existing.node_type.toUpperCase()} "${existing.name}" dari peta jaringan.`,
    });

    res.json({ ok: true });
  });

  // --- Network Map Cables (Jalur Kabel Peta) ---

  const VALID_CABLE_TYPES = new Set(['backbone', 'distribusi', 'dropcore', 'utp']);

  interface CablePoint {
    lat: number;
    lng: number;
  }

  interface DbMapCableRow {
    id: number;
    branch_id: number;
    branch_name: string;
    name: string;
    cable_type: string;
    core_spec: string;
    from_node_id: number | null;
    from_node_name: string | null;
    to_node_id: number | null;
    to_node_name: string | null;
    path_json: string;
    length_meters: number;
    color: string;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  function parseCablePath(rawPath: unknown): CablePoint[] | null {
    if (!Array.isArray(rawPath) || rawPath.length < 2) {
      return null;
    }
    const clean: CablePoint[] = [];
    for (const pt of rawPath) {
      if (!pt || typeof pt !== 'object') return null;
      const lat = Number((pt as { lat?: unknown }).lat);
      const lng = Number((pt as { lng?: unknown }).lng);
      if (
        !Number.isFinite(lat) ||
        lat < -90 ||
        lat > 90 ||
        !Number.isFinite(lng) ||
        lng < -180 ||
        lng > 180
      ) {
        return null;
      }
      clean.push({ lat, lng });
    }
    return clean;
  }

  function computeCableLengthMeters(points: CablePoint[]): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371000;
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      const dLat = toRad(b.lat - a.lat);
      const dLng = toRad(b.lng - a.lng);
      const sinDLat = Math.sin(dLat / 2);
      const sinDLng = Math.sin(dLng / 2);
      const h =
        sinDLat * sinDLat +
        Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinDLng * sinDLng;
      total += 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }
    return Math.round(total * 10) / 10;
  }

  function formatMapCableRow(row: DbMapCableRow) {
    let parsedPath: CablePoint[] = [];
    try {
      const json = JSON.parse(row.path_json);
      if (Array.isArray(json)) {
        parsedPath = json;
      }
    } catch {
      parsedPath = [];
    }
    return {
      id: row.id,
      branch_id: row.branch_id,
      branch_name: row.branch_name,
      name: row.name,
      cable_type: row.cable_type,
      core_spec: row.core_spec,
      from_node_id: row.from_node_id,
      from_node_name: row.from_node_name,
      to_node_id: row.to_node_id,
      to_node_name: row.to_node_name,
      path: parsedPath,
      length_meters: row.length_meters,
      color: row.color,
      notes: row.notes,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  function fetchMapCableById(id: number) {
    const row = db
      .prepare(
        `SELECT c.*, b.name AS branch_name, fn.name AS from_node_name, tn.name AS to_node_name
         FROM network_map_cables c
         JOIN branches b ON b.id = c.branch_id
         LEFT JOIN network_map_nodes fn ON fn.id = c.from_node_id
         LEFT JOIN network_map_nodes tn ON tn.id = c.to_node_id
         WHERE c.id = ?`
      )
      .get(id) as DbMapCableRow | undefined;
    return row ? formatMapCableRow(row) : undefined;
  }

  app.get('/api/map-cables', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rawBranchId = req.query.branchId;
    const parsedBranchId =
      rawBranchId !== undefined && rawBranchId !== '' && !Number.isNaN(Number(rawBranchId))
        ? Number(rawBranchId)
        : null;

    if (user.role === 'staff') {
      if (!user.branch_id) {
        res.json({ cables: [] });
        return;
      }
      const rows = db
        .prepare(
          `SELECT c.*, b.name AS branch_name, fn.name AS from_node_name, tn.name AS to_node_name
           FROM network_map_cables c
           JOIN branches b ON b.id = c.branch_id
           LEFT JOIN network_map_nodes fn ON fn.id = c.from_node_id
           LEFT JOIN network_map_nodes tn ON tn.id = c.to_node_id
           WHERE c.branch_id = ?
           ORDER BY c.id DESC`
        )
        .all(user.branch_id) as DbMapCableRow[];
      res.json({ cables: rows.map(formatMapCableRow) });
      return;
    }

    if (parsedBranchId) {
      const rows = db
        .prepare(
          `SELECT c.*, b.name AS branch_name, fn.name AS from_node_name, tn.name AS to_node_name
           FROM network_map_cables c
           JOIN branches b ON b.id = c.branch_id
           LEFT JOIN network_map_nodes fn ON fn.id = c.from_node_id
           LEFT JOIN network_map_nodes tn ON tn.id = c.to_node_id
           WHERE c.branch_id = ?
           ORDER BY c.id DESC`
        )
        .all(parsedBranchId) as DbMapCableRow[];
      res.json({ cables: rows.map(formatMapCableRow) });
      return;
    }

    const rows = db
      .prepare(
        `SELECT c.*, b.name AS branch_name, fn.name AS from_node_name, tn.name AS to_node_name
         FROM network_map_cables c
         JOIN branches b ON b.id = c.branch_id
         LEFT JOIN network_map_nodes fn ON fn.id = c.from_node_id
         LEFT JOIN network_map_nodes tn ON tn.id = c.to_node_id
         ORDER BY b.id ASC, c.id DESC`
      )
      .all() as DbMapCableRow[];
    res.json({ cables: rows.map(formatMapCableRow) });
  });

  app.post('/api/map-cables', requireAuth, (req: AuthedRequest, res) => {
    const body = (req.body || {}) as {
      branch_id?: number;
      name?: string;
      cable_type?: string;
      core_spec?: string;
      from_node_id?: number | null;
      to_node_id?: number | null;
      path?: unknown;
      color?: string;
      notes?: string;
    };

    const branchId = Number(body.branch_id);
    const branch = Number.isFinite(branchId) ? getBranchForUser(req, branchId) : null;
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau tidak diizinkan untuk akun ini.' });
      return;
    }

    const cleanName = String(body.name || '').trim();
    if (!cleanName) {
      res.status(400).json({ error: 'Nama jalur kabel wajib diisi.' });
      return;
    }

    const cableType = String(body.cable_type || '').trim().toLowerCase();
    if (!VALID_CABLE_TYPES.has(cableType)) {
      res.status(400).json({ error: 'Tipe kabel tidak valid.' });
      return;
    }

    const cleanPath = parseCablePath(body.path);
    if (!cleanPath) {
      res.status(400).json({ error: 'Jalur kabel minimal harus memiliki 2 titik koordinat yang valid.' });
      return;
    }

    let fromNodeId: number | null = null;
    let fromNodeRow: { id: number; branch_id: number; node_type: string; odp_level: string } | undefined;
    if (body.from_node_id !== undefined && body.from_node_id !== null && String(body.from_node_id) !== '') {
      const id = Number(body.from_node_id);
      const row = Number.isFinite(id)
        ? (db.prepare('SELECT id, branch_id, node_type, odp_level FROM network_map_nodes WHERE id = ?').get(id) as
            | { id: number; branch_id: number; node_type: string; odp_level: string }
            | undefined)
        : undefined;
      if (!row || row.branch_id !== branch.id) {
        res.status(400).json({ error: 'Titik awal kabel harus berada pada cabang yang sama.' });
        return;
      }
      fromNodeId = row.id;
      fromNodeRow = row;
    }

    let toNodeId: number | null = null;
    if (body.to_node_id !== undefined && body.to_node_id !== null && String(body.to_node_id) !== '') {
      const id = Number(body.to_node_id);
      const row = Number.isFinite(id)
        ? (db.prepare('SELECT id, branch_id FROM network_map_nodes WHERE id = ?').get(id) as
            | { id: number; branch_id: number }
            | undefined)
        : undefined;
      if (!row || row.branch_id !== branch.id) {
        res.status(400).json({ error: 'Titik akhir kabel harus berada pada cabang yang sama.' });
        return;
      }
      toNodeId = row.id;
    }

    const providedColor = /^#[0-9a-f]{6}$/i.test(String(body.color || '').trim())
      ? String(body.color).trim()
      : '#7c3aed';
    const cleanColor =
      fromNodeRow && fromNodeRow.node_type !== 'pelanggan'
        ? resolveNodeDefaultColor(fromNodeRow.node_type, fromNodeRow.odp_level)
        : providedColor;
    const cleanSpec = String(body.core_spec || '').trim();
    const cleanNotes = String(body.notes || '').trim();
    const lengthMeters = computeCableLengthMeters(cleanPath);
    const now = nowIso();

    const info = db
      .prepare(
        `INSERT INTO network_map_cables
          (branch_id, name, cable_type, core_spec, from_node_id, to_node_id, path_json, length_meters, color, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        branch.id,
        cleanName,
        cableType,
        cleanSpec,
        fromNodeId,
        toNodeId,
        JSON.stringify(cleanPath),
        lengthMeters,
        cleanColor,
        cleanNotes,
        now,
        now
      );

    const created = fetchMapCableById(Number(info.lastInsertRowid));

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'TAMBAH_KABEL_PETA',
      target: cleanName,
      details: `Menambahkan jalur kabel ${cableType.toUpperCase()} "${cleanName}" sepanjang ${Math.round(lengthMeters)} m (${cleanPath.length} titik belok).`,
    });

    res.status(201).json({ cable: created });
  });

  app.put('/api/map-cables/:id', requireAuth, (req: AuthedRequest, res) => {
    const cableId = Number(req.params.id);
    if (!Number.isFinite(cableId)) {
      res.status(400).json({ error: 'ID kabel tidak valid.' });
      return;
    }

    const existing = fetchMapCableById(cableId);
    if (!existing) {
      res.status(404).json({ error: 'Jalur kabel tidak ditemukan.' });
      return;
    }

    const existingBranch = getBranchForUser(req, existing.branch_id);
    if (!existingBranch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk mengubah kabel cabang ini.' });
      return;
    }

    const body = (req.body || {}) as {
      branch_id?: number;
      name?: string;
      cable_type?: string;
      core_spec?: string;
      from_node_id?: number | null;
      to_node_id?: number | null;
      path?: unknown;
      color?: string;
      notes?: string;
    };

    const nextBranchId =
      req.authUser!.role === 'admin' && body.branch_id !== undefined
        ? Number(body.branch_id)
        : existing.branch_id;
    const targetBranch = Number.isFinite(nextBranchId) ? getBranchForUser(req, nextBranchId) : null;
    if (!targetBranch) {
      res.status(400).json({ error: 'Cabang tujuan tidak valid.' });
      return;
    }

    const nextName = body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!nextName) {
      res.status(400).json({ error: 'Nama jalur kabel wajib diisi.' });
      return;
    }

    const nextType =
      body.cable_type !== undefined
        ? String(body.cable_type).trim().toLowerCase()
        : existing.cable_type;
    if (!VALID_CABLE_TYPES.has(nextType)) {
      res.status(400).json({ error: 'Tipe kabel tidak valid.' });
      return;
    }

    const nextPath = body.path !== undefined ? parseCablePath(body.path) : existing.path;
    if (!nextPath || nextPath.length < 2) {
      res.status(400).json({ error: 'Jalur kabel minimal harus memiliki 2 titik koordinat yang valid.' });
      return;
    }

    let nextFromId: number | null = existing.from_node_id;
    if (body.from_node_id !== undefined) {
      if (body.from_node_id === null || String(body.from_node_id) === '') {
        nextFromId = null;
      } else {
        const id = Number(body.from_node_id);
        const row = Number.isFinite(id)
          ? (db.prepare('SELECT id, branch_id FROM network_map_nodes WHERE id = ?').get(id) as
              | { id: number; branch_id: number }
              | undefined)
          : undefined;
        if (!row || row.branch_id !== targetBranch.id) {
          res.status(400).json({ error: 'Titik awal kabel harus berada pada cabang yang sama.' });
          return;
        }
        nextFromId = row.id;
      }
    } else if (nextFromId !== null && targetBranch.id !== existing.branch_id) {
      nextFromId = null;
    }

    let nextToId: number | null = existing.to_node_id;
    if (body.to_node_id !== undefined) {
      if (body.to_node_id === null || String(body.to_node_id) === '') {
        nextToId = null;
      } else {
        const id = Number(body.to_node_id);
        const row = Number.isFinite(id)
          ? (db.prepare('SELECT id, branch_id FROM network_map_nodes WHERE id = ?').get(id) as
              | { id: number; branch_id: number }
              | undefined)
          : undefined;
        if (!row || row.branch_id !== targetBranch.id) {
          res.status(400).json({ error: 'Titik akhir kabel harus berada pada cabang yang sama.' });
          return;
        }
        nextToId = row.id;
      }
    } else if (nextToId !== null && targetBranch.id !== existing.branch_id) {
      nextToId = null;
    }

    const fromNodeRow =
      nextFromId !== null
        ? (db
            .prepare('SELECT node_type, odp_level FROM network_map_nodes WHERE id = ?')
            .get(nextFromId) as { node_type: string; odp_level: string } | undefined)
        : undefined;
    const providedNextColor =
      body.color !== undefined && /^#[0-9a-f]{6}$/i.test(String(body.color).trim())
        ? String(body.color).trim()
        : existing.color;
    const nextColor =
      fromNodeRow && fromNodeRow.node_type !== 'pelanggan'
        ? resolveNodeDefaultColor(fromNodeRow.node_type, fromNodeRow.odp_level)
        : providedNextColor;
    const nextSpec = body.core_spec !== undefined ? String(body.core_spec).trim() : existing.core_spec;
    const nextNotes = body.notes !== undefined ? String(body.notes).trim() : existing.notes;
    const lengthMeters = computeCableLengthMeters(nextPath);
    const now = nowIso();

    db.prepare(
      `UPDATE network_map_cables
       SET branch_id = ?, name = ?, cable_type = ?, core_spec = ?, from_node_id = ?, to_node_id = ?,
           path_json = ?, length_meters = ?, color = ?, notes = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      targetBranch.id,
      nextName,
      nextType,
      nextSpec,
      nextFromId,
      nextToId,
      JSON.stringify(nextPath),
      lengthMeters,
      nextColor,
      nextNotes,
      now,
      cableId
    );

    const updated = fetchMapCableById(cableId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: targetBranch.id,
      branchName: targetBranch.name,
      action: 'EDIT_KABEL_PETA',
      target: nextName,
      details: `Memperbarui jalur kabel ${nextType.toUpperCase()} "${nextName}" sepanjang ${Math.round(lengthMeters)} m.`,
    });

    res.json({ cable: updated });
  });

  app.delete('/api/map-cables/:id', requireAuth, (req: AuthedRequest, res) => {
    const cableId = Number(req.params.id);
    if (!Number.isFinite(cableId)) {
      res.status(400).json({ error: 'ID kabel tidak valid.' });
      return;
    }

    const existing = fetchMapCableById(cableId);
    if (!existing) {
      res.status(404).json({ error: 'Jalur kabel tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, existing.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk menghapus kabel cabang ini.' });
      return;
    }

    db.prepare('DELETE FROM network_map_cables WHERE id = ?').run(cableId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'HAPUS_KABEL_PETA',
      target: existing.name,
      details: `Menghapus jalur kabel ${existing.cable_type.toUpperCase()} "${existing.name}" dari peta jaringan.`,
    });

    res.json({ ok: true });
  });

  // --- Inventory & Stok Barang Endpoints ---

  const VALID_INVENTORY_CATEGORIES = new Set([
    'ont_router',
    'kabel_fiber',
    'odp_splitter',
    'aksesoris',
    'alat_kerja',
    'lainnya',
  ]);
  const VALID_MOVEMENT_TYPES = new Set(['masuk', 'keluar', 'penyesuaian']);

  interface DbInventoryItemRow {
    id: number;
    branch_id: number;
    branch_name: string;
    sku: string;
    name: string;
    category: string;
    unit: string;
    stock_qty: number;
    min_stock: number;
    unit_price_idr: number;
    location_note: string;
    notes: string;
    created_at: string;
    updated_at: string;
  }

  interface DbInventoryMovementRow {
    id: number;
    item_id: number;
    item_name: string;
    item_sku: string;
    item_unit: string;
    item_category: string;
    item_stock_qty: number;
    item_min_stock: number;
    branch_id: number;
    branch_name: string;
    movement_type: string;
    quantity: number;
    stock_before: number;
    stock_after: number;
    recipient_name: string;
    reference_note: string;
    created_by_id: number | null;
    created_by_name: string;
    created_at: string;
  }

  function fetchInventoryItemById(id: number): DbInventoryItemRow | undefined {
    return db
      .prepare(
        `SELECT i.*, b.name AS branch_name
         FROM inventory_items i
         JOIN branches b ON b.id = i.branch_id
         WHERE i.id = ?`
      )
      .get(id) as DbInventoryItemRow | undefined;
  }

  function fetchInventoryMovementById(id: number): DbInventoryMovementRow | undefined {
    return db
      .prepare(
        `SELECT m.*, i.name AS item_name, i.sku AS item_sku, i.unit AS item_unit,
                i.category AS item_category, i.stock_qty AS item_stock_qty, i.min_stock AS item_min_stock,
                b.name AS branch_name
         FROM inventory_movements m
         JOIN inventory_items i ON i.id = m.item_id
         JOIN branches b ON b.id = m.branch_id
         WHERE m.id = ?`
      )
      .get(id) as DbInventoryMovementRow | undefined;
  }

  app.get('/api/inventory/items', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rawBranchId = req.query.branchId;
    const parsedBranchId =
      rawBranchId !== undefined && rawBranchId !== '' && !Number.isNaN(Number(rawBranchId))
        ? Number(rawBranchId)
        : null;

    if (user.role === 'staff') {
      if (!user.branch_id) {
        res.json({ items: [] });
        return;
      }
      const rows = db
        .prepare(
          `SELECT i.*, b.name AS branch_name
           FROM inventory_items i
           JOIN branches b ON b.id = i.branch_id
           WHERE i.branch_id = ?
           ORDER BY i.name ASC, i.id ASC`
        )
        .all(user.branch_id) as DbInventoryItemRow[];
      res.json({ items: rows });
      return;
    }

    if (parsedBranchId) {
      const rows = db
        .prepare(
          `SELECT i.*, b.name AS branch_name
           FROM inventory_items i
           JOIN branches b ON b.id = i.branch_id
           WHERE i.branch_id = ?
           ORDER BY i.name ASC, i.id ASC`
        )
        .all(parsedBranchId) as DbInventoryItemRow[];
      res.json({ items: rows });
      return;
    }

    const rows = db
      .prepare(
        `SELECT i.*, b.name AS branch_name
         FROM inventory_items i
         JOIN branches b ON b.id = i.branch_id
         ORDER BY b.id ASC, i.name ASC, i.id ASC`
      )
      .all() as DbInventoryItemRow[];
    res.json({ items: rows });
  });

  app.get('/api/inventory/movements', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rawBranchId = req.query.branchId;
    const parsedBranchId =
      rawBranchId !== undefined && rawBranchId !== '' && !Number.isNaN(Number(rawBranchId))
        ? Number(rawBranchId)
        : null;
    const rawItemId = req.query.itemId;
    const parsedItemId =
      rawItemId !== undefined && rawItemId !== '' && !Number.isNaN(Number(rawItemId))
        ? Number(rawItemId)
        : null;
    const limitParam = Number(req.query.limit);
    const limit = Number.isFinite(limitParam) && limitParam > 0 && limitParam <= 2000 ? limitParam : 1000;

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (user.role === 'staff') {
      if (!user.branch_id) {
        res.json({ movements: [] });
        return;
      }
      conditions.push('m.branch_id = ?');
      params.push(user.branch_id);
    } else if (parsedBranchId) {
      conditions.push('m.branch_id = ?');
      params.push(parsedBranchId);
    }

    if (parsedItemId) {
      conditions.push('m.item_id = ?');
      params.push(parsedItemId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(limit);

    const rows = db
      .prepare(
        `SELECT m.*, i.name AS item_name, i.sku AS item_sku, i.unit AS item_unit,
                i.category AS item_category, i.stock_qty AS item_stock_qty, i.min_stock AS item_min_stock,
                b.name AS branch_name
         FROM inventory_movements m
         JOIN inventory_items i ON i.id = m.item_id
         JOIN branches b ON b.id = m.branch_id
         ${whereClause}
         ORDER BY m.id DESC
         LIMIT ?`
      )
      .all(...params) as DbInventoryMovementRow[];

    res.json({ movements: rows });
  });

  app.post('/api/inventory/items', requireAuth, (req: AuthedRequest, res) => {
    const body = (req.body || {}) as {
      branch_id?: number;
      sku?: string;
      name?: string;
      category?: string;
      unit?: string;
      stock_qty?: number;
      min_stock?: number;
      unit_price_idr?: number;
      location_note?: string;
      notes?: string;
    };

    const branchId = Number(body.branch_id);
    const branch = Number.isFinite(branchId) ? getBranchForUser(req, branchId) : null;
    if (!branch) {
      res.status(403).json({ error: 'Cabang tidak ditemukan atau tidak diizinkan untuk akun ini.' });
      return;
    }

    const cleanName = String(body.name || '').trim();
    if (!cleanName) {
      res.status(400).json({ error: 'Nama barang wajib diisi.' });
      return;
    }

    const category = String(body.category || 'lainnya').trim().toLowerCase();
    if (!VALID_INVENTORY_CATEGORIES.has(category)) {
      res.status(400).json({ error: 'Kategori barang tidak valid.' });
      return;
    }

    const cleanSku = String(body.sku || '').trim().toUpperCase();
    const cleanUnit = String(body.unit || 'pcs').trim() || 'pcs';
    const stockQty = body.stock_qty !== undefined ? Number(body.stock_qty) : 0;
    const minStock = body.min_stock !== undefined ? Number(body.min_stock) : 0;
    const unitPriceIdr = body.unit_price_idr !== undefined ? Math.round(Number(body.unit_price_idr)) : 0;

    if (!Number.isFinite(stockQty) || stockQty < 0) {
      res.status(400).json({ error: 'Jumlah stok awal harus bernilai 0 atau lebih.' });
      return;
    }
    if (!Number.isFinite(minStock) || minStock < 0) {
      res.status(400).json({ error: 'Batas stok minimum harus bernilai 0 atau lebih.' });
      return;
    }
    if (!Number.isFinite(unitPriceIdr) || unitPriceIdr < 0) {
      res.status(400).json({ error: 'Harga satuan harus bernilai 0 atau lebih.' });
      return;
    }

    const cleanLocation = String(body.location_note || '').trim();
    const cleanNotes = String(body.notes || '').trim();
    const now = nowIso();

    let createdId = 0;
    const tx = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO inventory_items
            (branch_id, sku, name, category, unit, stock_qty, min_stock, unit_price_idr, location_note, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          branch.id,
          cleanSku,
          cleanName,
          category,
          cleanUnit,
          stockQty,
          minStock,
          unitPriceIdr,
          cleanLocation,
          cleanNotes,
          now,
          now
        );

      createdId = Number(info.lastInsertRowid);

      if (stockQty > 0) {
        db.prepare(
          `INSERT INTO inventory_movements
            (item_id, branch_id, movement_type, quantity, stock_before, stock_after, recipient_name, reference_note, created_by_id, created_by_name, created_at)
           VALUES (?, ?, 'masuk', ?, 0, ?, '', 'Stok awal barang', ?, ?, ?)`
        ).run(
          createdId,
          branch.id,
          stockQty,
          stockQty,
          req.authUser!.id,
          req.authUser!.full_name,
          now
        );
      }
    });
    tx();

    const created = fetchInventoryItemById(createdId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'TAMBAH_BARANG_INVENTORY',
      target: cleanName,
      details: `Menambahkan barang "${cleanName}" (${stockQty} ${cleanUnit}) ke inventory cabang ${branch.name}.`,
    });

    res.status(201).json({ item: created });
  });

  app.put('/api/inventory/items/:id', requireAuth, (req: AuthedRequest, res) => {
    const itemId = Number(req.params.id);
    if (!Number.isFinite(itemId)) {
      res.status(400).json({ error: 'ID barang tidak valid.' });
      return;
    }

    const existing = fetchInventoryItemById(itemId);
    if (!existing) {
      res.status(404).json({ error: 'Barang inventory tidak ditemukan.' });
      return;
    }

    const existingBranch = getBranchForUser(req, existing.branch_id);
    if (!existingBranch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk mengubah barang cabang ini.' });
      return;
    }

    const body = (req.body || {}) as {
      branch_id?: number;
      sku?: string;
      name?: string;
      category?: string;
      unit?: string;
      stock_qty?: number;
      min_stock?: number;
      unit_price_idr?: number;
      location_note?: string;
      notes?: string;
    };

    const nextBranchId =
      req.authUser!.role === 'admin' && body.branch_id !== undefined
        ? Number(body.branch_id)
        : existing.branch_id;
    const targetBranch = Number.isFinite(nextBranchId) ? getBranchForUser(req, nextBranchId) : null;
    if (!targetBranch) {
      res.status(400).json({ error: 'Cabang tujuan tidak valid.' });
      return;
    }

    const nextName = body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!nextName) {
      res.status(400).json({ error: 'Nama barang wajib diisi.' });
      return;
    }

    const nextCategory =
      body.category !== undefined
        ? String(body.category).trim().toLowerCase()
        : existing.category;
    if (!VALID_INVENTORY_CATEGORIES.has(nextCategory)) {
      res.status(400).json({ error: 'Kategori barang tidak valid.' });
      return;
    }

    const nextSku = body.sku !== undefined ? String(body.sku).trim().toUpperCase() : existing.sku;
    const nextUnit =
      body.unit !== undefined ? String(body.unit).trim() || existing.unit : existing.unit;
    const nextMinStock =
      body.min_stock !== undefined ? Number(body.min_stock) : existing.min_stock;
    const nextUnitPrice =
      body.unit_price_idr !== undefined
        ? Math.round(Number(body.unit_price_idr))
        : existing.unit_price_idr;
    const nextStockQty =
      body.stock_qty !== undefined ? Number(body.stock_qty) : existing.stock_qty;

    if (!Number.isFinite(nextStockQty) || nextStockQty < 0) {
      res.status(400).json({ error: 'Jumlah stok harus bernilai 0 atau lebih.' });
      return;
    }
    if (!Number.isFinite(nextMinStock) || nextMinStock < 0) {
      res.status(400).json({ error: 'Batas stok minimum harus bernilai 0 atau lebih.' });
      return;
    }
    if (!Number.isFinite(nextUnitPrice) || nextUnitPrice < 0) {
      res.status(400).json({ error: 'Harga satuan harus bernilai 0 atau lebih.' });
      return;
    }

    const nextLocation =
      body.location_note !== undefined ? String(body.location_note).trim() : existing.location_note;
    const nextNotes = body.notes !== undefined ? String(body.notes).trim() : existing.notes;
    const now = nowIso();

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE inventory_items
         SET branch_id = ?, sku = ?, name = ?, category = ?, unit = ?, stock_qty = ?, min_stock = ?,
             unit_price_idr = ?, location_note = ?, notes = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        targetBranch.id,
        nextSku,
        nextName,
        nextCategory,
        nextUnit,
        nextStockQty,
        nextMinStock,
        nextUnitPrice,
        nextLocation,
        nextNotes,
        now,
        itemId
      );

      if (targetBranch.id !== existing.branch_id) {
        db.prepare('UPDATE inventory_movements SET branch_id = ? WHERE item_id = ?').run(
          targetBranch.id,
          itemId
        );
      }

      if (nextStockQty !== existing.stock_qty) {
        db.prepare(
          `INSERT INTO inventory_movements
            (item_id, branch_id, movement_type, quantity, stock_before, stock_after, recipient_name, reference_note, created_by_id, created_by_name, created_at)
           VALUES (?, ?, 'penyesuaian', ?, ?, ?, '', 'Koreksi stok melalui edit barang', ?, ?, ?)`
        ).run(
          itemId,
          targetBranch.id,
          Math.abs(nextStockQty - existing.stock_qty),
          existing.stock_qty,
          nextStockQty,
          req.authUser!.id,
          req.authUser!.full_name,
          now
        );
      }
    });
    tx();

    const updated = fetchInventoryItemById(itemId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: targetBranch.id,
      branchName: targetBranch.name,
      action: 'EDIT_BARANG_INVENTORY',
      target: nextName,
      details: `Memperbarui data barang "${nextName}" (stok: ${nextStockQty} ${nextUnit}).`,
    });

    res.json({ item: updated });
  });

  app.post('/api/inventory/items/:id/movement', requireAuth, (req: AuthedRequest, res) => {
    const itemId = Number(req.params.id);
    if (!Number.isFinite(itemId)) {
      res.status(400).json({ error: 'ID barang tidak valid.' });
      return;
    }

    const existing = fetchInventoryItemById(itemId);
    if (!existing) {
      res.status(404).json({ error: 'Barang inventory tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, existing.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk mengubah stok cabang ini.' });
      return;
    }

    const body = (req.body || {}) as {
      movement_type?: string;
      quantity?: number;
      new_stock?: number;
      recipient_name?: string;
      reference_note?: string;
    };

    const movementType = String(body.movement_type || '').trim().toLowerCase();
    if (!VALID_MOVEMENT_TYPES.has(movementType)) {
      res.status(400).json({ error: 'Jenis mutasi stok tidak valid.' });
      return;
    }

    const recipientName = String(body.recipient_name || '').trim();
    const referenceNote = String(body.reference_note || '').trim();
    const stockBefore = Number(existing.stock_qty) || 0;
    let stockAfter = stockBefore;
    let recordedQty = 0;

    if (movementType === 'masuk') {
      const qty = Number(body.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: 'Jumlah barang masuk harus lebih dari 0.' });
        return;
      }
      recordedQty = qty;
      stockAfter = stockBefore + qty;
    } else if (movementType === 'keluar') {
      const qty = Number(body.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        res.status(400).json({ error: 'Jumlah barang keluar harus lebih dari 0.' });
        return;
      }
      if (qty > stockBefore) {
        res.status(400).json({
          error: `Stok "${existing.name}" tidak mencukupi (tersedia ${stockBefore} ${existing.unit}).`,
        });
        return;
      }
      recordedQty = qty;
      stockAfter = stockBefore - qty;
    } else {
      const targetStock = Number(body.new_stock);
      if (!Number.isFinite(targetStock) || targetStock < 0) {
        res.status(400).json({ error: 'Jumlah stok hasil opname harus 0 atau lebih.' });
        return;
      }
      recordedQty = Math.abs(targetStock - stockBefore);
      stockAfter = targetStock;
    }

    const now = nowIso();
    let movementId = 0;
    const tx = db.transaction(() => {
      db.prepare('UPDATE inventory_items SET stock_qty = ?, updated_at = ? WHERE id = ?').run(
        stockAfter,
        now,
        itemId
      );

      const moveInfo = db
        .prepare(
          `INSERT INTO inventory_movements
            (item_id, branch_id, movement_type, quantity, stock_before, stock_after, recipient_name, reference_note, created_by_id, created_by_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          itemId,
          branch.id,
          movementType,
          recordedQty,
          stockBefore,
          stockAfter,
          recipientName,
          referenceNote,
          req.authUser!.id,
          req.authUser!.full_name,
          now
        );
      movementId = Number(moveInfo.lastInsertRowid);
    });
    tx();

    const updatedItem = fetchInventoryItemById(itemId);
    const createdMovement = fetchInventoryMovementById(movementId);

    const auditAction =
      movementType === 'masuk'
        ? 'STOK_MASUK_INVENTORY'
        : movementType === 'keluar'
          ? 'STOK_KELUAR_INVENTORY'
          : 'PENYESUAIAN_INVENTORY';

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: auditAction,
      target: existing.name,
      details: `${
        movementType === 'masuk'
          ? `Barang masuk +${recordedQty}`
          : movementType === 'keluar'
            ? `Barang keluar -${recordedQty}`
            : `Penyesuaian stok menjadi ${stockAfter}`
      } ${existing.unit} (stok: ${stockBefore} -> ${stockAfter})${
        recipientName ? ` · Pihak: ${recipientName}` : ''
      }${referenceNote ? ` · ${referenceNote}` : ''}.`,
    });

    res.status(201).json({ item: updatedItem, movement: createdMovement });
  });

  app.delete('/api/inventory/items/:id', requireAuth, (req: AuthedRequest, res) => {
    const itemId = Number(req.params.id);
    if (!Number.isFinite(itemId)) {
      res.status(400).json({ error: 'ID barang tidak valid.' });
      return;
    }

    const existing = fetchInventoryItemById(itemId);
    if (!existing) {
      res.status(404).json({ error: 'Barang inventory tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, existing.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk menghapus barang cabang ini.' });
      return;
    }

    db.prepare('DELETE FROM inventory_items WHERE id = ?').run(itemId);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'HAPUS_BARANG_INVENTORY',
      target: existing.name,
      details: `Menghapus barang "${existing.name}" dari inventory cabang ${branch.name}.`,
    });

    res.json({ ok: true });
  });

  function replayInventoryMovements(
    itemId: number,
    itemName: string,
    itemUnit: string,
    transform: (
      rows: DbInventoryMovementRow[]
    ) => Array<{
      id: number;
      movement_type: string;
      quantity: number;
      target_stock: number;
      recipient_name: string;
      reference_note: string;
    }>,
    deletedId?: number
  ): number {
    const allRows = db
      .prepare(
        `SELECT m.*, i.name AS item_name, i.sku AS item_sku, i.unit AS item_unit,
                i.category AS item_category, i.stock_qty AS item_stock_qty, i.min_stock AS item_min_stock,
                b.name AS branch_name
         FROM inventory_movements m
         JOIN inventory_items i ON i.id = m.item_id
         JOIN branches b ON b.id = m.branch_id
         WHERE m.item_id = ?
         ORDER BY m.id ASC`
      )
      .all(itemId) as DbInventoryMovementRow[];

    if (allRows.length === 0) {
      return 0;
    }

    const baseStock = Number(allRows[0].stock_before) || 0;
    const sequence = transform(allRows);
    let runningStock = baseStock;

    if (deletedId !== undefined) {
      db.prepare('DELETE FROM inventory_movements WHERE id = ?').run(deletedId);
    }

    const updateMovementStmt = db.prepare(
      `UPDATE inventory_movements
       SET movement_type = ?, quantity = ?, stock_before = ?, stock_after = ?, recipient_name = ?, reference_note = ?
       WHERE id = ?`
    );

    for (const step of sequence) {
      const before = runningStock;
      let after = before;
      let qty = step.quantity;

      if (step.movement_type === 'masuk') {
        after = before + qty;
      } else if (step.movement_type === 'keluar') {
        after = before - qty;
        if (after < 0) {
          throw new Error(
            `NEGATIVE_STOCK:Perubahan tidak dapat disimpan karena stok "${itemName}" akan menjadi minus (${after} ${itemUnit}) pada riwayat berikutnya.`
          );
        }
      } else {
        after = step.target_stock;
        if (after < 0) {
          throw new Error(
            `NEGATIVE_STOCK:Stok "${itemName}" tidak boleh bernilai kurang dari 0.`
          );
        }
        qty = Math.abs(after - before);
      }

      updateMovementStmt.run(
        step.movement_type,
        qty,
        before,
        after,
        step.recipient_name,
        step.reference_note,
        step.id
      );

      runningStock = after;
    }

    db.prepare('UPDATE inventory_items SET stock_qty = ?, updated_at = ? WHERE id = ?').run(
      runningStock,
      nowIso(),
      itemId
    );

    return runningStock;
  }

  app.put('/api/inventory/movements/:id', requireAuth, (req: AuthedRequest, res) => {
    const movementId = Number(req.params.id);
    if (!Number.isFinite(movementId)) {
      res.status(400).json({ error: 'ID riwayat mutasi tidak valid.' });
      return;
    }

    const existing = fetchInventoryMovementById(movementId);
    if (!existing) {
      res.status(404).json({ error: 'Riwayat mutasi stok tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, existing.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk mengubah riwayat cabang ini.' });
      return;
    }

    const body = (req.body || {}) as {
      movement_type?: string;
      quantity?: number;
      new_stock?: number;
      recipient_name?: string;
      reference_note?: string;
    };

    const nextType =
      body.movement_type !== undefined
        ? String(body.movement_type).trim().toLowerCase()
        : existing.movement_type;
    if (!VALID_MOVEMENT_TYPES.has(nextType)) {
      res.status(400).json({ error: 'Jenis mutasi stok tidak valid.' });
      return;
    }

    let nextQty = Number(existing.quantity) || 0;
    let nextTargetStock = Number(existing.stock_after) || 0;

    if (nextType === 'penyesuaian') {
      const targetVal =
        body.new_stock !== undefined ? Number(body.new_stock) : Number(existing.stock_after);
      if (!Number.isFinite(targetVal) || targetVal < 0) {
        res.status(400).json({ error: 'Jumlah stok opname harus bernilai 0 atau lebih.' });
        return;
      }
      nextTargetStock = targetVal;
    } else {
      const qtyVal =
        body.quantity !== undefined ? Number(body.quantity) : Number(existing.quantity);
      if (!Number.isFinite(qtyVal) || qtyVal <= 0) {
        res.status(400).json({ error: 'Jumlah mutasi stok harus lebih dari 0.' });
        return;
      }
      nextQty = qtyVal;
    }

    const nextRecipient =
      body.recipient_name !== undefined
        ? String(body.recipient_name).trim()
        : existing.recipient_name;
    const nextNote =
      body.reference_note !== undefined
        ? String(body.reference_note).trim()
        : existing.reference_note;

    try {
      const tx = db.transaction(() => {
        replayInventoryMovements(
          existing.item_id,
          existing.item_name,
          existing.item_unit,
          (rows) =>
            rows.map((row) =>
              row.id === movementId
                ? {
                    id: row.id,
                    movement_type: nextType,
                    quantity: nextQty,
                    target_stock: nextTargetStock,
                    recipient_name: nextRecipient,
                    reference_note: nextNote,
                  }
                : {
                    id: row.id,
                    movement_type: row.movement_type,
                    quantity: Number(row.quantity) || 0,
                    target_stock: Number(row.stock_after) || 0,
                    recipient_name: row.recipient_name,
                    reference_note: row.reference_note,
                  }
            )
        );
      });
      tx();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal memperbarui riwayat mutasi.';
      if (message.startsWith('NEGATIVE_STOCK:')) {
        res.status(400).json({ error: message.replace('NEGATIVE_STOCK:', '') });
        return;
      }
      res.status(500).json({ error: message });
      return;
    }

    const updatedMovement = fetchInventoryMovementById(movementId);
    const updatedItem = fetchInventoryItemById(existing.item_id);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'EDIT_MUTASI_INVENTORY',
      target: existing.item_name,
      details: `Mengedit riwayat mutasi #${movementId} barang "${existing.item_name}" (${nextType}, stok akhir barang: ${updatedItem?.stock_qty ?? 0} ${existing.item_unit}).`,
    });

    res.json({ movement: updatedMovement, item: updatedItem });
  });

  app.delete('/api/inventory/movements/:id', requireAuth, (req: AuthedRequest, res) => {
    const movementId = Number(req.params.id);
    if (!Number.isFinite(movementId)) {
      res.status(400).json({ error: 'ID riwayat mutasi tidak valid.' });
      return;
    }

    const existing = fetchInventoryMovementById(movementId);
    if (!existing) {
      res.status(404).json({ error: 'Riwayat mutasi stok tidak ditemukan.' });
      return;
    }

    const branch = getBranchForUser(req, existing.branch_id);
    if (!branch) {
      res.status(403).json({ error: 'Tidak memiliki izin untuk menghapus riwayat cabang ini.' });
      return;
    }

    try {
      const tx = db.transaction(() => {
        replayInventoryMovements(
          existing.item_id,
          existing.item_name,
          existing.item_unit,
          (rows) =>
            rows
              .filter((row) => row.id !== movementId)
              .map((row) => ({
                id: row.id,
                movement_type: row.movement_type,
                quantity: Number(row.quantity) || 0,
                target_stock: Number(row.stock_after) || 0,
                recipient_name: row.recipient_name,
                reference_note: row.reference_note,
              })),
          movementId
        );
      });
      tx();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal menghapus riwayat mutasi.';
      if (message.startsWith('NEGATIVE_STOCK:')) {
        res.status(400).json({ error: message.replace('NEGATIVE_STOCK:', '') });
        return;
      }
      res.status(500).json({ error: message });
      return;
    }

    const updatedItem = fetchInventoryItemById(existing.item_id);

    recordAuditLog({
      userId: req.authUser!.id,
      username: req.authUser!.username,
      userFullName: req.authUser!.full_name,
      userRole: req.authUser!.role,
      branchId: branch.id,
      branchName: branch.name,
      action: 'HAPUS_MUTASI_INVENTORY',
      target: existing.item_name,
      details: `Menghapus riwayat mutasi #${movementId} (${existing.movement_type} ${existing.quantity} ${existing.item_unit}) untuk "${existing.item_name}". Stok terkini: ${updatedItem?.stock_qty ?? 0} ${existing.item_unit}.`,
    });

    res.json({ ok: true, item: updatedItem });
  });

  // --- Vite / Static Frontend Serving ---

  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndex = path.join(distDir, 'index.html');
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd && fs.existsSync(distIndex)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(distIndex);
    });
  } else {
    if (isProd && !fs.existsSync(distIndex)) {
      console.warn(
        'Folder dist/ belum ditemukan (jalankan "npm run build" untuk mode produksi). Memakai Vite middleware sementara...'
      );
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`NetOps MikroTik server running on http://${HOST}:${PORT}`);

    // Jalankan otomatisasi tagihan tanggal 1 & isolir setelah tanggal 5 saat startup dan berkala setiap 15 menit
    setTimeout(() => {
      runBillingAutomationCycle().catch((err) => {
        console.error('Billing automation startup cycle failed:', err);
      });
    }, 3000);

    setInterval(() => {
      runBillingAutomationCycle().catch((err) => {
        console.error('Billing automation periodic cycle failed:', err);
      });
    }, 15 * 60 * 1000);

    // Pantau status online/offline cabang secara berkala agar durasi offline tercatat akurat
    const pollBranchHealth = async () => {
      const branches = db.prepare('SELECT * FROM branches ORDER BY id ASC').all() as DbBranch[];
      await Promise.all(branches.map((b) => getBranchStatus(b).catch(() => null)));
    };
    setTimeout(() => {
      pollBranchHealth().catch(() => {});
    }, 10000);
    setInterval(() => {
      pollBranchHealth().catch(() => {});
    }, 2 * 60 * 1000);
  });
}

startServer();
