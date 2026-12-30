import type { HealthStatus, Product, SearchBy, SearchResult } from "@/types/product";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

function apiErrorMessage(err: unknown, status?: number): string {
  if (err instanceof TypeError && /fetch|network/i.test(String(err))) {
    return "Sunucuya ulaşılamıyor. API adresini ve internet bağlantısını kontrol edin.";
  }
  if (status === 502 || status === 503) {
    return "Sunucu geçici olarak kullanılamıyor.";
  }
  return err instanceof Error ? err.message : "Beklenmeyen bir hata oluştu.";
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, init);
  } catch (err) {
    throw new Error(apiErrorMessage(err));
  }

  const body = await res.json().catch(() => ({}));

  if (!res.ok) {
    const message =
      typeof body.error === "string"
        ? body.error
        : apiErrorMessage(null, res.status);
    throw new Error(message);
  }

  return body as T;
}

export function getHealth(): Promise<HealthStatus> {
  return request<HealthStatus>("/api/health");
}

/**
 * Mağaza ekranı arka uca doğrudan bağlanır (yalnızca müşteriye açık alanlar gelir).
 * Personel ekranı oturumlu ön yüz aracısını kullanır; alış/2. fiyat yetkiye göre eklenir.
 */
export type ProductSource = "store" | "personnel";

function productUrl(source: ProductSource, kind: "find" | "search", params: URLSearchParams): string {
  return source === "personnel"
    ? `/api/yonetici/${kind}?${params}`
    : `${API_URL}/api/products/${kind}?${params}`;
}

export interface LiveSearchCriteria {
  barcode?: string;
  stockCode?: string;
  name?: string;
  group?: string;
}

export interface LiveSearchPage {
  products: Product[];
  total: number;
  hasMore: boolean;
}

/** Yazdıkça arama — tüm alanlar tek istekte, sayfalı. */
export async function findProductsPage(
  criteria: LiveSearchCriteria,
  offset: number,
  limit: number,
  signal?: AbortSignal,
  source: ProductSource = "store"
): Promise<LiveSearchPage> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(criteria)) {
    if (v) params.set(k, v);
  }
  params.set("offset", String(offset));
  params.set("limit", String(limit));
  let res: Response;
  try {
    res = await fetch(productUrl(source, "find", params), { signal });
  } catch (err) {
    throw new Error(apiErrorMessage(err));
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof body.error === "string" ? body.error : apiErrorMessage(null, res.status));
  }
  return body as LiveSearchPage;
}

export async function searchProducts(
  by: SearchBy,
  q: string,
  source: ProductSource = "store"
): Promise<SearchResult> {
  const params = new URLSearchParams({ by, q });
  let res: Response;
  try {
    res = await fetch(productUrl(source, "search", params));
  } catch (err) {
    throw new Error(apiErrorMessage(err));
  }

  const body = await res.json().catch(() => ({}));

  if (res.status === 404) {
    return {
      by,
      query: q,
      products: [],
      count: 0,
    };
  }

  if (!res.ok) {
    const message =
      typeof body.error === "string"
        ? body.error
        : apiErrorMessage(null, res.status);
    throw new Error(message);
  }

  return body as SearchResult;
}
