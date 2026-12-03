import { adminProxyJson } from "@/lib/admin-proxy";

export async function POST() {
  return adminProxyJson("/api/admin/nfc/notify/test", { method: "POST" }, "Test mesajı gönderilemedi.");
}
