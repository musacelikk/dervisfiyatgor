import { getPool, isPostgres } from "../lib/database";
import { db as getSqliteDb } from "./db-sqlite";
import { istanbulDateString } from "../lib/sunset";
import { statusForCheckIn } from "../lib/attendance";
import { findEmployeeById, listEmployees } from "./employees";
import { getTodayEntry } from "./shifts";
import { getNfcTestMode } from "./settings";
import type { ShiftEntry } from "../types/shift";

/* ————————————————— Tipler ————————————————— */

export type NfcCard = {
  uid: string;
  employeeId: number;
  employeeName: string;
  employeeActive: boolean;
  createdAt: string;
};

export type NfcUnknownScan = {
  uid: string;
  firstSeenAt: string;
  lastSeenAt: string;
  scanCount: number;
};

export type NfcScanResult =
  | { result: "checkin" | "checkout"; employeeId: number; name: string; honorific: string | null; at: string; entry: ShiftEntry }
  | { result: "duplicate"; employeeId: number; name: string; honorific: string | null; at: string }
  | { result: "unknown"; uid: string }
  | { result: "inactive"; employeeId: number; name: string }
  | { result: "test"; uid: string; known: boolean; employeeId: number | null; name: string | null };

export type NfcScanEvent = {
  id: number;
  createdAt: string;
  uid: string;
  result: string;
  employeeId: number | null;
  employeeName: string | null;
  deviceId: string | null;
  testMode: boolean;
};

export type NfcDevice = {
  deviceId: string;
  lastSeenAt: string;
  ip: string | null;
  rssi: number | null;
  firmware: string | null;
  uptimeS: number | null;
  lastEvent: string | null;
};

/** Aynı kart bu süre içinde tekrar okutulursa yeni hareket sayılmaz. */
const DUPLICATE_WINDOW_MS = 60 * 1000;

/* ————————————————— Tablo kurulumu (ilk kullanımda) ————————————————— */

let ready: Promise<void> | null = null;

function ensureTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      if (isPostgres()) {
        await getPool().query(`
          CREATE TABLE IF NOT EXISTS nfc_cards (
            uid TEXT PRIMARY KEY,
            employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_nfc_cards_employee ON nfc_cards(employee_id);

          CREATE TABLE IF NOT EXISTS nfc_unknown_scans (
            uid TEXT PRIMARY KEY,
            first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            scan_count INTEGER NOT NULL DEFAULT 1
          );

          CREATE TABLE IF NOT EXISTS nfc_scan_events (
            id SERIAL PRIMARY KEY,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            uid TEXT NOT NULL,
            result TEXT NOT NULL,
            employee_id INTEGER,
            employee_name TEXT,
            device_id TEXT,
            test_mode BOOLEAN NOT NULL DEFAULT FALSE
          );
          CREATE INDEX IF NOT EXISTS idx_nfc_scan_events_created ON nfc_scan_events(created_at DESC);

          CREATE TABLE IF NOT EXISTS nfc_devices (
            device_id TEXT PRIMARY KEY,
            last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            ip TEXT,
            rssi INTEGER,
            firmware TEXT,
            uptime_s INTEGER,
            last_event TEXT
          );
        `);
        return;
      }
      getSqliteDb().exec(`
        CREATE TABLE IF NOT EXISTS nfc_cards (
          uid TEXT PRIMARY KEY,
          employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_nfc_cards_employee ON nfc_cards(employee_id);

        CREATE TABLE IF NOT EXISTS nfc_unknown_scans (
          uid TEXT PRIMARY KEY,
          first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
          scan_count INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS nfc_scan_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          uid TEXT NOT NULL,
          result TEXT NOT NULL,
          employee_id INTEGER,
          employee_name TEXT,
          device_id TEXT,
          test_mode INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_nfc_scan_events_created ON nfc_scan_events(created_at DESC);

        CREATE TABLE IF NOT EXISTS nfc_devices (
          device_id TEXT PRIMARY KEY,
          last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
          ip TEXT,
          rssi INTEGER,
          firmware TEXT,
          uptime_s INTEGER,
          last_event TEXT
        );
      `);
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

