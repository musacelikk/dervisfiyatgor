import { Router } from "express";
import { requireAdmin } from "../middleware/adminAuth";
import { getAuditContext } from "../lib/auditContext";
import { logAuditFromContext } from "../services/audit";
import {
  NfcCardError,
  assignCard,
  dismissUnknown,
  employeeOptions,
  listCards,
  listUnknownScans,
  normalizeUid,
  removeCard,
} from "../services/nfcCards";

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

export default router;
