import type { NfcCard, NfcOverview, NfcUnknownScan } from "@/types/nfc";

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
