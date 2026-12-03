import { Router } from "express";
import { requireAdmin } from "../middleware/adminAuth";
import { getAuditContext } from "../lib/auditContext";
import { logAuditFromContext } from "../services/audit";
import {
  NfcCardError,
  assignCard,
  clearEvents,
  dismissUnknown,
  employeeOptions,
  listCards,
  listDevices,
  listEvents,
  listUnknownScans,
  normalizeUid,
  removeCard,
} from "../services/nfcCards";
import { getNfcTestMode, setNfcTestMode } from "../services/settings";

const router = Router();
router.use(requireAdmin);

function sendError(res: import("express").Response, err: unknown, fallback: string) {
  const status = err instanceof NfcCardError ? 400 : 500;
  res.status(status).json({ error: err instanceof Error ? err.message : fallback });
}

/** Sayfanın ihtiyaç duyduğu her şey tek istekte: kartlar, tanımsız okutmalar, personeller. */
router.get("/", async (_req, res) => {
  try {
    const [cards, unknown, employees] = await Promise.all([
      listCards(),
      listUnknownScans(),
      employeeOptions(),
    ]);
    res.json({ cards, unknown, employees });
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
    const [events, devices, testMode] = await Promise.all([
      listEvents(after, 50),
      listDevices(),
      getNfcTestMode(),
    ]);
    res.json({ events, devices, testMode, serverTime: new Date().toISOString() });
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