/* ————————————————— Yardımcılar ————————————————— */

type Row = Record<string, unknown>;

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const s = String(value);
  return s.includes("T") ? s : `${s.replace(" ", "T")}Z`;
}

/** "79:cb:c8:e6", "79 CB C8 E6" → "79CBC8E6". Geçersizse null. */
export function normalizeUid(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const hex = raw.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length < 8 || hex.length > 20 || hex.length % 2 !== 0) return null;
  return hex;
}

/* ————————————————— Kart yönetimi (admin) ————————————————— */

export async function listCards(): Promise<NfcCard[]> {
  await ensureTables();
  const sql = `
    SELECT c.uid, c.employee_id, c.created_at, e.name AS employee_name, e.active AS employee_active
    FROM nfc_cards c JOIN employees e ON e.id = c.employee_id
    ORDER BY e.name, c.created_at`;
  const rows: Row[] = isPostgres()
    ? (await getPool().query(sql)).rows
    : (getSqliteDb().prepare(sql).all() as Row[]);
  return rows.map((r) => ({
    uid: String(r.uid),
    employeeId: Number(r.employee_id),
    employeeName: String(r.employee_name),
    employeeActive: r.employee_active === 1 || r.employee_active === true,
    createdAt: toIso(r.created_at),
  }));
}

export async function listUnknownScans(limit = 20): Promise<NfcUnknownScan[]> {
  await ensureTables();
  const rows: Row[] = isPostgres()
    ? (
        await getPool().query(
          `SELECT * FROM nfc_unknown_scans ORDER BY last_seen_at DESC LIMIT $1`,
          [limit]
        )
      ).rows
    : (getSqliteDb()
        .prepare(`SELECT * FROM nfc_unknown_scans ORDER BY last_seen_at DESC LIMIT ?`)
        .all(limit) as Row[]);
  return rows.map((r) => ({
    uid: String(r.uid),
    firstSeenAt: toIso(r.first_seen_at),
    lastSeenAt: toIso(r.last_seen_at),
    scanCount: Number(r.scan_count),
  }));
}

export class NfcCardError extends Error {}

export async function assignCard(uidRaw: unknown, employeeId: number): Promise<NfcCard[]> {
  await ensureTables();
  const uid = normalizeUid(uidRaw);
  if (!uid) throw new NfcCardError("Geçersiz kart UID'si (örn. 79CBC8E6).");
  const employee = await findEmployeeById(employeeId);
  if (!employee) throw new NfcCardError("Personel bulunamadı.");

  if (isPostgres()) {
    const { rows } = await getPool().query(
      `SELECT employee_id FROM nfc_cards WHERE uid = $1`,
      [uid]
    );
    if (rows[0] && Number(rows[0].employee_id) !== employeeId) {
      throw new NfcCardError("Bu kart başka bir personele tanımlı. Önce oradan kaldırın.");
    }
    await getPool().query(
      `INSERT INTO nfc_cards (uid, employee_id) VALUES ($1, $2) ON CONFLICT (uid) DO NOTHING`,
      [uid, employeeId]
    );
    await getPool().query(`DELETE FROM nfc_unknown_scans WHERE uid = $1`, [uid]);
  } else {
    const d = getSqliteDb();
    const row = d.prepare(`SELECT employee_id FROM nfc_cards WHERE uid = ?`).get(uid) as
      | { employee_id: number }
      | undefined;
    if (row && row.employee_id !== employeeId) {
      throw new NfcCardError("Bu kart başka bir personele tanımlı. Önce oradan kaldırın.");
    }
    d.prepare(`INSERT OR IGNORE INTO nfc_cards (uid, employee_id) VALUES (?, ?)`).run(uid, employeeId);
    d.prepare(`DELETE FROM nfc_unknown_scans WHERE uid = ?`).run(uid);
  }
  return listCards();
}

export async function removeCard(uidRaw: unknown): Promise<NfcCard[]> {
  await ensureTables();
  const uid = normalizeUid(uidRaw);
  if (!uid) throw new NfcCardError("Geçersiz kart UID'si.");
  if (isPostgres()) {
    await getPool().query(`DELETE FROM nfc_cards WHERE uid = $1`, [uid]);
  } else {
    getSqliteDb().prepare(`DELETE FROM nfc_cards WHERE uid = ?`).run(uid);
  }
  return listCards();
}

