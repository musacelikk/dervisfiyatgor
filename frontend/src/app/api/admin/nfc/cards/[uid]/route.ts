import { NextResponse } from "next/server";
import { adminProxyJson } from "@/lib/admin-proxy";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ uid: string }> }
) {
  const { uid } = await params;
  if (!/^[0-9A-Fa-f]{8,20}$/.test(uid)) {
    return NextResponse.json({ error: "Geçersiz kart UID'si." }, { status: 400 });
  }
  return adminProxyJson(`/api/admin/nfc/cards/${uid}`, { method: "DELETE" }, "Kart kaldırılamadı.");
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ uid: string }> }
) {
  const { uid } = await params;
  if (!/^[0-9A-Fa-f]{8,20}$/.test(uid)) {
    return NextResponse.json({ error: "Geçersiz kart UID'si." }, { status: 400 });
  }
  const body = await request.json().catch(() => ({}));
  return adminProxyJson(
    `/api/admin/nfc/cards/${uid}`,
    { method: "PATCH", body: { active: body?.active === true, note: body?.note } },
    "Kart güncellenemedi."
  );
}
