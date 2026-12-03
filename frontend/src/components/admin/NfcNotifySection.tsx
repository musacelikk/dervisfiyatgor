"use client";

import { useEffect, useState } from "react";
import { fetchNotifyStatus, saveNotifySettings, sendNotifyTest } from "@/lib/nfc-api";
import type { NotifySettings, NotifyStatus } from "@/types/nfc";

const OPTIONS: { key: keyof NotifySettings; label: string; hint: string }[] = [
  { key: "late", label: "Geç giriş", hint: "Vardiya saatinden sonra giriş yapan personel" },
  {
    key: "absent",
    label: "Henüz gelmeyen",
    hint: "Vardiya saatinden 15 dk sonra hâlâ giriş yoksa (mazeret girilenler hariç)",
  },
  {
    key: "noCheckout",
    label: "Çıkış okutmayan",
    hint: "Akşam ezanında kaydı otomatik kapatılan personel (günde bir mesaj)",
  },
  {
    key: "deviceOffline",
    label: "Kart okuyucu çevrimdışı",
    hint: "Mesai saatinde 10 dk'dan uzun sinyal gelmezse; geri gelince de haber verir",
  },
];

/** NFC sayfasının altındaki Telegram bildirim ayarları. */
export default function NfcNotifySection() {
  const [status, setStatus] = useState<NotifyStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchNotifyStatus()
      .then(setStatus)
      .catch((err) => setError(err instanceof Error ? err.message : "Bildirim ayarları yüklenemedi."));
  }, []);

  const toggle = async (key: keyof NotifySettings) => {
    if (!status) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await saveNotifySettings({ [key]: !status.settings[key] }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kaydedilemedi.");
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await sendNotifyTest();
      setMessage(
        r.sent > 0
          ? `Test mesajı ve bekleyen ${r.sent} bildirim gönderildi.`
          : "Test mesajı gönderildi. Telegram'ı kontrol edin."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test mesajı gönderilemedi.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-card settings-section">
      <div className="settings-section-head">
        <h2 className="text-base font-semibold">
          Telegram bildirimleri{" "}
          {status && (
            <span
              className={`admin-status-pill ${status.configured ? "admin-status-pill-ok" : "admin-status-pill-off"}`}
            >
              {status.configured ? "Bağlı" : "Kurulmadı"}
            </span>
          )}
        </h2>
        <p className="settings-section-desc">
          Sistem 5 dakikada bir kontrol eder; her olay için yalnızca bir mesaj gönderilir.
        </p>
      </div>

      {error && <div className="admin-alert admin-alert-error">{error}</div>}
      {message && <div className="admin-alert admin-alert-warn">{message}</div>}

      {status && !status.configured && (
        <div className="admin-alert admin-alert-warn">
          Kurulum: Telegram&apos;da <b>@BotFather</b> → <span className="font-mono">/newbot</span> ile bot
          oluşturun. Bota bir mesaj atın, ardından tarayıcıda{" "}
          <span className="font-mono">api.telegram.org/bot&lt;TOKEN&gt;/getUpdates</span> adresinde
          görünen <span className="font-mono">chat.id</span> değerini alın. Railway&apos;de backend
          Variables&apos;a <span className="font-mono">TELEGRAM_BOT_TOKEN</span> ve{" "}
          <span className="font-mono">TELEGRAM_CHAT_ID</span> ekleyin.
        </div>
      )}

      {status && (
        <ul className="category-list mt-3">
          {OPTIONS.map((o) => (
            <li key={o.key} className="category-row">
              <label className="flex flex-1 cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={status.settings[o.key]}
                  onChange={() => void toggle(o.key)}
                  disabled={busy}
                  style={{ marginTop: 3 }}
                />
                <span>
                  <span className="category-name">{o.label}</span>
                  <span className="admin-muted text-xs" style={{ display: "block" }}>
                    {o.hint}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3">
        <button
          type="button"
          className="admin-btn-secondary"
          onClick={() => void test()}
          disabled={busy || !status?.configured}
        >
          Test mesajı gönder
        </button>
      </div>
    </section>
  );
}