export async function dismissUnknown(uidRaw: unknown): Promise<NfcUnknownScan[]> {
  await ensureTables();
  const uid = normalizeUid(uidRaw);
  if (!uid) throw new NfcCardError("Geçersiz kart UID'si.");
  if (isPostgres()) {
    await getPool().query(`DELETE FROM nfc_unknown_scans WHERE uid = $1`, [uid]);
  } else {
    getSqliteDb().prepare(`DELETE FROM nfc_unknown_scans WHERE uid = ?`).run(uid);
  }
  return listUnknownScans();
}

/** Admin sayfası için personel seçenekleri (yalnızca id/ad/aktiflik). */
export async function employeeOptions(): Promise<{ id: number; name: string; active: boolean }[]> {
  const list = await listEmployees();
  return list.map((e) => ({ id: e.id, name: e.name, active: e.active }));
}

/* ————————————————— Cihazdan okutma ————————————————— */

async function recordUnknown(uid: string): Promise<void> {
  if (isPostgres()) {
    await getPool().query(
      `INSERT INTO nfc_unknown_scans (uid) VALUES ($1)
       ON CONFLICT (uid) DO UPDATE SET last_seen_at = NOW(),
         scan_count = nfc_unknown_scans.scan_count + 1`,
      [uid]
    );
    return;
  }
  getSqliteDb()
    .prepare(
      `INSERT INTO nfc_unknown_scans (uid) VALUES (?)
       ON CONFLICT(uid) DO UPDATE SET last_seen_at = datetime('now'),
         scan_count = scan_count + 1`
    )
    .run(uid);
}

async function findCardEmployeeId(uid: string): Promise<number | null> {
  if (isPostgres()) {
    const { rows } = await getPool().query(`SELECT employee_id FROM nfc_cards WHERE uid = $1`, [uid]);
    return rows[0] ? Number(rows[0].employee_id) : null;
  }
  const row = getSqliteDb().prepare(`SELECT employee_id FROM nfc_cards WHERE uid = ?`).get(uid) as
    | { employee_id: number }
    | undefined;
  return row ? row.employee_id : null;
}

/**
 * Kart okutulduğunda çağrılır. Günün ilk okutması mesai girişi, sonraki okutma çıkış.
 * Çıkış yapmış personel tekrar okutursa (dükkana döndü) çıkış saati silinir, mesai devam eder.
 */
async function processScan(uid: string): Promise<NfcScanResult> {

  const employeeId = await findCardEmployeeId(uid);
  if (employeeId == null) {
    await recordUnknown(uid);
    return { result: "unknown", uid };
  }

  const employee = await findEmployeeById(employeeId);
  if (!employee || (employee.active !== 1 && employee.active !== true)) {
    return { result: "inactive", employeeId, name: employee?.name ?? "" };
  }
  const name = employee.name;
  const honorific = employee.honorific ?? null;
  const now = new Date();
  const at = now.toISOString();

  const existing = await getTodayEntry(employeeId);

  if (!existing) {
    const workDate = istanbulDateString();
    const status = statusForCheckIn(now);
    if (isPostgres()) {
      await getPool().query(
        `INSERT INTO shift_entries (employee_id, work_date, check_in_at, status, created_by)
         VALUES ($1, $2, $3, $4, 'nfc')
         ON CONFLICT (employee_id, work_date) DO NOTHING`,
        [employeeId, workDate, now, status]
      );
    } else {
      getSqliteDb()
        .prepare(
          `INSERT OR IGNORE INTO shift_entries (employee_id, work_date, check_in_at, status, created_by)
           VALUES (?, ?, ?, ?, 'nfc')`
        )
        .run(employeeId, workDate, at, status);
    }
    const entry = await getTodayEntry(employeeId);
    if (!entry) throw new Error("Mesai kaydı oluşturulamadı.");
    return { result: "checkin", employeeId, name, honorific, at, entry };
  }

  const lastChange = new Date(existing.checkOutAt ?? existing.checkInAt).getTime();
  if (now.getTime() - lastChange < DUPLICATE_WINDOW_MS) {
    return { result: "duplicate", employeeId, name, honorific, at };
  }

  const goingOut = existing.checkOutAt == null;
  if (isPostgres()) {
    await getPool().query(`UPDATE shift_entries SET check_out_at = $1 WHERE id = $2`, [
      goingOut ? now : null,
      existing.id,
    ]);
  } else {
    getSqliteDb()
      .prepare(`UPDATE shift_entries SET check_out_at = ? WHERE id = ?`)
      .run(goingOut ? at : null, existing.id);
  }
  const entry = await getTodayEntry(employeeId);
  if (!entry) throw new Error("Mesai kaydı bulunamadı.");
  return { result: goingOut ? "checkout" : "checkin", employeeId, name, honorific, at, entry };
}

