import { adminProxyJson } from "@/lib/admin-proxy";

export async function DELETE() {
  return adminProxyJson("/api/admin/nfc/events", { method: "DELETE" }, "Kayıtlar silinemedi.");
}
