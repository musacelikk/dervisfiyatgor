"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  assignNfcCard,
  cancelNfcEnrollment,
  dismissNfcUnknown,
  fetchNfcCardHistory,
  fetchNfcOverview,
  removeNfcCard,
  setNfcCardActive,
  startNfcEnrollment,
} from "@/lib/nfc-api";
import type {
  NfcCard,
  NfcEmployeeOption,
  NfcEnrollment,
  NfcScanEvent,
  NfcUnknownScan,
} from "@/types/nfc";
import AdminPageHeader from "./AdminPageHeader";
import AdminIconButton from "./AdminIconButton";
import AdminModal from "./AdminModal";
import NfcTabs from "./NfcTabs";
import NfcNotifySection from "./NfcNotifySection";
import { IconTrash } from "./AdminIcons";

const REFRESH_MS = 5000;
const REFRESH_ENROLL_MS = 2000;

const EVENT_LABELS: Record<string, string> = {
  checkin: "Giriş",
  checkout: "Çıkış",
  duplicate: "Tekrar okutma",
  unknown: "Tanımsız",
  inactive: "Pasif hesap",
  test: "Test",
  notime: "Saati bilinmiyor",
  disabled: "İptal kart okutuldu",
  enrolled: "Kart tanımlandı",
  enroll_conflict: "Atama reddedildi",
};

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Istanbul",
  });
}

function normalizeUidInput(value: string): string {
  return value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
}

function EmployeeSelect({
  employees,
  value,
  onChange,
}: {
  employees: NfcEmployeeOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <select
      className="admin-select"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      required
      style={{ maxWidth: "16rem" }}
    >
      <option value="">Personel seçin…</option>
      {employees.map((e) => (
        <option key={e.id} value={e.id}>
          {e.name}
          {e.active ? "" : " (pasif)"}
        </option>
      ))}
    </select>
  );
}