/* ————————————————— Canlı test: olay kaydı ve cihaz durumu ————————————————— */

const MAX_EVENTS_KEPT = 500;

export type DeviceInfo = {
  deviceId: string;
  ip?: string | null;
  rssi?: number | null;
  firmware?: string | null;
  uptimeS?: number | null;
};

function cleanDeviceInfo(raw: Partial<DeviceInfo>): DeviceInfo {
  const str = (v: unknown, max: number) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
  const int = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
  return {
    deviceId: str(raw.deviceId, 40) ?? "nfc",
    ip: str(raw.ip, 45),
    rssi: int(raw.rssi),
    firmware: str(raw.firmware, 30),
    uptimeS: int(raw.uptimeS),
  };
}

/** Cihaz her okutmada ve dakikada bir "ping" ile kendini bildirir. */
export async function touchDevice(raw: Partial<DeviceInfo>, lastEvent?: string): Promise<void> {
  await ensureTables();
  const d = cleanDeviceInfo(raw);
  if (isPostgres()) {
    await getPool().query(
      `INSERT INTO nfc_devices (device_id, last_seen_at, ip, rssi, firmware, uptime_s, last_event)
       VALUES ($1, NOW(), $2, $3, $4, $5, $6)
       ON CONFLICT (device_id) DO UPDATE SET last_seen_at = NOW(),
         ip = COALESCE($2, nfc_devices.ip), rssi = COALESCE($3, nfc_devices.rssi),
         firmware = COALESCE($4, nfc_devices.firmware), uptime_s = COALESCE($5, nfc_devices.uptime_s),
         last_event = COALESCE($6, nfc_devices.last_event)`,
      [d.deviceId, d.ip, d.rssi, d.firmware, d.uptimeS, lastEvent ?? null]
    );
    return;
  }
  getSqliteDb()
    .prepare(
      `INSERT INTO nfc_devices (device_id, last_seen_at, ip, rssi, firmware, uptime_s, last_event)
       VALUES (?, datetime('now'), ?, ?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET last_seen_at = datetime('now'),
         ip = COALESCE(excluded.ip, ip), rssi = COALESCE(excluded.rssi, rssi),
         firmware = COALESCE(excluded.firmware, firmware), uptime_s = COALESCE(excluded.uptime_s, uptime_s),
         last_event = COALESCE(excluded.last_event, last_event)`
    )
    .run(d.deviceId, d.ip, d.rssi, d.firmware, d.uptimeS, lastEvent ?? null);
}

