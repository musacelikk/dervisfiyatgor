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
  return adminProxyJson(`/api/admin/nfc/unknown/${uid}`, { method: "DELETE" }, "Kayıt silinemedi.");
}
