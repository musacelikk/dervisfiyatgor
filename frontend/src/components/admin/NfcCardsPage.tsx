"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  assignNfcCard,
  dismissNfcUnknown,
  fetchNfcOverview,
  removeNfcCard,
} from "@/lib/nfc-api";
import type { NfcCard, NfcEmployeeOption, NfcUnknownScan } from "@/types/nfc";
import AdminPageHeader from "./AdminPageHeader";
import AdminIconButton from "./AdminIconButton";
import NfcTabs from "./NfcTabs";
import { IconTrash } from "./AdminIcons";

/** Kart okutulduktan sonra listede görünmesi için arka planda yenileme aralığı. */
const REFRESH_MS = 5000;

function formatDateTime(iso: string): string {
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** Tanımsız kart satırlarında seçilen personel (uid → employeeId). */
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [manualUid, setManualUid] = useState("");
  const [manualEmployee, setManualEmployee] = useState("");

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await fetchNfcOverview();
      setCards(data.cards);
      setUnknown(data.unknown);
      setEmployees(data.employees);
      if (!silent) setError(null);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : "Kartlar yüklenemedi.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(true), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const sortedEmployees = useMemo(
    () =>
      [...employees].sort(
        (a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "tr")
      ),
    [employees]
  );

  const cardCountByEmployee = useMemo(() => {
    const map = new Map<number, number>();
    for (const c of cards) map.set(c.employeeId, (map.get(c.employeeId) ?? 0) + 1);
    return map;
  }, [cards]);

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

  const handleManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await assign(normalizeUidInput(manualUid), manualEmployee)) {
      setManualUid("");
      setManualEmployee("");
    }
  };

  const handleRemove = async (card: NfcCard) => {
    if (!confirm(`${card.employeeName} personelinin ${card.uid} kartı kaldırılsın mı?\n\nKart bir daha okutulduğunda "tanımsız" olarak görünür.`)) {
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

  return (
    <div className="admin-page admin-page-wide">
      <AdminPageHeader
        title="NFC kartlar"
        description="Personel giriş-çıkış kartlarını tanımlayın."
      />
      <NfcTabs />

      {error && <div className="admin-alert admin-alert-error mt-4">{error}</div>}
      {notice && <div className="admin-alert admin-alert-warn mt-4">{notice}</div>}

      <section className="admin-card settings-section mt-4">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">Okutulan tanımsız kartlar</h2>
          <p className="settings-section-desc">
            Dükkandaki okuyucuda yeni bir kartı okutun; birkaç saniye içinde burada görünür.
            Kartı kime ait olduğunu seçerek tanımlayın.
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
                  <button
                    type="submit"
                    className="admin-btn-primary"
                    disabled={saving || !picks[scan.uid]}
                  >
                    Tanımla
                  </button>
                  <AdminIconButton
                    label="Listeden kaldır"
                    variant="danger"
                    onClick={() => void handleDismiss(scan)}
                  >
                    <IconTrash />
                  </AdminIconButton>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="admin-card settings-section">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">Elle kart ekle</h2>
          <p className="settings-section-desc">
            Kartın UID&apos;sini biliyorsanız (ör. okuyucunun ekranında veya seri monitörde
            görünen <span className="font-mono">79CBC8E6</span>) doğrudan girebilirsiniz.
          </p>
        </div>
        <form onSubmit={handleManual} className="closed-days-form">
          <input
            type="text"
            className="admin-input font-mono"
            placeholder="Kart UID (örn. 79CBC8E6)"
            value={manualUid}
            onChange={(e) => setManualUid(e.target.value)}
            maxLength={30}
            required
          />
          <EmployeeSelect
            employees={sortedEmployees}
            value={manualEmployee}
            onChange={setManualEmployee}
          />
          <button
            type="submit"
            className="admin-btn-primary"
            disabled={saving || !manualUidValid || !manualEmployee}
          >
            {saving ? "Kaydediliyor…" : "Kartı tanımla"}
          </button>
        </form>
      </section>

      <section className="admin-card settings-section">
        <div className="settings-section-head">
          <h2 className="text-base font-semibold">Tanımlı kartlar ({cards.length})</h2>
          <p className="settings-section-desc">
            Bir personelin birden fazla kartı olabilir. Günün ilk okutması giriş, sonraki
            okutma çıkış olarak Yoklama&apos;ya yazılır.
          </p>
        </div>

        {loading ? (
          <p className="admin-muted text-sm">Yükleniyor…</p>
        ) : cards.length === 0 ? (
          <p className="admin-muted text-sm">Henüz tanımlı kart yok.</p>
        ) : (
          <ul className="category-list">
            {cards.map((card) => (
              <li key={card.uid} className="category-row">
                <span className="category-name">
                  {card.employeeName}
                  {(cardCountByEmployee.get(card.employeeId) ?? 0) > 1 && (
                    <span className="admin-muted text-xs"> · çoklu kart</span>
                  )}
                </span>
                <span className="category-count font-mono">{card.uid}</span>
                {!card.employeeActive && (
                  <span className="admin-status-pill admin-status-pill-off">Pasif personel</span>
                )}
                <span className="category-count">eklendi {formatDateTime(card.createdAt)}</span>
                <div className="admin-action-icons ml-auto">
                  <AdminIconButton
                    label="Kartı kaldır"
                    variant="danger"
                    onClick={() => void handleRemove(card)}
                  >
                    <IconTrash />
                  </AdminIconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
