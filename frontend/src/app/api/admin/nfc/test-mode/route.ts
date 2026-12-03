import { adminProxyJson } from "@/lib/admin-proxy";

export async function PUT(request: Request) {
  const body = await request.json().catch(() => ({}));
  return adminProxyJson(
    "/api/admin/nfc/test-mode",
    { method: "PUT", body: { enabled: body?.enabled === true } },
    "Test modu değiştirilemedi."
  );
}
