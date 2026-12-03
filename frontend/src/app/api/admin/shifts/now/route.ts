import { adminProxyJson } from "@/lib/admin-proxy";

export async function GET() {
  return adminProxyJson("/api/admin/shifts/now", undefined, "Anlık durum yüklenemedi.");
}
