import { adminProxyJson } from "@/lib/admin-proxy";

export async function GET() {
  return adminProxyJson("/api/admin/nfc/notify", undefined, "Bildirim ayarları yüklenemedi.");
}

export async function PUT(request: Request) {
  const body = await request.json().catch(() => ({}));
  return adminProxyJson("/api/admin/nfc/notify", { method: "PUT", body }, "Bildirim ayarları kaydedilemedi.");
}
