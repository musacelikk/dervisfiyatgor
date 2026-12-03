import { Router } from "express";
import { requireAdmin } from "../middleware/adminAuth";
import { getAuditContext } from "../lib/auditContext";
import { logAuditFromContext } from "../services/audit";
import {
  NfcCardError,
  assignCard,
  cancelEnrollment,
  cardHistory,
  clearEvents,
  dismissUnknown,
  employeeOptions,
  getEnrollment,
  listCards,
  listDevices,
  listEvents,
  listUnknownScans,
  normalizeUid,
  removeCard,
  setCardActive,
  startEnrollment,
} from "../services/nfcCards";
import {
  getNfcTestMode,
  getNotifySettings,
  setNfcTestMode,
  setNotifySettings,
} from "../services/settings";
import { runNotificationChecks, sendTelegram, telegramConfigured } from "../services/notifications";

const router = Router();
router.use(requireAdmin);

function sendError(res: import("express").Response, err: unknown, fallback: string) {
  const status = err instanceof NfcCardError ? 400 : 500;
  res.status(status).json({ error: err instanceof Error ? err.message : fallback });
}

/** Sayfanın ihtiyaç duyduğu her şey tek istekte: kartlar, tanımsız okutmalar, personeller. */
router.get("/", async (_req, res) => {
  try {
    const [cards, unknown, employees, enrollment] = await Promise.all([
      listCards(),
      listUnknownScans(),
      employeeOptions(),
      getEnrollment(),
    ]);
    res.json({ cards, unknown, employees, enrollment });
  } catch (err) {
    sendError(res, err, "Kartlar yüklenemedi.");
  }
});

router.post("/cards", async (req, res) => {
  const employeeId = Number(req.body?.employeeId);
  if (!Number.isInteger(employeeId) || employeeId <= 0) {
    res.status(400).json({ error: "Personel seçin." });
    return;
  }
  try {
    const cards = await assignCard(req.body?.uid, employeeId);
    const uid = normalizeUid(req.body?.uid);
    const card = cards.find((c) => c.uid === uid);
    logAuditFromContext(getAuditContext(req), {
      action: "nfc.card_assign",
      resourceType: "nfc",
      resourceId: uid ?? undefined,
      message: `Kart tanımlandı: ${uid} → ${card?.employeeName ?? employeeId}`,
      metadata: { employeeId },
    });
    res.json({ cards, unknown: await listUnknownScans() });
  } catch (err) {
    sendError(res, err, "Kart tanımlanamadı.");
  }
});

router.delete("/cards/:uid", async (req, res) => {
  try {
    const cards = await removeCard(req.params.uid);
    logAuditFromContext(getAuditContext(req), {
      action: "nfc.card_remove",
      resourceType: "nfc",
      resourceId: normalizeUid(req.params.uid) ?? undefined,
      message: `Kart kaldırıldı: ${normalizeUid(req.params.uid)}`,
    });
    res.json({ cards });
  } catch (err) {
    sendError(res, err, "Kart kaldırılamadı.");
  }
});

/** Kayıp/iptal: active=false → okutulursa yoklamaya yazılmaz. */
router.patch("/cards/:uid", async (req, res) => {
  const active = req.body?.active === true;
  try {
    const cards = await setCardActive(req.params.uid, active, req.body?.note);
    const uid = normalizeUid(req.params.uid);
    const card = cards.find((c) => c.uid === uid);
    logAuditFromContext(getAuditContext(req), {
      action: active ? "nfc.card_enable" : "nfc.card_disable",
      resourceType: "nfc",
      resourceId: uid ?? undefined,
      message: `Kart ${active ? "yeniden etkinleştirildi" : "iptal edildi (kayıp)"}: ${uid} (${card?.employeeName ?? "?"})`,
    });
    res.json({ cards });
  } catch (err) {
    sendError(res, err, "Kart güncellenemedi.");
  }
});

