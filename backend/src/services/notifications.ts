import { getPool, isPostgres } from "../lib/database";
import { db as getSqliteDb } from "./db-sqlite";
import { istanbulDateString, maghribCutoffUTC } from "../lib/sunset";
import { istanbulDateTimeToUtc } from "../lib/attendance";
import { listAttendance } from "./shifts";
import { listDevices } from "./nfcCards";
import { getNotifySettings } from "./settings";
import type { EntrySource } from "../types/shift";

/*
  Telegram bildirimleri. Kurulum (backend .env / Railway Variables):
    TELEGRAM_BOT_TOKEN = @BotFather'dan alınan token
    TELEGRAM_CHAT_ID   = mesajların gideceği kişi veya grup id'si
  Her bildirim bir kez gönderilir (notify_log tablosu tekrarı engeller).
*/

/** Vardiya saatinden bu kadar dakika sonra hâlâ giriş yoksa "gelmedi" bildirimi. */
const ABSENT_GRACE_MIN = 15;
/** Cihaz bu kadar süre sinyal vermezse çevrimdışı sayılır. */
const DEVICE_OFFLINE_MIN = 10;
/** Geç giriş bildirimi yalnızca son bu kadar dakikadaki girişler için (eski kayıtlar için spam olmasın). */
const LATE_LOOKBACK_MIN = 60;

const SOURCE_LABEL: Record<EntrySource, string> = { card: "kart", code: "kod", admin: "elle" };

export function telegramConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim());
}

export async function sendTelegram(text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) throw new Error("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID tanımlı değil.");
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { description?: string };
    throw new Error(`Telegram hatası (${res.status}): ${body.description ?? "bilinmiyor"}`);
  }
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function hm(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" });
}

/* ————————————————— Tekrar engeli ————————————————— */

