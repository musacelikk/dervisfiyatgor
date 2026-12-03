import { adminProxyJson } from "@/lib/admin-proxy";

export async function GET() {
  return adminProxyJson("/api/admin/nfc", undefined, "Kartlar yüklenemedi.");
}
