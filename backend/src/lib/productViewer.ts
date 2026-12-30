import type { Request } from "express";
import { validateAdminSession, validateEmployeeSession } from "../services/sessions";
import { findEmployeeById } from "../services/employees";
import { rowToEmployee } from "../types/employee";
import { hasPermission } from "./permissions";
import type { AuditContext } from "../types/audit";
import type { ProductRow } from "../types/product";

/** Ürünü kimin gördüğü — alanlar ve denetim kaydı buna göre sunucuda belirlenir. */
export type ProductViewer =
  | { kind: "store" }
  | { kind: "admin" }
  | {
      kind: "employee";
      id: number;
      name: string;
      canSeePurchase: boolean;
      canSeeSale2: boolean;
    };

function header(req: Request, name: string): string {
  const v = req.headers[name];
  return typeof v === "string" ? v.trim() : "";
}

/** Oturum başlıklarını doğrular; geçersiz/eksikse herkese açık (mağaza) görünüm. */
export async function resolveProductViewer(req: Request): Promise<ProductViewer> {
  const secret = process.env.ADMIN_SECRET;
  const adminKey = header(req, "x-admin-key");
  if ((secret && adminKey && adminKey === secret) || validateAdminSession(header(req, "x-admin-session") || undefined)) {
    return { kind: "admin" };
  }

  const session = validateEmployeeSession(header(req, "x-employee-session") || undefined);
  if (session) {
    const row = await findEmployeeById(session.employeeId);
    if (row) {
      const employee = rowToEmployee(row);
      if (employee.active) {
        return {
          kind: "employee",
          id: employee.id,
          name: employee.name,
          canSeePurchase: hasPermission(employee.permissions, "prices.purchase"),
          canSeeSale2: hasPermission(employee.permissions, "prices.sale2"),
        };
      }
    }
  }

  return { kind: "store" };
}

/**
 * Mağaza (müşteri): satış fiyatları, stok, birim, barkod, grup — ekranda gösterilenler.
 * Alış fiyatları ve açıklamalar yalnızca yetkili personel / yöneticiye gider.
 */
export function productJsonFor(row: ProductRow, viewer: ProductViewer) {
  const staff = viewer.kind !== "store";
  const purchase = viewer.kind === "admin" || (viewer.kind === "employee" && viewer.canSeePurchase);
  const sale2 = viewer.kind !== "employee" || viewer.canSeeSale2;
  return {
    stockCode: row.stock_code,
    name: row.name,
    unit: row.unit,
    barcode: row.barcode,
    salePrice1: row.sale_price_1,
    salePrice2: sale2 ? row.sale_price_2 : null,
    purchasePrice1: purchase ? row.purchase_price_1 : null,
    purchasePrice2: purchase ? row.purchase_price_2 : null,
    remainingQty: row.remaining_qty,
    description1: staff ? row.description_1 : null,
    description2: staff ? row.description_2 : null,
    group: row.group_name,
  };
}

/**
 * Herkese açık arama uçları için denetim bağlamı: kimlik istek başlıklarından değil,
 * doğrulanmış oturumdan gelir. IP, Express `trust proxy` ayarıyla `req.ip`'den alınır.
 */
export function viewerAuditContext(req: Request, viewer: ProductViewer): AuditContext {
  const userAgent = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null;
  const ip = req.ip ?? req.socket.remoteAddress ?? null;
  if (viewer.kind === "employee") {
    return { actorType: "employee", actorId: String(viewer.id), actorName: viewer.name, ip, userAgent };
  }
  if (viewer.kind === "admin") {
    return { actorType: "admin", actorId: null, actorName: "Yönetici", ip, userAgent };
  }
  return { actorType: "store", actorId: null, actorName: null, ip, userAgent };
}

/** Denetim kaydı tekilleştirmesi için istemci anahtarı (kimlik varsa kimlik, yoksa IP). */
export function viewerClientKey(req: Request, viewer: ProductViewer): string {
  if (viewer.kind === "employee") return `e:${viewer.id}`;
  if (viewer.kind === "admin") return "a";
  return `ip:${req.ip ?? req.socket.remoteAddress ?? ""}`;
}
