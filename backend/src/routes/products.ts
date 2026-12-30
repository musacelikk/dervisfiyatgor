import { Router } from "express";
import { findProducts, listProductsPaged, searchProducts, type SearchBy } from "../services/db";
import {
  FIND_MAX_PAGE_SIZE,
  FIND_MIN_TEXT_LENGTH,
  FIND_PAGE_SIZE,
  cleanFindCriteria,
  hasFindCriteria,
} from "../lib/productFind";
import {
  productJsonFor,
  resolveProductViewer,
  viewerAuditContext,
  viewerClientKey,
} from "../lib/productViewer";
import { logAuditFromContext } from "../services/audit";
import { listImagesForStockCodes } from "../services/productImages";
import { listCategories, listCategoriesForStockCodes } from "../services/categories";
import { getCatalogShowPrices } from "../services/settings";
import type { ProductRow } from "../types/product";

const router = Router();

const VALID_BY = new Set<SearchBy>(["barcode", "stockCode", "name", "group"]);

/**
 * Yazdıkça aramada her duraksama ayrı kayıt olmasın: aynı istemcinin birbirini
 * genişleten sorguları (ca → cam → cam bardak) bir pencere içinde tek kayıt sayılır.
 * Pencere yalnızca kayıt yazıldığında başlar (sürekli istekle uzatılamaz); kayıt
 * yazılmayan isteklerde de aynı kural geçerli (sayfa numarasından bağımsız).
 */
const FIND_AUDIT_WINDOW_MS = 30_000;
const FIND_AUDIT_MAX_KEYS = 5000;
const lastFindAudit = new Map<string, { q: string; at: number }>();

const auditSweep = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of lastFindAudit) {
    if (now - v.at > FIND_AUDIT_WINDOW_MS) lastFindAudit.delete(k);
  }
}, 60_000);
auditSweep.unref?.();

function shouldAuditFind(clientKey: string, q: string): boolean {
  const now = Date.now();
  const prev = lastFindAudit.get(clientKey);
  const related = prev && (q.startsWith(prev.q) || prev.q.startsWith(q));
  if (prev && related && now - prev.at <= FIND_AUDIT_WINDOW_MS) return false;

  // Yazıldı: pencereyi bu kayıtla başlat; Map ekleme sırası = en eskiden yeniye.
  lastFindAudit.delete(clientKey);
  lastFindAudit.set(clientKey, { q, at: now });
  while (lastFindAudit.size > FIND_AUDIT_MAX_KEYS) {
    const oldest = lastFindAudit.keys().next().value;
    if (oldest === undefined) break;
    lastFindAudit.delete(oldest);
  }
  return true;
}

/** Canlı arama — barkod, stok kodu, ad ve grup tek sorguda; sayfalı (offset/limit). */
router.get("/find", async (req, res) => {
  const criteria = cleanFindCriteria({
    barcode: typeof req.query.barcode === "string" ? req.query.barcode : undefined,
    stockCode: typeof req.query.stockCode === "string" ? req.query.stockCode : undefined,
    name: typeof req.query.name === "string" ? req.query.name : undefined,
    group: typeof req.query.group === "string" ? req.query.group : undefined,
  });

  if (!hasFindCriteria(criteria)) {
    res.status(400).json({
      error: `En az bir alan girin (ürün adı ve grup için en az ${FIND_MIN_TEXT_LENGTH} karakter).`,
    });
    return;
  }

  const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));
  const limitRaw = Math.floor(Number(req.query.limit) || FIND_PAGE_SIZE);
  const limit = Math.min(FIND_MAX_PAGE_SIZE, Math.max(1, limitRaw));

  try {
    const viewer = await resolveProductViewer(req);
    const { rows, total } = await findProducts(criteria, offset, limit);
    const imageMap = await listImagesForStockCodes(rows.map((r) => r.stock_code));
    const products = rows.map((row) => {
      const images = imageMap.get(row.stock_code) ?? [];
      return {
        ...productJsonFor(row, viewer),
        images: images.map((img) => ({ id: img.id, url: img.url, sortOrder: img.sortOrder })),
        imageUrl: images[0]?.url ?? null,
      };
    });

    const summary = [criteria.barcode, criteria.stockCode, criteria.name, criteria.group]
      .filter(Boolean)
      .join(" · ");
    if (shouldAuditFind(viewerClientKey(req, viewer), summary.toLocaleLowerCase("tr-TR"))) {
      const top = rows[0];
      logAuditFromContext(viewerAuditContext(req, viewer), {
        action: "product.search",
        resourceType: "product",
        resourceId: top?.stock_code ?? summary,
        message:
          total > 0 ? `Ürün sorgusu: ${summary} (${total} sonuç)` : `Ürün bulunamadı: ${summary}`,
        metadata: {
          ...criteria,
          query: summary,
          offset,
          resultCount: total,
          stockCode: top?.stock_code ?? null,
          productName: top?.name ?? null,
        },
        success: total > 0,
      });
    }

    res.set("Vary", "X-Employee-Session, X-Admin-Session, X-Admin-Key");
    // Mağaza: aynı sorgu kısa sürede tekrar gelirse (silip yeniden yazma) tarayıcı önbelleği yanıtlar.
    res.set("Cache-Control", viewer.kind === "store" ? "private, max-age=30" : "no-store");
    res.json({
      products,
      total,
      offset,
      limit,
      hasMore: offset + products.length < total,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Arama başarısız." });
  }
});

function parseLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 24;
  return Math.min(100, Math.floor(n));
}

/** Herkese açık katalogda yalnızca müşteriye gösterilecek alanlar döner
 *  (alış fiyatı, stok miktarı, açıklamalar dışarı sızmasın). Satış fiyatları da
 *  admin ayarına bağlıdır — gizliyken JSON'a hiç konmaz. */
function rowToCatalogJson(row: ProductRow, showPrices: boolean) {
  return {
    stockCode: row.stock_code,
    name: row.name,
    unit: row.unit,
    group: row.group_name,
    salePrice1: showPrices ? row.sale_price_1 : null,
    salePrice2: showPrices ? row.sale_price_2 : null,
  };
}

/** Satış kataloğu — tüm ürünler + resimler + kategoriler (herkese açık). */
router.get("/catalog", async (req, res) => {
  const q = String(req.query.q ?? "").trim();
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = parseLimit(req.query.limit);
  const categoryIdRaw = Number(req.query.categoryId);
  const categoryId =
    Number.isInteger(categoryIdRaw) && categoryIdRaw > 0 ? categoryIdRaw : undefined;

  try {
    const showPrices = await getCatalogShowPrices();
    const { rows, total } = await listProductsPaged({
      q: q || undefined,
      page,
      limit,
      categoryId,
    });
    const stockCodes = rows.map((r) => r.stock_code);
    const [imageMap, productCategoryMap, categories] = await Promise.all([
      listImagesForStockCodes(stockCodes),
      listCategoriesForStockCodes(stockCodes),
      listCategories(),
    ]);
    const products = rows.map((row) => {
      const images = imageMap.get(row.stock_code) ?? [];
      return {
        ...rowToCatalogJson(row, showPrices),
        images: images.map((img) => ({
          id: img.id,
          url: img.url,
          sortOrder: img.sortOrder,
        })),
        imageUrl: images[0]?.url ?? null,
        categories: (productCategoryMap.get(row.stock_code) ?? []).map((c) => ({
          id: c.id,
          name: c.name,
        })),
      };
    });

    res.json({
      products,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      query: q,
      showPrices,
      categoryId: categoryId ?? null,
      categories: categories.map((c) => ({
        id: c.id,
        name: c.name,
        productCount: c.productCount ?? 0,
      })),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Katalog yüklenemedi.",
    });
  }
});

router.get("/search", async (req, res) => {
  const by = String(req.query.by ?? "").trim() as SearchBy;
  const q = String(req.query.q ?? "").trim();

  if (!VALID_BY.has(by)) {
    res.status(400).json({
      error: "by parametresi gerekli: barcode, stockCode, name veya group",
    });
    return;
  }

  if (!q) {
    res.status(400).json({ error: "q parametresi gerekli." });
    return;
  }

  if ((by === "name" || by === "group") && q.length < 2) {
    res.status(400).json({ error: "Arama en az 2 karakter olmalı." });
    return;
  }

  const viewer = await resolveProductViewer(req);
  const rows = await searchProducts(by, q);
  const imageMap = await listImagesForStockCodes(rows.map((r) => r.stock_code));
  const products = rows.map((row) => {
    const images = imageMap.get(row.stock_code) ?? [];
    return {
      ...productJsonFor(row, viewer),
      images: images.map((img) => ({
        id: img.id,
        url: img.url,
        sortOrder: img.sortOrder,
      })),
      imageUrl: images[0]?.url ?? null,
    };
  });

  const ctx = viewerAuditContext(req, viewer);
  const top = rows[0];
  logAuditFromContext(ctx, {
    action: "product.search",
    resourceType: "product",
    resourceId: top?.stock_code ?? q,
    message:
      products.length > 0
        ? `Ürün sorgusu: ${q} (${products.length} sonuç)`
        : `Ürün bulunamadı: ${q}`,
    metadata: {
      by,
      query: q,
      resultCount: products.length,
      stockCode: top?.stock_code ?? null,
      productName: top?.name ?? null,
    },
    success: products.length > 0,
  });

  if (products.length === 0) {
    res.status(404).json({
      error: "Ürün bulunamadı.",
      by,
      query: q,
      products: [],
      count: 0,
    });
    return;
  }

  res.json({ by, query: q, products, count: products.length });
});

export default router;
