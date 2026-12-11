import { useEffect, useMemo, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { alertIsRecent, getPsxAlerts, type AlertKind, type PsxAlert } from "@/lib/psx.functions";

const FILTERS: { id: "all" | AlertKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "material", label: "Material" },
  { id: "disclosure", label: "Disclosure" },
  { id: "results", label: "Results" },
  { id: "other", label: "Other" },
];

const SEEN_KEY = "psx-alert-seen";
const INBOX_KEY = "psx-alert-inbox";

function alertId(item: PsxAlert) {
  return `${item.symbol}|${item.date}|${item.time}|${item.title}`;
}

function readSeen(): string[] {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeSeen(ids: string[]) {
  localStorage.setItem(SEEN_KEY, JSON.stringify(ids.slice(-200)));
}

function readInbox(): PsxAlert[] {
  try {
    const raw = localStorage.getItem(INBOX_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is PsxAlert => {
      if (!item || typeof item !== "object") return false;
      const row = item as PsxAlert;
      return typeof row.title === "string" && typeof row.date === "string" && alertIsRecent(row.date);
    });
  } catch {
    return [];
  }
}

function writeInbox(items: PsxAlert[]) {
  localStorage.setItem(INBOX_KEY, JSON.stringify(items.filter((item) => alertIsRecent(item.date)).slice(0, 40)));
}

const KIND_LABEL: Record<AlertKind, string> = {
  material: "Material",
  disclosure: "Disclosure",
  results: "Results",
  other: "Other",
};

export function AlertsPanel() {
  const [items, setItems] = useState<PsxAlert[]>([]);
  const [at, setAt] = useState<number | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stop = false;
    const pull = () => {
      setBusy(true);
      void getPsxAlerts()
        .then((next) => {
          if (stop) return;
          setItems(next.items);
          setAt(next.at);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!stop) setError(err instanceof Error ? err.message : "PSX alerts did not load.");
        })
        .finally(() => {
          if (!stop) setBusy(false);
        });
    };
    pull();
    const id = window.setInterval(pull, 60_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);

  const typed = query.trim().toUpperCase();
  const shown = useMemo(
    () => items.filter((item) => alertIsRecent(item.date) && (filter === "all" || item.kind === filter) && (!typed || item.symbol.includes(typed) || item.name.toUpperCase().includes(typed) || item.title.toUpperCase().includes(typed))),
    [items, filter, typed],
  );
  const stamp = at
    ? new Intl.DateTimeFormat("en-PK", { timeZone: "Asia/Karachi", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(at))
    : "";

  return (
    <div className="min-h-0 flex-1 overflow-auto px-3 py-3 sm:px-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`inline-flex h-9 items-center rounded-md px-3 text-sm font-semibold ${filter === item.id ? "btn-primary" : "btn-secondary"}`}
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
        <input
          aria-label="Search alerts"
          className="h-9 min-w-[10rem] flex-1 rounded-md border border-line bg-bg px-3 text-sm"
          value={query}
          placeholder="Symbol or title"
          onChange={(event) => setQuery(event.target.value.toUpperCase())}
        />
        <p className="text-xs text-muted">{busy && items.length === 0 ? "Reading PSX…" : stamp ? `Last 5 days · ${stamp} PKT` : "Last 5 days"}</p>
      </div>
      {error ? <p className="mb-3 text-sm text-down">{error}</p> : null}
      {shown.length === 0 && !busy ? <p className="text-sm text-muted">No announcement in this filter.</p> : null}
      <ul className="grid gap-2">
        {shown.map((item) => (
          <li key={`${item.symbol}-${item.date}-${item.time}-${item.title}`} className="rounded-2xl border border-line bg-surface px-3 py-3 shadow-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-lg font-semibold">{item.symbol || "PSX"}</p>
              <p className="text-xs text-muted">
                {item.date} · {item.time}
              </p>
            </div>
            <p className="text-sm text-muted">{item.name}</p>
            <p className="mt-1 text-sm leading-6">{item.title}</p>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
              <span className={item.kind === "results" ? "text-up" : item.kind === "material" ? "text-warn" : "text-accent"}>{KIND_LABEL[item.kind]}</span>
              {item.pdf ? (
                <a className="underline underline-offset-2" href={item.pdf} target="_blank" rel="noreferrer">
                  PDF
                </a>
              ) : null}
              {item.image ? (
                <a className="underline underline-offset-2" href={item.image} target="_blank" rel="noreferrer">
                  Image
                </a>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AlertNotice({ onOpen, rail = false, notices = [] }: { onOpen: () => void; rail?: boolean; notices?: PsxAlert[] }) {
  const [inbox, setInbox] = useState<PsxAlert[]>([]);
  const [toast, setToast] = useState<PsxAlert[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const seenToast = useRef(new Set<string>());

  useEffect(() => {
    const kept = readInbox();
    writeInbox(kept);
    setInbox(kept);
  }, []);

  useEffect(() => {
    let stop = false;
    const pull = () => {
      void getPsxAlerts()
        .then((next) => {
          if (stop) return;
          const seen = new Set(readSeen());
          if (seen.size === 0) {
            writeSeen(next.items.map(alertId));
            return;
          }
          const incoming = next.items.filter((item) => !seen.has(alertId(item)));
          if (incoming.length === 0) return;
          writeSeen([...seen, ...incoming.map(alertId)]);
          setInbox((current) => {
            const known = new Set(current.map(alertId));
            const merged = [...incoming.filter((item) => !known.has(alertId(item)) && alertIsRecent(item.date)), ...current.filter((item) => alertIsRecent(item.date))].slice(0, 40);
            writeInbox(merged);
            return merged;
          });
          setToast(incoming.slice(0, 3));
          for (const item of incoming) seenToast.current.add(alertId(item));
          setListOpen(false);
        })
        .catch(() => undefined);
    };
    pull();
    const id = window.setInterval(pull, 60_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (notices.length === 0) return;
    const fresh = notices.filter((item) => !seenToast.current.has(alertId(item)));
    setInbox((current) => {
      const known = new Set(current.map(alertId));
      const merged = [...notices.filter((item) => !known.has(alertId(item)) && alertIsRecent(item.date)), ...current.filter((item) => alertIsRecent(item.date))].slice(0, 40);
      writeInbox(merged);
      return merged;
    });
    if (fresh.length === 0) return;
    for (const item of fresh) seenToast.current.add(alertId(item));
    setToast(fresh.slice(0, 3));
    setListOpen(false);
  }, [notices]);

  useEffect(() => {
    if (toast.length === 0) return;
    const id = window.setTimeout(() => setToast([]), 5000);
    return () => window.clearTimeout(id);
  }, [toast]);

  return (
    <div className={rail ? "relative w-full" : "relative"}>
      {toast.length > 0 ? (
        <div className="alert-pop rounded-xl border border-line bg-surface p-3 shadow-xl" role="status">
          <p className="text-xs font-semibold tracking-[0.14em] text-accent">NEW PSX ALERT</p>
          <ul className="mt-2 grid gap-2">
            {toast.map((item) => (
              <li key={alertId(item)}>
                <p className="text-sm font-semibold">{item.symbol || "PSX"}</p>
                <p className="text-xs leading-5 text-muted">{item.title}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {listOpen ? (
        <div className="alert-list overflow-auto rounded-xl border border-line bg-surface p-3 shadow-xl">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">Notifications</p>
            {inbox.length > 0 ? (
              <button
                type="button"
                className="text-xs text-muted"
                onClick={() => {
                  setInbox([]);
                  writeInbox([]);
                }}
              >
                Clear
              </button>
            ) : null}
          </div>
          {inbox.length === 0 ? <p className="text-xs text-muted">No new notification.</p> : null}
          <ul className="grid gap-2">
            {inbox.map((item) => (
              <li key={alertId(item)}>
                <button
                  type="button"
                  className="w-full rounded-lg border border-line px-2 py-2 text-left hover:bg-surface-2"
                  onClick={() => {
                    setListOpen(false);
                    onOpen();
                  }}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold">{item.symbol || "PSX"}</span>
                    <span className="text-xs text-muted">{item.date}</span>
                  </span>
                  <span className="mt-0.5 block text-xs leading-5 text-muted">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <button
        type="button"
        className={rail ? "btn-ghost relative inline-flex h-10 w-full items-center justify-start gap-1.5 rounded-md px-2 text-left text-sm font-medium" : "btn-secondary bell-btn relative inline-flex items-center justify-center gap-2 rounded-md px-2 text-sm font-medium"}
        aria-label="Notifications"
        aria-expanded={listOpen}
        onClick={() => {
          setToast([]);
          setListOpen((open) => !open);
        }}
      >
        <Bell className={rail ? "size-5 shrink-0" : "size-4"} aria-hidden="true" />
        {rail ? <span className="rail-label">Alerts</span> : null}
        {inbox.length > 0 ? (
          <span className={`bell-count inline-flex items-center justify-center rounded-full bg-down font-semibold text-white ${rail ? "ml-auto" : "absolute right-0.5 top-0.5"}`}>
            {inbox.length > 9 ? "9+" : inbox.length}
          </span>
        ) : null}
      </button>
    </div>
  );
}
