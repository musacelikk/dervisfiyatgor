import { adminProxyJson } from "@/lib/admin-proxy";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  return adminProxyJson("/api/admin/nfc/cards", { method: "POST", body }, "Kart tanımlanamadı.");
}
