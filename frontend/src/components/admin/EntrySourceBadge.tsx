import { ENTRY_SOURCE_LABELS, type EntrySource } from "@/types/shift";

const STYLES: Record<EntrySource, { bg: string; fg: string; title: string }> = {
  card: { bg: "#dcfce7", fg: "#166534", title: "NFC kartla giriş" },
  code: {
    bg: "#fef3c7",
    fg: "#92400e",
    title: "Kodla/telefonla giriş — kartını unutanlar için istisna",
  },
  admin: { bg: "#e4e4e7", fg: "#3f3f46", title: "Yönetici tarafından elle girildi" },
};

/** Yoklama satırında girişin nereden geldiğini gösteren küçük etiket. */
export default function EntrySourceBadge({ source }: { source: EntrySource | null | undefined }) {
  if (!source) return null;
  const s = STYLES[source];
  return (
    <span
      title={s.title}
      style={{
        display: "inline-block",
        marginLeft: "0.35rem",
        borderRadius: 999,
        background: s.bg,
        color: s.fg,
        padding: "0.05rem 0.4rem",
        fontSize: "0.6875rem",
        fontWeight: 700,
        fontFamily: "inherit",
        verticalAlign: "middle",
      }}
    >
      {ENTRY_SOURCE_LABELS[source]}
    </span>
  );
}
