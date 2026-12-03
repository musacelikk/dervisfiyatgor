"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { clearNfcEvents, fetchNfcLive, setNfcTestMode } from "@/lib/nfc-api";
import type { NfcDevice, NfcEnrollment, NfcScanEvent } from "@/types/nfc";
import AdminPageHeader from "./AdminPageHeader";
import NfcTabs from "./NfcTabs";

const POLL_MS = 2000;
/** Cihaz dakikada bir ping atar; bu süreden uzun sessizlik = çevrimdışı. */
const ONLINE_WINDOW_MS = 90 * 1000;
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

type ResultStyle = { label: string; bg: string; fg: string };

function resultStyle(event: NfcScanEvent): ResultStyle {
  switch (event.result) {
    case "checkin":
      return { label: "Giriş", bg: "#dcfce7", fg: "#166534" };
    case "checkout":
      return { label: "Çıkış", bg: "#dbeafe", fg: "#1e40af" };
    case "duplicate":
      return { label: "Tekrar okutma", bg: "#f4f4f5", fg: "#52525b" };
    case "unknown":
      return { label: "Tanımsız kart", bg: "#fef3c7", fg: "#92400e" };
    case "inactive":
      return { label: "Pasif hesap", bg: "#fee2e2", fg: "#991b1b" };
    case "test":
      return event.employeeName
        ? { label: "Test · tanımlı", bg: "#ede9fe", fg: "#5b21b6" }
        : { label: "Test · tanımsız", bg: "#fef3c7", fg: "#92400e" };
    case "disabled":
      return { label: "İptal kart!", bg: "#fee2e2", fg: "#991b1b" };
    case "enrolled":
      return { label: "Kart tanımlandı", bg: "#ede9fe", fg: "#5b21b6" };
    case "enroll_conflict":
      return { label: "Kart başkasına ait", bg: "#fee2e2", fg: "#991b1b" };
    case "notime":
      return { label: "Saati bilinmiyor", bg: "#fee2e2", fg: "#991b1b" };
    default:
      return { label: event.result, bg: "#f4f4f5", fg: "#52525b" };
  }
}

function Badge({ style }: { style: ResultStyle }) {
  return (
    <span
      style={{
        background: style.bg,
        color: style.fg,
        borderRadius: 999,
        padding: "0.15rem 0.6rem",
        fontSize: "0.75rem",
        fontWeight: 600,
        whiteSpace: "nowrap",
      }}
    >
      {style.label}
    </span>
  );
}

function timeOf(iso: string, withSeconds = true): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("tr-TR", {
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" } : {}),
    timeZone: "Europe/Istanbul",
  });
}

