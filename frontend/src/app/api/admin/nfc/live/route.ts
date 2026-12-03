import { adminProxyJson } from "@/lib/admin-proxy";

export async function GET(request: Request) {
  const after = new URL(request.url).searchParams.get("after");
  const query = after && /^\d+$/.test(after) ? `?after=${after}` : "";
  return adminProxyJson(`/api/admin/nfc/live${query}`, undefined, "Canlı veriler yüklenemedi.");
}
