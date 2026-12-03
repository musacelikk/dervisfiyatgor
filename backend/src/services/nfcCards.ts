import { getPool, isPostgres } from "../lib/database";
import { db as getSqliteDb } from "./db-sqlite";
import { istanbulDateString } from "../lib/sunset";
import { statusForCheckIn } from "../lib/attendance";
import { findEmployeeById, listEmployees } from "./employees";
import { getNfcEnrollRaw, getNfcTestMode, setNfcEnrollRaw } from "./settings";
import { entrySource } from "./shifts";
import type { ShiftEntry } from "../types/shift";

/* ————————————————— Tipler ————————————————— */

export type NfcCard = {
  uid: string;
  employeeId: number;
  employeeName: string;
  employeeActive: boolean;
  createdAt: string;
  /** false = kayıp/iptal: okutulursa yoklamaya yazılmaz. */
  active: boolean;
  disabledAt: string | null;
  disabledNote: string | null;
  lastScanAt: string | null;
};

/** Panelden "sıradaki kartı X'e ata" modu. */
export type NfcEnrollment = {
  employeeId: number;
  employeeName: string;
  expiresAt: string;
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
  | { result: "test"; uid: string; known: boolean; employeeId: number | null; name: string | null }
  | { result: "notime"; uid: string; employeeId: number | null; name: string | null }
  | { result: "disabled"; uid: string; employeeId: number; name: string }
  | { result: "enrolled"; uid: string; employeeId: number; name: string }
  | { result: "enroll_conflict"; uid: string; employeeId: number; name: string };

/** Çevrimdışı kuyruktan gelen okutmanın zamanı. Hiçbiri yoksa "şimdi" sayılır. */
export type ScanTiming = {
  /** Cihazın güvenilir saatiyle okutma anı (unix saniye, UTC). */
  scannedAtEpoch?: unknown;
  /** Okutmanın kaç ms önce yapıldığı (cihaz yeniden başlamadan gönderdiyse). */
  ageMs?: unknown;
  /** Cihaz okutma anını bilemedi (çevrimdışıyken yeniden başladı). */
  timeUnknown?: unknown;
};

/** Çevrimdışı kayıtlar en fazla bu kadar geriye dönük kabul edilir. */
const MAX_OFFLINE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type NfcScanEvent = {
  id: number;
  createdAt: string;
  uid: string;
  result: string;
  employeeId: number | null;
  employeeName: string | null;
  deviceId: string | null;
  testMode: boolean;
  /** Okutmanın gerçek zamanı (çevrimdışı kayıtlarda createdAt'ten önce olabilir). */
  scannedAt: string | null;
  offline: boolean;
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
          ALTER TABLE nfc_cards ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
          ALTER TABLE nfc_cards ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;
          ALTER TABLE nfc_cards ADD COLUMN IF NOT EXISTS disabled_note TEXT;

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
          CREATE INDEX IF NOT EXISTS idx_nfc_scan_events_uid ON nfc_scan_events(uid, id DESC);
          ALTER TABLE nfc_scan_events ADD COLUMN IF NOT EXISTS scanned_at TIMESTAMPTZ;
          ALTER TABLE nfc_scan_events ADD COLUMN IF NOT EXISTS offline BOOLEAN NOT NULL DEFAULT FALSE;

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
      const cols = (getSqliteDb().prepare(`PRAGMA table_info(nfc_scan_events)`).all() as { name: string }[]).map(
        (c) => c.name
      );
      if (!cols.includes("scanned_at")) {
        getSqliteDb().exec(`ALTER TABLE nfc_scan_events ADD COLUMN scanned_at TEXT`);
      }
      if (!cols.includes("offline")) {
        getSqliteDb().exec(`ALTER TABLE nfc_scan_events ADD COLUMN offline INTEGER NOT NULL DEFAULT 0`);
      }
      getSqliteDb().exec(
        `CREATE INDEX IF NOT EXISTS idx_nfc_scan_events_uid ON nfc_scan_events(uid, id DESC)`
      );
      const cardCols = (getSqliteDb().prepare(`PRAGMA table_info(nfc_cards)`).all() as { name: string }[]).map(
        (c) => c.name
      );
      if (!cardCols.includes("active")) {
        getSqliteDb().exec(`ALTER TABLE nfc_cards ADD COLUMN active INTEGER NOT NULL DEFAULT 1`);
      }
      if (!cardCols.includes("disabled_at")) {
        getSqliteDb().exec(`ALTER TABLE nfc_cards ADD COLUMN disabled_at TEXT`);
      }
      if (!cardCols.includes("disabled_note")) {
        getSqliteDb().exec(`ALTER TABLE nfc_cards ADD COLUMN disabled_note TEXT`);
      }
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
    SELECT c.uid, c.employee_id, c.created_at, c.active, c.disabled_at, c.disabled_note,
      e.name AS employee_name, e.active AS employee_active,
      (SELECT MAX(COALESCE(ev.scanned_at, ev.created_at)) FROM nfc_scan_events ev WHERE ev.uid = c.uid) AS last_scan_at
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
    active: !(r.active === 0 || r.active === false),
    disabledAt: r.disabled_at == null ? null : toIso(r.disabled_at),
    disabledNote: r.disabled_note == null ? null : String(r.disabled_note),
    lastScanAt: r.last_scan_at == null ? null : toIso(r.last_scan_at),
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

async function findCard(uid: string): Promise<{ employeeId: number; active: boolean } | null> {
  const row: Row | undefined = isPostgres()
    ? (await getPool().query(`SELECT employee_id, active FROM nfc_cards WHERE uid = $1`, [uid])).rows[0]
    : (getSqliteDb().prepare(`SELECT employee_id, active FROM nfc_cards WHERE uid = ?`).get(uid) as
        | Row
        | undefined);
  if (!row) return null;
  return { employeeId: Number(row.employee_id), active: !(row.active === 0 || row.active === false) };
}

async function findCardEmployeeId(uid: string): Promise<number | null> {
  return (await findCard(uid))?.employeeId ?? null;
}

/**
 * Kart okutulduğunda çağrılır. Günün ilk okutması mesai girişi, sonraki okutma çıkış.
 * Çıkış yapmış personel tekrar okutursa (dükkana döndü) çıkış saati silinir, mesai devam eder.
 */
type EntryRow = { id: number; checkInAt: string; checkOutAt: string | null };

async function getEntryFor(employeeId: number, workDate: string): Promise<EntryRow | null> {
  const row: Row | undefined = isPostgres()
    ? (
        await getPool().query(
          `SELECT id, check_in_at, check_out_at FROM shift_entries WHERE employee_id = $1 AND work_date = $2`,
          [employeeId, workDate]
        )
      ).rows[0]
    : (getSqliteDb()
        .prepare(
          `SELECT id, check_in_at, check_out_at FROM shift_entries WHERE employee_id = ? AND work_date = ?`
        )
        .get(employeeId, workDate) as Row | undefined);
  if (!row) return null;
  return {
    id: Number(row.id),
    checkInAt: toIso(row.check_in_at),
    checkOutAt: row.check_out_at == null ? null : toIso(row.check_out_at),
  };
}

async function entryById(id: number): Promise<ShiftEntry> {
  // getTodayEntry yalnızca bugünü döndürür; geçmiş günler için satırı doğrudan okuruz.
  const row: Row | undefined = isPostgres()
    ? (await getPool().query(`SELECT * FROM shift_entries WHERE id = $1`, [id])).rows[0]
    : (getSqliteDb().prepare(`SELECT * FROM shift_entries WHERE id = ?`).get(id) as Row | undefined);
  if (!row) throw new Error("Mesai kaydı bulunamadı.");
  return {
    id: Number(row.id),
    employeeId: Number(row.employee_id),
    workDate: String(row.work_date),
    checkInAt: toIso(row.check_in_at),
    checkOutAt: row.check_out_at == null ? null : toIso(row.check_out_at),
    lat: row.lat == null ? null : Number(row.lat),
    lng: row.lng == null ? null : Number(row.lng),
    distanceM: row.distance_m == null ? null : Number(row.distance_m),
    status: row.status === "half" ? "half" : "full",
    note: row.note == null ? null : String(row.note),
    createdBy: row.created_by == null ? null : String(row.created_by),
    source: entrySource(row.created_by),
  };
}

/**
 * Okutmayı yoklamaya işler. scanAt: okutmanın gerçek zamanı (çevrimdışı kuyruktan
 * gelenlerde geçmişte olabilir). Kuyruk eskiden yeniye gönderildiği için sıra korunur.
 */
async function processScan(uid: string, scanAt: Date): Promise<NfcScanResult> {
  const card = await findCard(uid);
  if (card == null) {
    await recordUnknown(uid);
    return { result: "unknown", uid };
  }
  const employeeId = card.employeeId;

  const employee = await findEmployeeById(employeeId);
  if (!card.active) {
    return { result: "disabled", uid, employeeId, name: employee?.name ?? "" };
  }
  if (!employee || (employee.active !== 1 && employee.active !== true)) {
    return { result: "inactive", employeeId, name: employee?.name ?? "" };
  }
  const name = employee.name;
  const honorific = employee.honorific ?? null;
  const at = scanAt.toISOString();
  const workDate = istanbulDateString(scanAt);

  const existing = await getEntryFor(employeeId, workDate);

  if (!existing) {
    const status = statusForCheckIn(scanAt);
    if (isPostgres()) {
      await getPool().query(
        `INSERT INTO shift_entries (employee_id, work_date, check_in_at, status, created_by)
         VALUES ($1, $2, $3, $4, 'nfc')
         ON CONFLICT (employee_id, work_date) DO NOTHING`,
        [employeeId, workDate, scanAt, status]
      );
    } else {
      getSqliteDb()
        .prepare(
          `INSERT OR IGNORE INTO shift_entries (employee_id, work_date, check_in_at, status, created_by)
           VALUES (?, ?, ?, ?, 'nfc')`
        )
        .run(employeeId, workDate, at, status);
    }
    const created = await getEntryFor(employeeId, workDate);
    if (!created) throw new Error("Mesai kaydı oluşturulamadı.");
    return { result: "checkin", employeeId, name, honorific, at, entry: await entryById(created.id) };
  }

  const checkInMs = new Date(existing.checkInAt).getTime();
  // Sıra dışı gelen (mevcut girişten daha erken) çevrimdışı okutma: girişi öne çek.
  if (scanAt.getTime() < checkInMs) {
    const status = statusForCheckIn(scanAt);
    if (isPostgres()) {
      await getPool().query(`UPDATE shift_entries SET check_in_at = $1, status = $2 WHERE id = $3`, [
        scanAt,
        status,
        existing.id,
      ]);
    } else {
      getSqliteDb()
        .prepare(`UPDATE shift_entries SET check_in_at = ?, status = ? WHERE id = ?`)
        .run(at, status, existing.id);
    }
    return { result: "checkin", employeeId, name, honorific, at, entry: await entryById(existing.id) };
  }

  const lastChange = new Date(existing.checkOutAt ?? existing.checkInAt).getTime();
  if (Math.abs(scanAt.getTime() - lastChange) < DUPLICATE_WINDOW_MS || scanAt.getTime() < lastChange) {
    return { result: "duplicate", employeeId, name, honorific, at };
  }

  const goingOut = existing.checkOutAt == null;
  if (isPostgres()) {
    await getPool().query(`UPDATE shift_entries SET check_out_at = $1 WHERE id = $2`, [
      goingOut ? scanAt : null,
      existing.id,
    ]);
  } else {
    getSqliteDb()
      .prepare(`UPDATE shift_entries SET check_out_at = ? WHERE id = ?`)
      .run(goingOut ? at : null, existing.id);
  }
  return {
    result: goingOut ? "checkout" : "checkin",
    employeeId,
    name,
    honorific,
    at,
    entry: await entryById(existing.id),
  };
}

/* ————————————————— Kayıp kart / geçmiş ————————————————— */

export async function setCardActive(uidRaw: unknown, active: boolean, note?: unknown): Promise<NfcCard[]> {
  await ensureTables();
  const uid = normalizeUid(uidRaw);
  if (!uid) throw new NfcCardError("Geçersiz kart UID'si.");
  const cleanNote = typeof note === "string" && note.trim() ? note.trim().slice(0, 200) : null;
  if (isPostgres()) {
    const r = await getPool().query(
      `UPDATE nfc_cards SET active = $1, disabled_at = $2, disabled_note = $3 WHERE uid = $4`,
      [active, active ? null : new Date(), active ? null : cleanNote, uid]
    );
    if (!r.rowCount) throw new NfcCardError("Kart bulunamadı.");
  } else {
    const r = getSqliteDb()
      .prepare(`UPDATE nfc_cards SET active = ?, disabled_at = ?, disabled_note = ? WHERE uid = ?`)
      .run(active ? 1 : 0, active ? null : new Date().toISOString(), active ? null : cleanNote, uid);
    if (!r.changes) throw new NfcCardError("Kart bulunamadı.");
  }
  return listCards();
}

export async function cardHistory(uidRaw: unknown, limit = 200): Promise<NfcScanEvent[]> {
  await ensureTables();
  const uid = normalizeUid(uidRaw);
  if (!uid) throw new NfcCardError("Geçersiz kart UID'si.");
  const rows: Row[] = isPostgres()
    ? (
        await getPool().query(`SELECT * FROM nfc_scan_events WHERE uid = $1 ORDER BY id DESC LIMIT $2`, [
          uid,
          limit,
        ])
      ).rows
    : (getSqliteDb()
        .prepare(`SELECT * FROM nfc_scan_events WHERE uid = ? ORDER BY id DESC LIMIT ?`)
        .all(uid, limit) as Row[]);
  return rows.map(mapEvent);
}

/* ————————————————— Panelden kart atama modu ————————————————— */

const ENROLL_WINDOW_MS = 2 * 60 * 1000;

export async function getEnrollment(): Promise<NfcEnrollment | null> {
  const raw = await getNfcEnrollRaw();
  if (!raw) return null;
  const employee = await findEmployeeById(raw.employeeId);
  if (!employee) return null;
  return { employeeId: raw.employeeId, employeeName: employee.name, expiresAt: raw.expiresAt };
}

export async function startEnrollment(employeeId: number): Promise<NfcEnrollment> {
  const employee = await findEmployeeById(employeeId);
  if (!employee) throw new NfcCardError("Personel bulunamadı.");
  const expiresAt = new Date(Date.now() + ENROLL_WINDOW_MS).toISOString();
  await setNfcEnrollRaw({ employeeId, expiresAt });
  return { employeeId, employeeName: employee.name, expiresAt };
}

export async function cancelEnrollment(): Promise<void> {
  await setNfcEnrollRaw(null);
}

/** Bekleyen atama varsa okutulan kartı o personele bağlar. Atama yoksa null döner. */
async function tryEnroll(uid: string): Promise<NfcScanResult | null> {
  const pending = await getEnrollment();
  if (!pending) return null;
  const card = await findCard(uid);
  if (card && card.employeeId !== pending.employeeId) {
    const owner = await findEmployeeById(card.employeeId);
    return { result: "enroll_conflict", uid, employeeId: card.employeeId, name: owner?.name ?? "" };
  }
  if (!card) await assignCard(uid, pending.employeeId);
  else if (!card.active) await setCardActive(uid, true);
  await cancelEnrollment();
  return { result: "enrolled", uid, employeeId: pending.employeeId, name: pending.employeeName };
}

/* ————————————————— Canlı test: olay kaydı ve cihaz durumu ————————————————— */

const MAX_EVENTS_KEPT = 50000;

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
  scannedAt: Date | null;
  offline: boolean;
}): Promise<void> {
  if (isPostgres()) {
    await getPool().query(
      `INSERT INTO nfc_scan_events (uid, result, employee_id, employee_name, device_id, test_mode, scanned_at, offline)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [e.uid, e.result, e.employeeId, e.employeeName, e.deviceId, e.testMode, e.scannedAt, e.offline]
    );
    await getPool().query(
      `DELETE FROM nfc_scan_events WHERE id <= (SELECT MAX(id) FROM nfc_scan_events) - $1`,
      [MAX_EVENTS_KEPT]
    );
    return;
  }
  const d = getSqliteDb();
  d.prepare(
    `INSERT INTO nfc_scan_events (uid, result, employee_id, employee_name, device_id, test_mode, scanned_at, offline)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    e.uid,
    e.result,
    e.employeeId,
    e.employeeName,
    e.deviceId,
    e.testMode ? 1 : 0,
    e.scannedAt ? e.scannedAt.toISOString() : null,
    e.offline ? 1 : 0
  );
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
/** Cihazın gönderdiği zaman bilgisinden okutma anını çıkarır. null = bilinmiyor. */
function resolveScanTime(timing: ScanTiming, now: Date): { at: Date | null; offline: boolean } {
  if (timing.timeUnknown === true) return { at: null, offline: true };
  const epoch = Number(timing.scannedAtEpoch);
  const age = Number(timing.ageMs);
  let at: Date | null = null;
  if (timing.scannedAtEpoch != null && Number.isFinite(epoch) && epoch > 1_600_000_000) {
    at = new Date(epoch * 1000);
  } else if (timing.ageMs != null && Number.isFinite(age) && age >= 0) {
    at = new Date(now.getTime() - age);
  } else {
    return { at: now, offline: false };
  }
  // Cihaz saati biraz ileride olabilir; geleceği şimdiye çek, çok eskiyi reddet.
  if (at.getTime() > now.getTime()) at = now;
  if (now.getTime() - at.getTime() > MAX_OFFLINE_AGE_MS) {
    throw new NfcCardError("Okutma 7 günden eski, kabul edilmedi.");
  }
  return { at, offline: now.getTime() - at.getTime() > 30 * 1000 };
}

/**
 * Cihazdan gelen okutma. Test modu açıksa yoklamaya hiçbir şey yazılmaz;
 * yalnızca kimin kartı olduğu söylenir ve canlı test ekranına düşer.
 * Çevrimdışı kuyruktan gelenlerde zaman bilgisi timing ile gelir.
 */
export async function handleScan(
  uidRaw: unknown,
  device: Partial<DeviceInfo> = {},
  timing: ScanTiming = {}
): Promise<NfcScanResult> {
  await ensureTables();
  const uid = normalizeUid(uidRaw);
  if (!uid) throw new NfcCardError("Geçersiz kart UID'si.");
  const deviceId = cleanDeviceInfo(device).deviceId;
  const testMode = await getNfcTestMode();
  const now = new Date();
  const { at, offline } = resolveScanTime(timing, now);

  const enrolled = offline ? null : await tryEnroll(uid);

  let result: NfcScanResult;
  if (enrolled) {
    result = enrolled;
  } else if (at == null) {
    // Zamanı bilinmeyen okutma yoklamaya yazılamaz; canlı test listesinde görünür,
    // yönetici gerekirse Yoklama'dan elle ekler.
    const owner = await cardOwner(uid);
    result = { result: "notime", uid, employeeId: owner?.id ?? null, name: owner?.name ?? null };
  } else if (testMode) {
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
    result = await processScan(uid, at);
  }

  const employeeId = "employeeId" in result ? result.employeeId : null;
  const employeeName = "name" in result ? result.name : null;
  await logEvent({
    uid,
    result: result.result,
    employeeId,
    employeeName,
    deviceId,
    testMode,
    scannedAt: at,
    offline,
  });
  await touchDevice(device, `${result.result} ${uid}${offline ? " (çevrimdışı)" : ""}`);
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
  return rows.map(mapEvent);
}

function mapEvent(r: Row): NfcScanEvent {
  return {
    id: Number(r.id),
    createdAt: toIso(r.created_at),
    uid: String(r.uid),
    result: String(r.result),
    employeeId: r.employee_id == null ? null : Number(r.employee_id),
    employeeName: r.employee_name == null ? null : String(r.employee_name),
    deviceId: r.device_id == null ? null : String(r.device_id),
    testMode: r.test_mode === 1 || r.test_mode === true,
    scannedAt: r.scanned_at == null ? null : toIso(r.scanned_at),
    offline: r.offline === 1 || r.offline === true,
  };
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
