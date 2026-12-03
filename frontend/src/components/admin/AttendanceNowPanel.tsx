"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchPresentNow } from "@/lib/attendance-api";
import { formatLateMinutes, type PresentNow, type PresentNowPerson } from "@/types/shift";
import EntrySourceBadge from "./EntrySourceBadge";

const REFRESH_MS = 30_000;

function hm(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("tr-TR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Istanbul",
  });
}

function durationText(fromIso: string, toMs: number): string {
  const minutes = Math.max(0, Math.round((toMs - new Date(fromIso).getTime()) / 60000));
  return formatLateMinutes(minutes);
}

function Column({
  title,
  tone,
  people,
  empty,
  render,
}: {
  title: string;
  tone: string;
  people: PresentNowPerson[];
  empty: string;
  render: (p: PresentNowPerson) => React.ReactNode;
}) {
  return (
    <div style={{ flex: "1 1 14rem", minWidth: 0 }}>
      <div className="flex items-center gap-2" style={{ marginBottom: "0.5rem" }}>
        <span
          aria-hidden
          style={{ width: 8, height: 8, borderRadius: 999, background: tone, display: "inline-block" }}
        />
        <span className="text-sm font-semibold">{title}</span>
        <span className="admin-muted text-sm">{people.length}</span>
      </div>
      {people.length === 0 ? (
        <p className="admin-muted text-xs">{empty}</p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "0.35rem" }}>
          {people.map((p) => (
            <li key={p.employeeId} className="text-sm" style={{ lineHeight: 1.35 }}>
              {render(p)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Yoklama sayfasının üstünde: şu an içeride olanlar, çıkanlar ve henüz gelmeyenler. */
export default function AttendanceNowPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [data, setData] = useState<PresentNow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skew, setSkew] = useState(0);
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    try {
      const next = await fetchPresentNow();
      setData(next);
      setSkew(new Date(next.serverTime).getTime() - Date.now());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Anlık durum yüklenemedi.");
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      setTick((t) => t + 1);
      void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, refreshKey]);

  const nowMs = Date.now() + skew;

  return (
    <section className="admin-card mt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2" style={{ marginBottom: "0.75rem" }}>
        <h2 className="text-base font-semibold">Şu an</h2>
        <span className="admin-muted text-xs">
          {data ? `${hm(data.serverTime)} itibarıyla · 30 sn'de bir yenilenir` : "Yükleniyor…"}
        </span>
      </div>

      {error && <div className="admin-alert admin-alert-error">{error}</div>}
      {data?.isOffDay && (
        <div className="admin-alert admin-alert-warn" style={{ marginBottom: "0.75rem" }}>
          Bugün izin günü{data.offNote ? `: ${data.offNote}` : ""}.
        </div>
      )}

      {data && (
        <div className="flex flex-wrap" style={{ gap: "1.25rem" }}>
          <Column
            title="İçeride"
            tone="#16a34a"
            people={data.inside}
            empty="Şu an içeride kimse yok."
            render={(p) => (
              <>
                <b>{p.employeeName}</b>
                <EntrySourceBadge source={p.source} />
                <span className="admin-muted text-xs" style={{ display: "block" }}>
                  {hm(p.checkInAt)}&apos;den beri · {p.checkInAt ? durationText(p.checkInAt, nowMs) : ""}
                  {p.isLate && (
                    <span className="attendance-late-badge">+{formatLateMinutes(p.lateMinutes)}</span>
                  )}
                </span>
              </>
            )}
          />
          <Column
            title="Henüz gelmedi"
            tone="#dc2626"
            people={data.notArrived}
            empty={data.isOffDay ? "İzin günü." : "Herkes giriş yaptı."}
            render={(p) => {
              const overdue = (() => {
                const [h, m] = p.expectedStart.split(":").map(Number);
                const istNow = new Date(nowMs + 3 * 3600_000);
                return istNow.getUTCHours() * 60 + istNow.getUTCMinutes() > h * 60 + m;
              })();
              return (
                <>
                  <b>{p.employeeName}</b>
                  <span className="admin-muted text-xs" style={{ display: "block" }}>
                    Vardiya {p.expectedStart}
                    {overdue && !p.excuse && <span style={{ color: "#b91c1c" }}> · gecikiyor</span>}
                    {p.excuse && (
                      <span className="attendance-excuse-line">
                        {" "}
                        <span className="attendance-excuse-tag">Mazeret</span>
                        {p.excuse}
                      </span>
                    )}
                  </span>
                </>
              );
            }}
          />
          <Column
            title="Çıktı"
            tone="#71717a"
            people={data.left}
            empty="Henüz çıkan yok."
            render={(p) => (
              <>
                <b>{p.employeeName}</b>
                <EntrySourceBadge source={p.source} />
                <span className="admin-muted text-xs" style={{ display: "block" }}>
                  {hm(p.checkInAt)} – {hm(p.checkOutAt)}
                  {p.checkInAt && p.checkOutAt
                    ? ` · ${durationText(p.checkInAt, new Date(p.checkOutAt).getTime())}`
                    : ""}
                </span>
              </>
            )}
          />
        </div>
      )}
    </section>
  );
}