function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} sn önce`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} dk önce`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} saat önce`;
  return `${Math.round(h / 24)} gün önce`;
}

function signalText(rssi: number | null): string {
  if (rssi == null) return "—";
  const quality = rssi >= -60 ? "çok iyi" : rssi >= -70 ? "iyi" : rssi >= -80 ? "zayıf" : "çok zayıf";
  return `${rssi} dBm (${quality})`;
}

function uptimeText(s: number | null): string {
  if (s == null) return "—";
  if (s < 60) return `${s} sn`;
  if (s < 3600) return `${Math.floor(s / 60)} dk`;
  return `${Math.floor(s / 3600)} sa ${Math.floor((s % 3600) / 60)} dk`;
}

function DeviceCard({ device, skewMs, now }: { device: NfcDevice; skewMs: number; now: number }) {
  const sinceMs = now + skewMs - new Date(device.lastSeenAt).getTime();
  const online = sinceMs < ONLINE_WINDOW_MS;
  return (
    <div className="category-row" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
      <div style={{ minWidth: "12rem" }}>
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            style={{
              width: 10,
              height: 10,
              borderRadius: 999,
              background: online ? "#16a34a" : "#a1a1aa",
              display: "inline-block",
            }}
          />
          <span className="category-name">{device.deviceId}</span>
          <span className={`admin-status-pill ${online ? "admin-status-pill-ok" : "admin-status-pill-off"}`}>
            {online ? "Çevrimiçi" : "Çevrimdışı"}
          </span>
        </div>
        <div className="admin-muted text-xs mt-1">Son sinyal: {agoText(sinceMs)}</div>
      </div>
      <dl
        className="text-sm"
        style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "0.15rem 0.75rem", margin: 0 }}
      >
        <dt className="admin-muted">Wi-Fi sinyali</dt>
        <dd style={{ margin: 0 }}>{signalText(device.rssi)}</dd>
        <dt className="admin-muted">IP</dt>
        <dd style={{ margin: 0 }} className="font-mono">{device.ip ?? "—"}</dd>
        <dt className="admin-muted">Yazılım</dt>
        <dd style={{ margin: 0 }}>{device.firmware ?? "—"}</dd>
        <dt className="admin-muted">Açık kalma</dt>
        <dd style={{ margin: 0 }}>{uptimeText(device.uptimeS)}</dd>
        <dt className="admin-muted">Son olay</dt>
        <dd style={{ margin: 0 }} className="font-mono">{device.lastEvent ?? "—"}</dd>
      </dl>
    </div>
  );
}

export default function NfcLivePage() {
  const [events, setEvents] = useState<NfcScanEvent[]>([]);
  const [devices, setDevices] = useState<NfcDevice[]>([]);
  const [testMode, setTestMode] = useState(false);
  const [enrollment, setEnrollment] = useState<NfcEnrollment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [freshIds, setFreshIds] = useState<Set<number>>(new Set());
  const [skewMs, setSkewMs] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const lastIdRef = useRef(0);

  const poll = useCallback(async () => {
    try {
      const data = await fetchNfcLive(lastIdRef.current);
      setDevices(data.devices);
      setTestMode(data.testMode);
      setEnrollment(data.enrollment ?? null);
      setSkewMs(new Date(data.serverTime).getTime() - Date.now());
      if (data.events.length) {
        const first = lastIdRef.current === 0;
        lastIdRef.current = Math.max(lastIdRef.current, ...data.events.map((e) => e.id));
        setEvents((prev) => [...data.events, ...prev].slice(0, 100));
        if (!first) {
          const ids = new Set(data.events.map((e) => e.id));
          setFreshIds(ids);
          setTimeout(() => setFreshIds(new Set()), 2500);
        }
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Canlı veriler yüklenemedi.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void poll();
    const timer = setInterval(() => {
      setNow(Date.now());
      void poll();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [poll]);

  const toggleTestMode = async () => {
    setBusy(true);
    try {
      setTestMode((await setNfcTestMode(!testMode)).testMode);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test modu değiştirilemedi.");
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (!confirm("Canlı test listesindeki tüm okutma kayıtları silinsin mi?\n\nYoklama kayıtları etkilenmez.")) return;
    setBusy(true);
    try {
      await clearNfcEvents();
      setEvents([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kayıtlar silinemedi.");
    } finally {
      setBusy(false);
    }
  };

  const last = events[0];
  const lastStyle = last ? resultStyle(last) : null;

  return (
    <div className="admin-page admin-page-wide">
      <AdminPageHeader
        title="NFC canlı test"
        description="Kart okuyucuyu canlı izleyin."
        actions={
          <button type="button" className="admin-btn-secondary" onClick={() => void handleClear()} disabled={busy}>
            Listeyi temizle
          </button>
        }
      />
      <NfcTabs />

      {error && <div className="admin-alert admin-alert-error mt-4">{error}</div>}
      {enrollment && (
        <div className="admin-alert admin-alert-warn mt-4">
          Kart atama modu açık: okutulacak ilk kart <b>{enrollment.employeeName}</b> personeline
          tanımlanacak.
        </div>
      )}

      {/* Test modu */}
      <section className="admin-card settings-section mt-4">
        <div className="flex flex-wrap items-center gap-3">
          <div style={{ flex: "1 1 18rem" }}>
            <h2 className="text-base font-semibold">
              Test modu{" "}
              <span className={`admin-status-pill ${testMode ? "admin-status-pill-ok" : "admin-status-pill-off"}`}>
                {testMode ? "Açık" : "Kapalı"}
              </span>
            </h2>
            <p className="settings-section-desc">
              {testMode
                ? "Okutmalar yoklamaya YAZILMIYOR. Cihaz yalnızca kartın kime ait olduğunu gösteriyor. Denemeler bitince kapatmayı unutmayın."
                : "Okutmalar gerçek giriş-çıkış olarak Yoklama'ya yazılıyor. Deneme yapacaksanız test modunu açın."}
            </p>
          </div>
          <button
            type="button"
            className={testMode ? "admin-btn-secondary" : "admin-btn-primary"}
            onClick={() => void toggleTestMode()}
            disabled={busy}
          >
            {testMode ? "Test modunu kapat" : "Test modunu aç"}
          </button>
        </div>
      </section>

      {/* Son okutma — cihaz ekranının bir kopyası gibi */}
      <section className="admin-card settings-section">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">Son okutma</h2>
        </div>
        {loading ? (
          <p className="admin-muted text-sm">Yükleniyor…</p>
        ) : !last || !lastStyle ? (
          <p className="admin-muted text-sm">Henüz okutma yok. Okuyucuya bir kart yaklaştırın.</p>
        ) : (
          <div
            style={{
              border: `2px solid ${lastStyle.fg}`,
              background: lastStyle.bg,
              borderRadius: 16,
              padding: "1.25rem",
              textAlign: "center",
              transition: "transform 0.2s",
              transform: freshIds.has(last.id) ? "scale(1.02)" : "none",
            }}
          >
            <div style={{ color: lastStyle.fg, fontSize: "1.75rem", fontWeight: 700 }}>{lastStyle.label}</div>
            <div style={{ fontSize: "1.25rem", fontWeight: 600, marginTop: 4 }}>
              {last.employeeName ?? "Kart kimseye tanımlı değil"}
            </div>
            <div className="font-mono admin-muted mt-1">{last.uid}</div>
            <div className="admin-muted text-sm mt-1">
              {timeOf(last.scannedAt ?? last.createdAt)} ·{" "}
              {agoText(now + skewMs - new Date(last.scannedAt ?? last.createdAt).getTime())}
              {last.offline && " · çevrimdışı kayıt"}
            </div>
            {!last.employeeName && (
              <Link href="/admin/kartlar" className="admin-btn-primary mt-3 inline-block">
                Bu kartı tanımla
              </Link>
            )}
          </div>
        )}
      </section>

      {/* Cihazlar */}
      <section className="admin-card settings-section">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">Cihaz durumu</h2>
          <p className="settings-section-desc">
            Cihaz dakikada bir sinyal gönderir; 90 saniyedir ses gelmiyorsa çevrimdışı görünür.
          </p>
        </div>
        {loading ? (
          <p className="admin-muted text-sm">Yükleniyor…</p>
        ) : devices.length === 0 ? (
          <div className="admin-alert admin-alert-warn">
            Henüz hiçbir cihaz bağlanmadı. Kontrol edin:
            <ul className="mt-2 list-disc pl-5 text-sm">
              <li>ESP32 Wi-Fi&apos;ye bağlı mı (ekranın sağ üstünde &quot;WiFi ok&quot;)?</li>
              <li>
                Koddaki adres: <span className="font-mono">{API_URL}/api/nfc/scan</span>
              </li>
              <li>Koddaki DEVICE_KEY ile backend&apos;deki NFC_DEVICE_KEY aynı mı?</li>
            </ul>
          </div>
        ) : (
          <div className="category-list">
            {devices.map((d) => (
              <DeviceCard key={d.deviceId} device={d} skewMs={skewMs} now={now} />
            ))}
          </div>
        )}
      </section>

      {/* Akış */}
      <section className="admin-card settings-section">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">Okutma akışı</h2>
          <p className="settings-section-desc">
            Her 2 saniyede güncellenir. Son 100 okutma gösterilir. İnternet kesikken yapılan okutmalar
            cihazda saklanır ve bağlantı gelince gerçek saatleriyle &quot;çevrimdışı&quot; etiketiyle düşer.
            &quot;Saati bilinmiyor&quot; olanlar yoklamaya yazılamadı; gerekirse Yoklama&apos;dan elle ekleyin.
          </p>
        </div>
        {events.length === 0 ? (
          <p className="admin-muted text-sm">Kayıt yok.</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table admin-table-compact">
              <thead>
                <tr>
                  <th>Saat</th>
                  <th>Sonuç</th>
                  <th>Personel</th>
                  <th>Kart UID</th>
                  <th>Cihaz</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr
                    key={e.id}
                    style={{
                      background: freshIds.has(e.id) ? "#fefce8" : undefined,
                      transition: "background 0.6s",
                    }}
                  >
                    <td className="font-mono">
                      {e.scannedAt ? timeOf(e.scannedAt) : "—"}
                      {e.offline && (
                        <div className="admin-muted text-xs" title={`Sunucuya ulaştı: ${timeOf(e.createdAt)}`}>
                          çevrimdışı · {timeOf(e.createdAt, false)}&apos;de geldi
                        </div>
                      )}
                    </td>
                    <td>
                      <Badge style={resultStyle(e)} />
                    </td>
                    <td>{e.employeeName ?? <span className="admin-muted">—</span>}</td>
                    <td className="font-mono">{e.uid}</td>
                    <td className="admin-muted">{e.deviceId ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
