"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { findProductsPage, type LiveSearchCriteria, type ProductSource } from "@/lib/api";
import type { Product } from "@/types/product";

/** Yazmayı bıraktıktan sonra beklenen süre (her tuşta istek atılmaz). */
const DEBOUNCE_MS = 350;
const PAGE_SIZE = 40;
/** Aynı aramanın ilk sayfası kısa süre bellekte tutulur (silip yeniden yazınca istek yok). */
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 40;

/** Bu uzunlukların altında istek atılmaz; kullanıcıya ipucu gösterilir. */
export const LIVE_MIN_LENGTH = {
  barcode: 3,
  stockCode: 2,
  name: 2,
  group: 2,
} as const;

type Field = keyof typeof LIVE_MIN_LENGTH;

export interface LiveSearchState {
  products: Product[];
  total: number;
  hasMore: boolean;
  /** İlk sayfa yükleniyor */
  loading: boolean;
  /** Sonraki sayfa yükleniyor */
  loadingMore: boolean;
  error: string | null;
  /** Geçerli bir arama var mı (en az bir alan yeterince dolu) */
  active: boolean;
  /** Kısa kalan alan için ipucu (örn. "Ürün adı için en az 2 karakter") */
  hint: string | null;
  loadMore: () => void;
}

const FIELD_LABEL: Record<Field, string> = {
  barcode: "Barkod",
  stockCode: "Stok kodu",
  name: "Ürün adı",
  group: "Grup",
};

function prepare(raw: Record<Field, string>): { criteria: LiveSearchCriteria; hint: string | null } {
  const criteria: LiveSearchCriteria = {};
  let hint: string | null = null;
  (Object.keys(LIVE_MIN_LENGTH) as Field[]).forEach((f) => {
    const v = raw[f].trim();
    if (!v) return;
    if (v.length < LIVE_MIN_LENGTH[f]) {
      hint ??= `${FIELD_LABEL[f]} için en az ${LIVE_MIN_LENGTH[f]} karakter yazın.`;
      return;
    }
    criteria[f] = v;
  });
  return { criteria, hint };
}

function cacheKey(c: LiveSearchCriteria): string {
  return JSON.stringify([c.barcode ?? "", c.stockCode ?? "", c.name ?? "", c.group ?? ""]).toLocaleLowerCase(
    "tr-TR"
  );
}

type CacheEntry = { at: number; products: Product[]; total: number; hasMore: boolean };

export function useLiveProductSearch(
  fields: Record<Field, string>,
  enabled: boolean,
  source: ProductSource = "store"
): LiveSearchState {
  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Ekrandaki sonuçların ait olduğu arama — farklıysa yeni sonuç bekleniyor demektir. */
  const [doneKey, setDoneKey] = useState("");

  const cache = useRef(new Map<string, CacheEntry>());
  const abortRef = useRef<AbortController | null>(null);
  const currentKey = useRef<string>("");
  const currentCriteria = useRef<LiveSearchCriteria>({});
  const offsetRef = useRef(0);

  const { criteria, hint } = prepare(fields);
  const key = cacheKey(criteria);
  const active = Object.keys(criteria).length > 0;

  useEffect(() => {
    abortRef.current?.abort();
    currentKey.current = key;
    currentCriteria.current = criteria;

    if (!enabled || !active) return;

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const cached = cache.current.get(key);
    const fresh = cached && Date.now() - cached.at < CACHE_TTL_MS ? cached : null;

    // Önbellekte varsa beklemeden, yoksa yazma durunca istek at.
    const timer = window.setTimeout(async () => {
      if (fresh) {
        setProducts(fresh.products);
        setTotal(fresh.total);
        setHasMore(fresh.hasMore);
        offsetRef.current = fresh.products.length;
        setDoneKey(key);
        setError(null);
        setLoading(false);
        setLoadingMore(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const page = await findProductsPage(criteria, 0, PAGE_SIZE, ctrl.signal, source);
        if (ctrl.signal.aborted || currentKey.current !== key) return;
        setProducts(page.products);
        setTotal(page.total);
        setHasMore(page.hasMore);
        offsetRef.current = page.products.length;
        setDoneKey(key);
        cache.current.set(key, { at: Date.now(), ...page });
        if (cache.current.size > CACHE_MAX) {
          const oldest = cache.current.keys().next().value;
          if (oldest !== undefined) cache.current.delete(oldest);
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setDoneKey(key);
        setError(err instanceof Error ? err.message : "Arama başarısız.");
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    }, fresh ? 0 : DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
    // criteria, key'den türetilir; key değişince yeniden çalışır.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, active, source]);

  const loadMore = useCallback(() => {
    if (loading || loadingMore || !hasMore) return;
    const key = currentKey.current;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoadingMore(true);
    void findProductsPage(currentCriteria.current, offsetRef.current, PAGE_SIZE, ctrl.signal, source)
      .then((page) => {
        if (ctrl.signal.aborted || currentKey.current !== key) return;
        offsetRef.current += page.products.length;
        setProducts((prev) => {
          const seen = new Set(prev.map((p) => p.stockCode));
          const next = [...prev, ...page.products.filter((p) => !seen.has(p.stockCode))];
          cache.current.set(key, { at: Date.now(), products: next, total: page.total, hasMore: page.hasMore });
          return next;
        });
        setTotal(page.total);
        setHasMore(page.hasMore);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Arama başarısız.");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingMore(false);
      });
  }, [loading, loadingMore, hasMore, source]);

  const on = enabled && active;
  return {
    products: on ? products : [],
    total: on ? total : 0,
    hasMore: on && hasMore,
    loading: on && (loading || doneKey !== key),
    loadingMore: on && loadingMore,
    error: on && doneKey === key ? error : null,
    active,
    hint: active ? null : hint,
    loadMore,
  };
}
