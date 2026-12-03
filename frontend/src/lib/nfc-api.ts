import type {
  NfcCard,
  NfcEnrollment,
  NfcLiveData,
  NfcOverview,
  NfcScanEvent,
  NfcUnknownScan,
  NotifySettings,
  NotifyStatus,
} from "@/types/nfc";

async function nfcFetch<T>(url: string, fallback: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof body.error === "string" ? body.error : fallback);
  }
  return body as T;
}

export function fetchNfcOverview(): Promise<NfcOverview> {
  return nfcFetch<NfcOverview>("/api/admin/nfc", "Kartlar yüklenemedi.");
}

export function assignNfcCard(
  uid: string,
  employeeId: number
): Promise<{ cards: NfcCard[]; unknown: NfcUnknownScan[] }> {
  return nfcFetch("/api/admin/nfc/cards", "Kart tanımlanamadı.", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid, employeeId }),
  });
}

export function removeNfcCard(uid: string): Promise<{ cards: NfcCard[] }> {
  return nfcFetch(`/api/admin/nfc/cards/${encodeURIComponent(uid)}`, "Kart kaldırılamadı.", {
    method: "DELETE",
  });
}

export function dismissNfcUnknown(uid: string): Promise<{ unknown: NfcUnknownScan[] }> {
  return nfcFetch(`/api/admin/nfc/unknown/${encodeURIComponent(uid)}`, "Kayıt silinemedi.", {
    method: "DELETE",
  });
}

export function fetchNfcLive(afterId = 0): Promise<NfcLiveData> {
  const query = afterId > 0 ? `?after=${afterId}` : "";
  return nfcFetch<NfcLiveData>(`/api/admin/nfc/live${query}`, "Canlı veriler yüklenemedi.");
}

export function setNfcTestMode(enabled: boolean): Promise<{ testMode: boolean }> {
  return nfcFetch("/api/admin/nfc/test-mode", "Test modu değiştirilemedi.", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
}

export function clearNfcEvents(): Promise<{ events: [] }> {
  return nfcFetch("/api/admin/nfc/events", "Kayıtlar silinemedi.", { method: "DELETE" });
}

export function setNfcCardActive(
  uid: string,
  active: boolean,
  note?: string
): Promise<{ cards: NfcCard[] }> {
  return nfcFetch(`/api/admin/nfc/cards/${encodeURIComponent(uid)}`, "Kart güncellenemedi.", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ active, note }),
  });
}

export async function fetchNfcCardHistory(uid: string): Promise<NfcScanEvent[]> {
  const body = await nfcFetch<{ events: NfcScanEvent[] }>(
    `/api/admin/nfc/cards/${encodeURIComponent(uid)}/history`,
    "Kart geçmişi yüklenemedi."
  );
  return body.events;
}

export async function startNfcEnrollment(employeeId: number): Promise<NfcEnrollment> {
  const body = await nfcFetch<{ enrollment: NfcEnrollment }>(
    "/api/admin/nfc/enroll",
    "Kart atama modu başlatılamadı.",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employeeId }),
    }
  );
  return body.enrollment;
}

export function cancelNfcEnrollment(): Promise<{ enrollment: null }> {
  return nfcFetch("/api/admin/nfc/enroll", "İptal edilemedi.", { method: "DELETE" });
}

export function fetchNotifyStatus(): Promise<NotifyStatus> {
  return nfcFetch<NotifyStatus>("/api/admin/nfc/notify", "Bildirim ayarları yüklenemedi.");
}

export function saveNotifySettings(settings: Partial<NotifySettings>): Promise<NotifyStatus> {
  return nfcFetch<NotifyStatus>("/api/admin/nfc/notify", "Bildirim ayarları kaydedilemedi.", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
}

export function sendNotifyTest(): Promise<{ ok: boolean; sent: number }> {
  return nfcFetch("/api/admin/nfc/notify/test", "Test mesajı gönderilemedi.", { method: "POST" });
}
