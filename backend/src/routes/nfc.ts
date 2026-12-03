import crypto from "crypto";
import { Router, type Request } from "express";
import { getAuditContext } from "../lib/auditContext";
import { logAuditFromContext } from "../services/audit";
import {
  NfcCardError,
  getEnrollment,
  handleScan,
  touchDevice,
  type DeviceInfo,
} from "../services/nfcCards";
import { getNfcTestMode } from "../services/settings";

/** Dükkandaki ESP32 + PN532 kart okuyucunun çağırdığı uç.
 *  Yetki: "X-Device-Key" başlığı = backend .env içindeki NFC_DEVICE_KEY. */
const router = Router();

function deviceAuthorized(req: Request): boolean | null {
  const secret = process.env.NFC_DEVICE_KEY?.trim();
  if (!secret) return null;
  const key = req.headers["x-device-key"];
  if (typeof key !== "string") return false;
  const a = Buffer.from(key);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function rejectUnauthorized(req: Request, res: import("express").Response): boolean {
  const auth = deviceAuthorized(req);
  if (auth === null) {
    res.status(503).json({ error: "NFC_DEVICE_KEY yapılandırılmamış." });
    return true;
  }
  if (!auth) {
    res.status(401).json({ error: "Geçersiz cihaz anahtarı." });
    return true;
  }
  return false;
}

function deviceInfo(req: Request): Partial<DeviceInfo> {
  const b = req.body ?? {};
  return {
    deviceId: b.deviceId,
    ip: b.ip,
    rssi: b.rssi,
    firmware: b.firmware,
    uptimeS: b.uptimeS,
  };
}

/** Cihaz dakikada bir çağırır: canlı test sayfasında "çevrimiçi" görünmesi için. */
router.post("/ping", async (req, res) => {
  if (rejectUnauthorized(req, res)) return;
  try {
    await touchDevice(deviceInfo(req));
    const [enroll, testMode] = await Promise.all([getEnrollment(), getNfcTestMode()]);
    // Cihaz bekleme ekranında "Kart tanımlama modu" / "TEST" gösterebilsin diye
    res.json({
      ok: true,
      serverTime: new Date().toISOString(),
      testMode,
      enrollFor: enroll?.employeeName ?? null,
      enrollExpiresAt: enroll?.expiresAt ?? null,
    });
  } catch (err) {
    console.error("NFC ping hatası:", err);
    res.status(500).json({ error: "Ping kaydedilemedi." });
  }
});

router.post("/scan", async (req, res) => {
  if (rejectUnauthorized(req, res)) return;

  const deviceId = typeof req.body?.deviceId === "string" ? req.body.deviceId.slice(0, 40) : "nfc";
  const ctx = getAuditContext(req, "system");

  try {
    const result = await handleScan(req.body?.uid, deviceInfo(req), {
      scannedAtEpoch: req.body?.scannedAtEpoch,
      ageMs: req.body?.ageMs,
      timeUnknown: req.body?.timeUnknown,
    });

    if (result.result === "checkin" || result.result === "checkout") {
      logAuditFromContext(
        { ...ctx, actorType: "employee", actorId: String(result.employeeId), actorName: result.name },
        {
          action: result.result === "checkin" ? "shift.checkin" : "shift.checkout",
          resourceType: "shift",
          resourceId: String(result.entry.id),
          message: `${result.result === "checkin" ? "Mesai başladı" : "Mesai bitti"} (kart): ${result.name}`,
          metadata: { source: "nfc", deviceId },
        }
      );
    } else if (result.result === "unknown") {
      logAuditFromContext(ctx, {
        action: "nfc.unknown_card",
        resourceType: "nfc",
        resourceId: result.uid,
        message: `Tanımsız kart okutuldu: ${result.uid}`,
        metadata: { deviceId },
        success: false,
      });
    }

    res.json(result);
  } catch (err) {
    if (err instanceof NfcCardError) {
      res.status(400).json({ error: err.message });
      return;
    }
    console.error("NFC okutma hatası:", err);
    res.status(500).json({ error: "Kart işlenemedi." });
  }
});

export default router;
