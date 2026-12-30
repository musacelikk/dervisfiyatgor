import { NextResponse } from "next/server";
import { backendFetchWithSession } from "@/lib/admin-backend";
import { requireEmployeePermission } from "@/lib/employee-route-auth";

const ALLOWED_PARAMS = new Set(["barcode", "stockCode", "name", "group", "offset", "limit", "by", "q"]);

/**
 * Personel ekranının ürün aramasını oturumla arka uca iletir. Arka uç alış fiyatı
 * ve 2. fiyatı personelin yetkisine göre ekler; oturumsuz istek mağaza görünümü alır.
 */
export async function proxyEmployeeProductSearch(
  request: Request,
  backendPath: "/api/products/find" | "/api/products/search"
): Promise<NextResponse> {
  const auth = await requireEmployeePermission("scan");
  if (auth instanceof NextResponse) return auth;

  const incoming = new URL(request.url).searchParams;
  const params = new URLSearchParams();
  for (const [k, v] of incoming) {
    if (ALLOWED_PARAMS.has(k)) params.set(k, v);
  }

  try {
    const res = await backendFetchWithSession(`${backendPath}?${params}`, {
      auth: "employee",
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({}));
    return NextResponse.json(body, {
      status: res.status,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Arama başarısız." },
      { status: 503 }
    );
  }
}