async function logEvent(e: {
  uid: string;
  result: string;
  employeeId: number | null;
  employeeName: string | null;
  deviceId: string;
  testMode: boolean;
}): Promise<void> {
  if (isPostgres()) {
    await getPool().query(
      `INSERT INTO nfc_scan_events (uid, result, employee_id, employee_name, device_id, test_mode)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [e.uid, e.result, e.employeeId, e.employeeName, e.deviceId, e.testMode]
    );
    await getPool().query(
      `DELETE FROM nfc_scan_events WHERE id <= (SELECT MAX(id) FROM nfc_scan_events) - $1`,
      [MAX_EVENTS_KEPT]
    );
    return;
  }
  const d = getSqliteDb();
  d.prepare(
    `INSERT INTO nfc_scan_events (uid, result, employee_id, employee_name, device_id, test_mode)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(e.uid, e.result, e.employeeId, e.employeeName, e.deviceId, e.testMode ? 1 : 0);
  d.prepare(
    `DELETE FROM nfc_scan_events WHERE id <= (SELECT MAX(id) FROM nfc_scan_events) - ?`
  ).run(MAX_EVENTS_KEPT);
}

async function cardOwner(uid: string): Promise<{ id: number; name: string } | null> {
  const employeeId = await findCardEmployeeId(uid);
  if (employeeId == null) return null;
  const employee = await findEmployeeById(employeeId);
  return employee ? { id: employee.id, name: employee.name } : null;
}

/**
 * Cihazdan gelen okutma. Test modu açıksa yoklamaya hiçbir şey yazılmaz;
 * yalnızca kimin kartı olduğu söylenir ve canlı test ekranına düşer.
 */
export async function handleScan(
  uidRaw: unknown,
  device: Partial<DeviceInfo> = {}
): Promise<NfcScanResult> {
  await ensureTables();
  const uid = normalizeUid(uidRaw);
  if (!uid) throw new NfcCardError("Geçersiz kart UID'si.");
  const deviceId = cleanDeviceInfo(device).deviceId;
  const testMode = await getNfcTestMode();

  let result: NfcScanResult;
  if (testMode) {
    const owner = await cardOwner(uid);
    if (!owner) await recordUnknown(uid);
    result = {
      result: "test",
      uid,
      known: Boolean(owner),
      employeeId: owner?.id ?? null,
      name: owner?.name ?? null,
    };
  } else {
    result = await processScan(uid);
  }

  const employeeId = "employeeId" in result ? result.employeeId : null;
  const employeeName = "name" in result ? result.name : null;
  await logEvent({ uid, result: result.result, employeeId, employeeName, deviceId, testMode });
  await touchDevice(device, `${result.result} ${uid}`);
  return result;
}

export async function listEvents(afterId = 0, limit = 50): Promise<NfcScanEvent[]> {
  await ensureTables();
  const rows: Row[] = isPostgres()
    ? (
        await getPool().query(
          `SELECT * FROM nfc_scan_events WHERE id > $1 ORDER BY id DESC LIMIT $2`,
          [afterId, limit]
        )
      ).rows
    : (getSqliteDb()
        .prepare(`SELECT * FROM nfc_scan_events WHERE id > ? ORDER BY id DESC LIMIT ?`)
        .all(afterId, limit) as Row[]);
  return rows.map((r) => ({
    id: Number(r.id),
    createdAt: toIso(r.created_at),
    uid: String(r.uid),
    result: String(r.result),
    employeeId: r.employee_id == null ? null : Number(r.employee_id),
    employeeName: r.employee_name == null ? null : String(r.employee_name),
    deviceId: r.device_id == null ? null : String(r.device_id),
    testMode: r.test_mode === 1 || r.test_mode === true,
  }));
}

export async function clearEvents(): Promise<void> {
  await ensureTables();
  if (isPostgres()) {
    await getPool().query(`DELETE FROM nfc_scan_events`);
    return;
  }
  getSqliteDb().prepare(`DELETE FROM nfc_scan_events`).run();
}

export async function listDevices(): Promise<NfcDevice[]> {
  await ensureTables();
  const sql = `SELECT * FROM nfc_devices ORDER BY last_seen_at DESC`;
  const rows: Row[] = isPostgres()
    ? (await getPool().query(sql)).rows
    : (getSqliteDb().prepare(sql).all() as Row[]);
  return rows.map((r) => ({
    deviceId: String(r.device_id),
    lastSeenAt: toIso(r.last_seen_at),
    ip: r.ip == null ? null : String(r.ip),
    rssi: r.rssi == null ? null : Number(r.rssi),
    firmware: r.firmware == null ? null : String(r.firmware),
    uptimeS: r.uptime_s == null ? null : Number(r.uptime_s),
    lastEvent: r.last_event == null ? null : String(r.last_event),
  }));
}