router.get("/cards/:uid/history", async (req, res) => {
  try {
    res.json({ events: await cardHistory(req.params.uid) });
  } catch (err) {
    sendError(res, err, "Kart geçmişi yüklenemedi.");
  }
});

/** "Sıradaki kartı X'e ata": 2 dakika içinde okutulan ilk kart bu personele bağlanır. */
router.post("/enroll", async (req, res) => {
  const employeeId = Number(req.body?.employeeId);
  if (!Number.isInteger(employeeId) || employeeId <= 0) {
    res.status(400).json({ error: "Personel seçin." });
    return;
  }
  try {
    const enrollment = await startEnrollment(employeeId);
    logAuditFromContext(getAuditContext(req), {
      action: "nfc.enroll_start",
      resourceType: "nfc",
      message: `Kart atama modu başlatıldı: ${enrollment.employeeName}`,
    });
    res.json({ enrollment });
  } catch (err) {
    sendError(res, err, "Kart atama modu başlatılamadı.");
  }
});

router.delete("/enroll", async (_req, res) => {
  try {
    await cancelEnrollment();
    res.json({ enrollment: null });
  } catch (err) {
    sendError(res, err, "İptal edilemedi.");
  }
});

/* ————— Telegram bildirimleri ————— */

router.get("/notify", async (_req, res) => {
  try {
    res.json({ configured: telegramConfigured(), settings: await getNotifySettings() });
  } catch (err) {
    sendError(res, err, "Bildirim ayarları yüklenemedi.");
  }
});

router.put("/notify", async (req, res) => {
  try {
    const settings = await setNotifySettings(req.body ?? {});
    res.json({ configured: telegramConfigured(), settings });
  } catch (err) {
    sendError(res, err, "Bildirim ayarları kaydedilemedi.");
  }
});

router.post("/notify/test", async (_req, res) => {
  if (!telegramConfigured()) {
    res.status(400).json({
      error: "Telegram ayarlı değil. Backend'e TELEGRAM_BOT_TOKEN ve TELEGRAM_CHAT_ID ekleyin.",
    });
    return;
  }
  try {
    await sendTelegram("✅ Derviş yoklama bildirimleri çalışıyor. Bu bir test mesajıdır.");
    // Bekleyen gerçek bildirim varsa hemen gönder
    const sent = await runNotificationChecks();
    res.json({ ok: true, sent: sent.length });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Mesaj gönderilemedi." });
  }
});

router.delete("/unknown/:uid", async (req, res) => {
  try {
    res.json({ unknown: await dismissUnknown(req.params.uid) });
  } catch (err) {
    sendError(res, err, "Kayıt silinemedi.");
  }
});

/** Canlı test ekranı: cihaz durumu + son okutmalar. ?after=<id> ile yalnızca yeniler. */
router.get("/live", async (req, res) => {
  const afterRaw = Number(req.query.after);
  const after = Number.isInteger(afterRaw) && afterRaw > 0 ? afterRaw : 0;
  try {
    const [events, devices, testMode, enrollment] = await Promise.all([
      listEvents(after, 50),
      listDevices(),
      getNfcTestMode(),
      getEnrollment(),
    ]);
    res.json({ events, devices, testMode, enrollment, serverTime: new Date().toISOString() });
  } catch (err) {
    sendError(res, err, "Canlı veriler yüklenemedi.");
  }
});

router.put("/test-mode", async (req, res) => {
  const enabled = req.body?.enabled === true;
  try {
    await setNfcTestMode(enabled);
    logAuditFromContext(getAuditContext(req), {
      action: "nfc.test_mode",
      resourceType: "nfc",
      message: `NFC test modu ${enabled ? "açıldı" : "kapatıldı"}`,
    });
    res.json({ testMode: enabled });
  } catch (err) {
    sendError(res, err, "Test modu değiştirilemedi.");
  }
});

router.delete("/events", async (_req, res) => {
  try {
    await clearEvents();
    res.json({ events: [] });
  } catch (err) {
    sendError(res, err, "Kayıtlar silinemedi.");
  }
});

export default router;