export default function NfcCardsPage() {
  const [cards, setCards] = useState<NfcCard[]>([]);
  const [unknown, setUnknown] = useState<NfcUnknownScan[]>([]);
  const [employees, setEmployees] = useState<NfcEmployeeOption[]>([]);
  const [enrollment, setEnrollment] = useState<NfcEnrollment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const [picks, setPicks] = useState<Record<string, string>>({});
  const [manualUid, setManualUid] = useState("");
  const [manualEmployee, setManualEmployee] = useState("");
  const [enrollEmployee, setEnrollEmployee] = useState("");
  const [history, setHistory] = useState<{ card: NfcCard; events: NfcScanEvent[] | null } | null>(null);

  /** Atama modu sürerken var olan kartlar — yeni kart gelince bildirim göstermek için. */
  const enrollWatch = useRef<{ employeeId: number; name: string; uids: Set<string> } | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await fetchNfcOverview();
      setCards(data.cards);
      setUnknown(data.unknown);
      setEmployees(data.employees);
      setEnrollment(data.enrollment);

      const watch = enrollWatch.current;
      if (watch && !data.enrollment) {
        const added = data.cards.find((c) => c.employeeId === watch.employeeId && !watch.uids.has(c.uid));
        setNotice(
          added
            ? `${added.uid} kartı ${watch.name} için tanımlandı.`
            : `${watch.name} için kart atama modu sona erdi.`
        );
        enrollWatch.current = null;
      }
      if (!silent) setError(null);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : "Kartlar yüklenemedi.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = setInterval(
      () => {
        setNow(Date.now());
        void load(true);
      },
      enrollment ? REFRESH_ENROLL_MS : REFRESH_MS
    );
    return () => clearInterval(timer);
  }, [load, enrollment]);

  const sortedEmployees = useMemo(
    () =>
      [...employees].sort(
        (a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "tr")
      ),
    [employees]
  );

  const assign = async (uid: string, employeeIdRaw: string) => {
    const employeeId = Number(employeeIdRaw);
    if (!uid || !employeeId) return false;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const data = await assignNfcCard(uid, employeeId);
      setCards(data.cards);
      setUnknown(data.unknown);
      const name = employees.find((e) => e.id === employeeId)?.name ?? "";
      setNotice(`${uid} kartı ${name} için tanımlandı.`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kart tanımlanamadı.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleStartEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    const employeeId = Number(enrollEmployee);
    if (!employeeId) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const started = await startNfcEnrollment(employeeId);
      enrollWatch.current = {
        employeeId,
        name: started.employeeName,
        uids: new Set(cards.filter((c) => c.employeeId === employeeId).map((c) => c.uid)),
      };
      setEnrollment(started);
      setEnrollEmployee("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kart atama modu başlatılamadı.");
    } finally {
      setSaving(false);
    }
  };

  const handleCancelEnroll = async () => {
    try {
      await cancelNfcEnrollment();
      enrollWatch.current = null;
      setEnrollment(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "İptal edilemedi.");
    }
  };

  const handleManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await assign(normalizeUidInput(manualUid), manualEmployee)) {
      setManualUid("");
      setManualEmployee("");
    }
  };

  const handleToggleActive = async (card: NfcCard) => {
    setError(null);
    setNotice(null);
    if (card.active) {
      const note = prompt(
        `${card.employeeName} personelinin ${card.uid} kartı iptal edilsin mi?\n\nİptal edilen kart okutulursa yoklamaya yazılmaz. İsterseniz bir not girin (örn. "kayboldu"):`,
        "kayboldu"
      );
      if (note === null) return;
      try {
        setCards((await setNfcCardActive(card.uid, false, note)).cards);
        setNotice(`${card.uid} kartı iptal edildi. Personele yeni kart tanımlamayı unutmayın.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Kart güncellenemedi.");
      }
    } else {
      try {
        setCards((await setNfcCardActive(card.uid, true)).cards);
        setNotice(`${card.uid} kartı yeniden etkinleştirildi.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Kart güncellenemedi.");
      }
    }
  };

  const handleRemove = async (card: NfcCard) => {
    if (
      !confirm(
        `${card.employeeName} personelinin ${card.uid} kartı tamamen kaldırılsın mı?\n\nKayıp kart için "İptal et" daha doğrudur: geçmişi korunur ve okutulursa uyarı verir.`
      )
    ) {
      return;
    }
    setError(null);
    setNotice(null);
    try {
      setCards((await removeNfcCard(card.uid)).cards);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kart kaldırılamadı.");
    }
  };

  const openHistory = async (card: NfcCard) => {
    setHistory({ card, events: null });
    try {
      const events = await fetchNfcCardHistory(card.uid);
      setHistory({ card, events });
    } catch (err) {
      setHistory(null);
      setError(err instanceof Error ? err.message : "Kart geçmişi yüklenemedi.");
    }
  };

  const handleDismiss = async (scan: NfcUnknownScan) => {
    setError(null);
    try {
      setUnknown((await dismissNfcUnknown(scan.uid)).unknown);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kayıt silinemedi.");
    }
  };

  const manualUidClean = normalizeUidInput(manualUid);
  const manualUidValid = manualUidClean.length >= 8 && manualUidClean.length % 2 === 0;
  const enrollLeftSec = enrollment
    ? Math.max(0, Math.round((new Date(enrollment.expiresAt).getTime() - now) / 1000))
    : 0;
  const activeCount = cards.filter((c) => c.active).length;

  return (
    <div className="admin-page admin-page-wide">
      <AdminPageHeader title="NFC kartlar" description="Personel giriş-çıkış kartlarını tanımlayın." />
      <NfcTabs />

      {error && <div className="admin-alert admin-alert-error mt-4">{error}</div>}
      {notice && <div className="admin-alert admin-alert-warn mt-4">{notice}</div>}

      {/* Panelden kart atama modu */}
      <section className="admin-card settings-section mt-4">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">Yeni kart ver</h2>
          <p className="settings-section-desc">
            Personeli seçip &quot;Kartı bekle&quot;ye basın, ardından 2 dakika içinde yeni kartı
            okuyucuya okutun. Kart doğrudan o personele tanımlanır; cihaz ekranında da
            &quot;Kart tanımlandı&quot; yazar.
          </p>
        </div>
        {enrollment ? (
          <div
            className="flex flex-wrap items-center gap-3"
            style={{
              border: "2px dashed #7c3aed",
              background: "#f5f3ff",
              borderRadius: 12,
              padding: "0.9rem 1rem",
            }}
          >
            <div style={{ flex: "1 1 16rem" }}>
              <div style={{ fontWeight: 700, color: "#5b21b6" }}>
                {enrollment.employeeName} için kart bekleniyor…
              </div>
              <div className="admin-muted text-sm">
                Kartı şimdi okuyucuya okutun · kalan süre {Math.floor(enrollLeftSec / 60)}:
                {String(enrollLeftSec % 60).padStart(2, "0")}
              </div>
            </div>
            <button type="button" className="admin-btn-secondary" onClick={() => void handleCancelEnroll()}>
              İptal
            </button>
          </div>
        ) : (
          <form onSubmit={handleStartEnroll} className="closed-days-form">
            <EmployeeSelect employees={sortedEmployees} value={enrollEmployee} onChange={setEnrollEmployee} />
            <button type="submit" className="admin-btn-primary" disabled={saving || !enrollEmployee}>
              Kartı bekle
            </button>
          </form>
        )}
      </section>

      {/* Tanımsız okutmalar */}
      <section className="admin-card settings-section">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">Okutulan tanımsız kartlar</h2>
          <p className="settings-section-desc">
            Atama modu açık değilken okutulan yeni kartlar burada birikir; kime ait olduğunu seçerek
            tanımlayabilirsiniz.
          </p>
        </div>

        {loading ? (
          <p className="admin-muted text-sm">Yükleniyor…</p>
        ) : unknown.length === 0 ? (
          <p className="admin-muted text-sm">Bekleyen tanımsız kart yok.</p>
        ) : (
          <ul className="category-list">
            {unknown.map((scan) => (
              <li key={scan.uid} className="category-row" style={{ flexWrap: "wrap" }}>
                <span className="category-name font-mono">{scan.uid}</span>
                <span className="category-count">
                  {scan.scanCount} kez · son {formatDateTime(scan.lastSeenAt)}
                </span>
                <form
                  className="ml-auto flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void assign(scan.uid, picks[scan.uid] ?? "");
                  }}
                >
                  <EmployeeSelect
                    employees={sortedEmployees}
                    value={picks[scan.uid] ?? ""}
                    onChange={(v) => setPicks((p) => ({ ...p, [scan.uid]: v }))}
                  />
                  <button type="submit" className="admin-btn-primary" disabled={saving || !picks[scan.uid]}>
                    Tanımla
                  </button>
                  <AdminIconButton label="Listeden kaldır" variant="danger" onClick={() => void handleDismiss(scan)}>
                    <IconTrash />
                  </AdminIconButton>
                </form>
              </li>
            ))}
          </ul>
        )}

        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium">UID&apos;yi elle gir</summary>
          <form onSubmit={handleManual} className="closed-days-form mt-3">
            <input
              type="text"
              className="admin-input font-mono"
              placeholder="Kart UID (örn. 79CBC8E6)"
              value={manualUid}
              onChange={(e) => setManualUid(e.target.value)}
              maxLength={30}
              required
            />
            <EmployeeSelect employees={sortedEmployees} value={manualEmployee} onChange={setManualEmployee} />
            <button
              type="submit"
              className="admin-btn-primary"
              disabled={saving || !manualUidValid || !manualEmployee}
            >
              Kartı tanımla
            </button>
          </form>
        </details>
      </section>

      {/* Tanımlı kartlar */}
      <section className="admin-card settings-section">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">
            Tanımlı kartlar ({activeCount} aktif{cards.length > activeCount ? `, ${cards.length - activeCount} iptal` : ""})
          </h2>
          <p className="settings-section-desc">
            Kaybolan kartı &quot;İptal et&quot; ile kapatın: okutulursa yoklamaya yazılmaz ve canlı testte
            uyarı olarak görünür. Personel kartını unuttuysa 4 haneli mesai koduyla giriş yapabilir;
            bu girişler Yoklama&apos;da &quot;Kod&quot; etiketiyle işaretlenir.
          </p>
        </div>

        {loading ? (
          <p className="admin-muted text-sm">Yükleniyor…</p>
        ) : cards.length === 0 ? (
          <p className="admin-muted text-sm">Henüz tanımlı kart yok.</p>
        ) : (
          <ul className="category-list">
            {cards.map((card) => (
              <li
                key={card.uid}
                className="category-row"
                style={{ flexWrap: "wrap", opacity: card.active ? 1 : 0.75 }}
              >
                <span className="category-name">{card.employeeName}</span>
                <span className="category-count font-mono">{card.uid}</span>
                {card.active ? (
                  <span className="admin-status-pill admin-status-pill-ok">Aktif</span>
                ) : (
                  <span
                    className="admin-status-pill admin-status-pill-off"
                    title={card.disabledAt ? `İptal: ${formatDateTime(card.disabledAt)}` : undefined}
                  >
                    İptal{card.disabledNote ? ` · ${card.disabledNote}` : ""}
                  </span>
                )}
                {!card.employeeActive && (
                  <span className="admin-status-pill admin-status-pill-off">Pasif personel</span>
                )}
                <span className="category-count">son okutma {formatDateTime(card.lastScanAt)}</span>
                <div className="admin-action-icons ml-auto flex flex-wrap items-center gap-2">
                  <button type="button" className="admin-btn-ghost text-xs" onClick={() => void openHistory(card)}>
                    Geçmiş
                  </button>
                  <button
                    type="button"
                    className="admin-btn-ghost text-xs"
                    onClick={() => void handleToggleActive(card)}
                  >
                    {card.active ? "İptal et (kayıp)" : "Etkinleştir"}
                  </button>
                  <AdminIconButton label="Kartı kaldır" variant="danger" onClick={() => void handleRemove(card)}>
                    <IconTrash />
                  </AdminIconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <NfcNotifySection />

      <AdminModal
        open={history !== null}
        onClose={() => setHistory(null)}
        title={history ? `${history.card.employeeName} · ${history.card.uid}` : ""}
        description="Bu kartın son okutmaları (en yeni üstte)"
        size="lg"
      >
        {history?.events == null ? (
          <p className="admin-muted text-sm">Yükleniyor…</p>
        ) : history.events.length === 0 ? (
          <p className="admin-muted text-sm">Bu kart henüz okutulmamış.</p>
        ) : (
          <div className="admin-table-wrap" style={{ maxHeight: "60vh", overflow: "auto" }}>
            <table className="admin-table admin-table-compact">
              <thead>
                <tr>
                  <th>Zaman</th>
                  <th>Sonuç</th>
                  <th>Cihaz</th>
                </tr>
              </thead>
              <tbody>
                {history.events.map((e) => (
                  <tr key={e.id}>
                    <td className="font-mono">
                      {formatDateTime(e.scannedAt ?? e.createdAt)}
                      {e.offline && <span className="admin-muted text-xs"> · çevrimdışı</span>}
                    </td>
                    <td>
                      {EVENT_LABELS[e.result] ?? e.result}
                      {e.testMode && <span className="admin-muted text-xs"> (test)</span>}
                    </td>
                    <td className="admin-muted">{e.deviceId ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminModal>
    </div>
  );
}
