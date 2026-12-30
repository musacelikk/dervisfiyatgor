import { escapeLike, normalizeSearchText } from "./searchNormalize";

/** Canlı (yazdıkça) ürün araması — tüm alanlar tek sorguda AND ile birleşir. */
export interface ProductFindCriteria {
  barcode?: string;
  stockCode?: string;
  name?: string;
  group?: string;
}

export const FIND_PAGE_SIZE = 40;
export const FIND_MAX_PAGE_SIZE = 100;
/** Ürün adı / grup için en az karakter sayısı */
export const FIND_MIN_TEXT_LENGTH = 2;

export function cleanFindCriteria(raw: ProductFindCriteria): ProductFindCriteria {
  const c: ProductFindCriteria = {};
  const barcode = raw.barcode?.trim().slice(0, 64);
  const stockCode = raw.stockCode?.trim().slice(0, 64);
  const name = raw.name?.trim().slice(0, 120);
  const group = raw.group?.trim().slice(0, 120);
  if (barcode) c.barcode = barcode;
  if (stockCode) c.stockCode = stockCode;
  if (name && name.length >= FIND_MIN_TEXT_LENGTH) c.name = name;
  if (group && group.length >= FIND_MIN_TEXT_LENGTH) c.group = group;
  return c;
}

export function hasFindCriteria(c: ProductFindCriteria): boolean {
  return Boolean(c.barcode || c.stockCode || c.name || c.group);
}

const ESC = "ESCAPE '\\'";

/**
 * WHERE ve ORDER BY parçalarını `?` yer tutucularıyla üretir; `params` metindeki
 * sırayla (önce WHERE, sonra ORDER BY) dizilir. Postgres için `toPgPlaceholders` kullanın.
 *
 * - Barkod ve stok kodu: başı eşleşenler (yazarken daralır), tam eşleşen en üstte.
 * - Ürün adı: her kelime ayrı aranır ("kova 30" → içinde hem "kova" hem "30" geçenler),
 *   adı aranan metinle başlayanlar üstte.
 * - Grup: içinde geçenler.
 */
export function buildFindSql(c: ProductFindCriteria): {
  where: string;
  orderBy: string;
  params: string[];
} {
  const where: string[] = [];
  const whereParams: string[] = [];
  const rank: string[] = [];
  const rankParams: string[] = [];

  if (c.barcode) {
    const n = normalizeSearchText(c.barcode);
    where.push(`barcode_norm LIKE ? ${ESC}`);
    whereParams.push(`${escapeLike(n)}%`);
    rank.push("CASE WHEN barcode_norm = ? THEN 0 ELSE 1 END");
    rankParams.push(n);
  }
  if (c.stockCode) {
    const n = normalizeSearchText(c.stockCode);
    where.push(`stock_code_norm LIKE ? ${ESC}`);
    whereParams.push(`${escapeLike(n)}%`);
    rank.push("CASE WHEN stock_code_norm = ? THEN 0 ELSE 1 END");
    rankParams.push(n);
  }
  if (c.name) {
    const n = normalizeSearchText(c.name);
    const tokens = n.split(/\s+/).filter(Boolean).slice(0, 6);
    for (const t of tokens) {
      where.push(`name_norm LIKE ? ${ESC}`);
      whereParams.push(`%${escapeLike(t)}%`);
    }
    rank.push(`CASE WHEN name_norm LIKE ? ${ESC} THEN 0 ELSE 1 END`);
    rankParams.push(`${escapeLike(n)}%`);
  }
  if (c.group) {
    const n = normalizeSearchText(c.group);
    where.push(`group_name_norm LIKE ? ${ESC}`);
    whereParams.push(`%${escapeLike(n)}%`);
  }

  return {
    where: where.length ? where.join(" AND ") : "1=1",
    orderBy: [...rank, "name_norm", "stock_code"].join(", "),
    params: [...whereParams, ...rankParams],
  };
}

/** `?` yer tutucularını sırayla `$1, $2…` yapar (SQL metninde başka `?` yok). */
export function toPgPlaceholders(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}
