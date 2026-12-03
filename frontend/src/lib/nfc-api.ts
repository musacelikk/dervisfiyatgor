import type { NfcCard, NfcLiveData, NfcOverview, NfcUnknownScan } from "@/types/nfc";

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