let ready: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      if (isPostgres()) {
        await getPool().query(`CREATE TABLE IF NOT EXISTS notify_log (
          key TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
        return;
      }
      getSqliteDb().exec(`CREATE TABLE IF NOT EXISTS notify_log (
        key TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

/** Anahtar ilk kez görülüyorsa kaydeder ve true döner. */
async function claim(key: string): Promise<boolean> {
  if (isPostgres()) {
    const r = await getPool().query(
      `INSERT INTO notify_log (key) VALUES ($1) ON CONFLICT (key) DO NOTHING`,
      [key]
    );
    return (r.rowCount ?? 0) > 0;
  }
  const r = getSqliteDb().prepare(`INSERT OR IGNORE INTO notify_log (key) VALUES (?)`).run(key);
  return r.changes > 0;
}

async function pruneOld(): Promise<void> {
  if (isPostgres()) {
    await getPool().query(`DELETE FROM notify_log WHERE created_at < NOW() - INTERVAL '45 days'`);
    return;
  }
  getSqliteDb().prepare(`DELETE FROM notify_log WHERE created_at < datetime('now', '-45 days')`).run();
}

/* ————————————————— Kontroller ————————————————— */

/** Cihaz çevrimdışı bildirimi gönderildiyse, geri geldiğinde haber vermek için. */
const offlineNotified = new Map<string, string>();

export async function runNotificationChecks(now = new Date()): Promise<string[]> {
  if (!telegramConfigured()) return [];
  await ensureTable();
  const settings = await getNotifySettings();
  const today = istanbulDateString(now);
  const rows = await listAttendance({ from: today, to: today });
  const fullOff = rows.some((r) => r.off?.type === "full");
  const cutoff = maghribCutoffUTC(today);
  const sent: string[] = [];

  const send = async (text: string) => {
    await sendTelegram(text);
    sent.push(text);
  };

  // 1) Geç giriş
  if (settings.late) {
    const lines: string[] = [];
    for (const r of rows) {
      if (!r.entry || !r.isLate) continue;
      if (now.getTime() - new Date(r.entry.checkInAt).getTime() > LATE_LOOKBACK_MIN * 60000) continue;
      if (!(await claim(`late|${today}|${r.employeeId}`))) continue;
      lines.push(
        `• ${esc(r.employeeName)} — ${hm(r.entry.checkInAt)} (+${r.lateMinutes} dk, ${SOURCE_LABEL[r.entry.source]})`
      );
    }
    if (lines.length) await send(`🕘 <b>Geç giriş</b>\n${lines.join("\n")}`);
  }

  // 2) Vardiya saati geçti, hâlâ giriş yok
  if (settings.absent && !fullOff && now < cutoff) {
    const lines: string[] = [];
    for (const r of rows) {
      if (r.entry || r.status !== "absent" || r.excuse) continue;
      let limit: Date;
      try {
        limit = istanbulDateTimeToUtc(today, r.expectedStart);
      } catch {
        continue;
      }
      if (now.getTime() < limit.getTime() + ABSENT_GRACE_MIN * 60000) continue;
      if (!(await claim(`absent|${today}|${r.employeeId}`))) continue;
      lines.push(`• ${esc(r.employeeName)} (vardiya ${r.expectedStart})`);
    }
    if (lines.length) await send(`⏰ <b>Henüz giriş yapmayanlar</b>\n${lines.join("\n")}`);
  }

  // 3) Akşam ezanına kadar çıkış okutmayanlar (sistem otomatik kapattı)
  if (settings.noCheckout && now.getTime() > cutoff.getTime() + 2 * 60000) {
    const lines: string[] = [];
    for (const r of rows) {
      if (!r.entry) continue;
      const out = r.entry.checkOutAt ? new Date(r.entry.checkOutAt).getTime() : null;
      const autoClosed = out == null || Math.abs(out - cutoff.getTime()) < 60000;
      if (!autoClosed) continue;
      if (!(await claim(`nocheckout|${today}|${r.employeeId}`))) continue;
      lines.push(`• ${esc(r.employeeName)} (giriş ${hm(r.entry.checkInAt)})`);
    }
    if (lines.length) {
      await send(
        `🚪 <b>Çıkış okutmayanlar</b> — akşam ezanında (${hm(cutoff)}) otomatik kapatıldı\n${lines.join("\n")}`
      );
    }
  }

  // 4) Kart okuyucu çevrimdışı (mesai saatinde, izin günü değilse)
  if (settings.deviceOffline && !fullOff) {
    const earliest = rows.reduce<Date | null>((min, r) => {
      try {
        const t = istanbulDateTimeToUtc(today, r.expectedStart);
        return !min || t < min ? t : min;
      } catch {
        return min;
      }
    }, null);
    const workStart = earliest ? new Date(earliest.getTime() - 60 * 60000) : null;
    const inWorkHours = workStart != null && now >= workStart && now < cutoff;

    for (const d of await listDevices()) {
      const silentMin = (now.getTime() - new Date(d.lastSeenAt).getTime()) / 60000;
      if (silentMin > DEVICE_OFFLINE_MIN) {
        if (!inWorkHours) continue;
        if (!(await claim(`offline|${d.deviceId}|${d.lastSeenAt}`))) continue;
        offlineNotified.set(d.deviceId, d.lastSeenAt);
        await send(
          `📡 <b>Kart okuyucu çevrimdışı</b>: ${esc(d.deviceId)}\nSon sinyal ${hm(d.lastSeenAt)} (${Math.round(silentMin)} dk önce). Okutmalar cihazda saklanır, bağlantı gelince gönderilir.`
        );
      } else if (offlineNotified.has(d.deviceId)) {
        offlineNotified.delete(d.deviceId);
        await send(`✅ <b>Kart okuyucu tekrar çevrimiçi</b>: ${esc(d.deviceId)}`);
      }
    }
  }

  if (now.getUTCHours() === 0 && now.getUTCMinutes() < 10) await pruneOld().catch(() => {});
  return sent;
}
