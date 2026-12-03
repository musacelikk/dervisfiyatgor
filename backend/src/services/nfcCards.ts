import { getPool, isPostgres } from "../lib/database";
import { db as getSqliteDb } from "./db-sqlite";
import { istanbulDateString } from "../lib/sunset";
import { statusForCheckIn } from "../lib/attendance";
import { findEmployeeById, listEmployees } from "./employees";
import { getTodayEntry } from "./shifts";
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
  | { result: "inactive"; employeeId: number; name: string };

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
export async function handleScan(uidRaw: unknown): Promise<NfcScanResult> {
  await ensureTables();
  const uid = normalizeUid(uidRaw);
  if (!uid) throw new NfcCardError("Geçersiz kart UID'si.");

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
