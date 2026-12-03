import { adminProxyJson } from "@/lib/admin-proxy";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  return adminProxyJson(
    "/api/admin/nfc/enroll",
    { method: "POST", body: { employeeId: Number(body?.employeeId) } },
    "Kart atama modu başlatılamadı."
  );
}

export async function DELETE() {
  return adminProxyJson("/api/admin/nfc/enroll", { method: "DELETE" }, "İptal edilemedi.");
}
