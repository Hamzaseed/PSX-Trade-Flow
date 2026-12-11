import { useEffect, useState } from "react";
import type { ReportListItem, ReportView } from "@/lib/daily-report";
import { karachiStamp } from "@/lib/time";

function karachiClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  return `${clock} PKT`;
}

function prettyDate(ymd: string): string {
  const [year, month, day] = ymd.split("-").map(Number);
  if (!year || !month || !day) return ymd;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function sourceKind(url: string): "tv" | "x" | "yt" | "link" {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (host.includes("tradingview.com")) return "tv";
    if (host === "x.com" || host.endsWith(".x.com") || host.includes("twitter.com")) return "x";
    if (host.includes("youtube.com") || host === "youtu.be") return "yt";
  } catch {
    /* keep a plain link */
  }
  return "link";
}

function missing(value: string | undefined): boolean {
  return !value?.trim();
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden="true">
      <rect x="5" y="5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 11H3.5A1.5 1.5 0 0 1 2 9.5v-6A1.5 1.5 0 0 1 3.5 2h6A1.5 1.5 0 0 1 11 3.5V4" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function IndexIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true">
      <path d="M4 16l4-5 3 3 5-7 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M4 19h16" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function SourceIcon({ kind }: { kind: "tv" | "x" | "yt" | "link" }) {
  if (kind === "x") {
    return (
      <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden="true">
        <path fill="currentColor" d="M9.3 7.1 13.4 2h-1l-3.5 4.3L6 2H2.2l4.3 6.3L2.2 14h1l3.8-4.6L10.2 14h3.8L9.3 7.1Zm1.4 5.5-.9-1.2L4.4 3h1.2l2.7 3.8.9 1.2 3.4 4.6h-1.2L10.7 12.6Z" />
      </svg>
    );
  }
  if (kind === "yt") {
    return (
      <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden="true">
        <rect x="1.5" y="3.5" width="13" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path fill="currentColor" d="M7 6.2v3.6l3.2-1.8L7 6.2Z" />
      </svg>
    );
  }
  if (kind === "tv") {
    return (
      <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden="true">
        <path fill="currentColor" d="M3 12V4h1.4v6.2L9.2 4H11L6.2 10.3 11.1 12H9.3L5.6 10.7 4.4 11.4V12H3Z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden="true">
      <path d="M6 3H3.5A1.5 1.5 0 0 0 2 4.5V12.5A1.5 1.5 0 0 0 3.5 14h8a1.5 1.5 0 0 0 1.5-1.5V10" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 2h6v6M14 2 7 9" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function Clamp({ text, lines }: { text: string; lines: 2 | 3 }) {
  const [open, setOpen] = useState(false);
  const long = text.length > (lines === 2 ? 140 : 160);
  return (
    <div>
      <p className={open ? "whitespace-pre-wrap" : lines === 2 ? "line-clamp-2" : "line-clamp-3"}>{text}</p>
      {long ? (
        <button type="button" className="mt-1 text-xs font-semibold text-accent" onClick={() => setOpen((value) => !value)}>
          {open ? "Show less" : "Read more"}
        </button>
      ) : null}
    </div>
  );
}

function setupText(setup: ReportView["setups"][number]): string {
  const targets = setup.targets?.length ? setup.targets.map((target, index) => `TP${index + 1} ${target}`).join(", ") : "Not given";
  return [`${setup.symbol}`, `Entry: ${setup.entry?.trim() || "Not given"}`, `Stop: ${setup.stop_loss?.trim() || "Not given"}`, `Targets: ${targets}`].join("\n");
}

export function DailyReportPanel() {
  const [list, setList] = useState<ReportListItem[]>([]);
  const [report, setReport] = useState<ReportView | null>(null);
  const [picked, setPicked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [copied, setCopied] = useState("");
  const [openNote, setOpenNote] = useState<"broker" | "coverage" | null>(null);
  const today = karachiStamp().ymd;

  useEffect(() => {
    let stop = false;
    void (async () => {
      try {
        const [listRes, latestRes] = await Promise.all([fetch("/api/daily-report/list"), fetch("/api/daily-report/latest")]);
        const items = listRes.ok ? ((await listRes.json()) as ReportListItem[]) : [];
        const latest = latestRes.ok ? ((await latestRes.json()) as ReportView) : null;
        if (stop) return;
        setList(items);
        setReport(latest);
        setPicked(latest?.date ?? "");
        setError(latestRes.ok || latestRes.status === 404 ? null : "The report could not be loaded.");
      } catch {
        if (!stop) setError("The report could not be loaded.");
      } finally {
        if (!stop) setBusy(false);
      }
    })();
    return () => {
      stop = true;
    };
  }, []);

  async function openDate(date: string) {
    setPicked(date);
    setOpenNote(null);
    if (!date) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/daily-report?date=${encodeURIComponent(date)}`);
      if (!res.ok) {
        setReport(null);
        setError(res.status === 404 ? "No report for that date." : "The report could not be loaded.");
        return;
      }
      setReport((await res.json()) as ReportView);
    } catch {
      setError("The report could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  async function copySetup(setup: ReportView["setups"][number]) {
    const text = setupText(setup);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(setup.symbol);
      window.setTimeout(() => setCopied((current) => (current === setup.symbol ? "" : current)), 1600);
    } catch {
      setCopied("");
    }
  }

  const showingOlder = report != null && report.date !== today;
  const agreed = report?.setups.filter((setup) => (setup.agreement ?? setup.sources?.length ?? 0) >= 2).length ?? 0;
  const supports = report?.kse100_supports ?? [];
  const resistances = report?.kse100_resistances ?? [];

  return (
    <div className="report-desk flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="flex flex-col gap-3 p-3 sm:p-4">
        {busy && !report ? <p className="text-sm text-[var(--rd-muted)]">Loading the report.</p> : null}
        {error ? <p className="text-sm text-down">{error}</p> : null}
        {!busy && !report && !error ? <p className="text-sm text-[var(--rd-muted)]">No report in the last 10 days.</p> : null}
        {report ? (
          <>
            <header className="report-hero flex flex-wrap items-start justify-between gap-3 rounded-2xl px-4 py-4 sm:px-5">
              <div className="min-w-0">
                <p className="text-xs font-semibold tracking-[0.16em] text-[#b7ece8]">REPORT</p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight sm:text-2xl">{report.title}</h2>
                <p className="mt-1 text-sm text-[#d5eef0]">{prettyDate(report.date)}</p>
                {showingOlder ? <p className="mt-2 text-sm font-medium text-[#f6e7b2]">Today's report not yet published</p> : null}
              </div>
              <span className="report-pill rounded-full px-3 py-1 text-xs font-medium">Updated {karachiClock(report.updatedAt)}</span>
            </header>
            <div className="grid gap-2 sm:grid-cols-[repeat(2,minmax(0,1fr))_minmax(11rem,auto)]">
              <div className="report-stat rounded-xl px-3 py-2.5">
                <p className="text-xs font-semibold tracking-wide text-[var(--rd-muted)]">Setups</p>
                <p className="report-num text-2xl font-medium">{report.setups.length}</p>
              </div>
              <div className="report-stat rounded-xl px-3 py-2.5">
                <p className="text-xs font-semibold tracking-wide text-[var(--rd-muted)]">2+ sources</p>
                <p className="report-num text-2xl font-medium">{agreed}</p>
              </div>
              <label className="report-stat flex flex-col justify-center rounded-xl px-3 py-2.5">
                <span className="text-xs font-semibold tracking-wide text-[var(--rd-muted)]">Last 10 days</span>
                <select
                  id="report-date"
                  aria-label="Report date"
                  className="mt-1 bg-transparent text-sm font-semibold text-[var(--rd-fg)]"
                  value={picked}
                  disabled={list.length === 0}
                  onChange={(event) => void openDate(event.target.value)}
                >
                  {list.length === 0 ? <option value="">No reports yet</option> : null}
                  {list.map((item) => (
                    <option key={item.date} value={item.date}>
                      {prettyDate(item.date)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {report.kse100_view || supports.length > 0 || resistances.length > 0 ? (
              <section className="report-kse rounded-xl px-4 py-3">
                <div className="flex items-center gap-2 text-accent">
                  <IndexIcon />
                  <h3 className="text-sm font-semibold tracking-wide">KSE-100</h3>
                </div>
                {supports.length > 0 || resistances.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {supports.map((level) => (
                      <span key={`s-${level}`} className="report-support report-num rounded-full px-2 py-0.5 text-xs font-medium">
                        {level}
                      </span>
                    ))}
                    {resistances.map((level) => (
                      <span key={`r-${level}`} className="report-resist report-num rounded-full px-2 py-0.5 text-xs font-medium">
                        {level}
                      </span>
                    ))}
                  </div>
                ) : null}
                {report.kse100_view ? (
                  <div className="mt-2 text-sm text-[var(--rd-muted)]">
                    <Clamp text={report.kse100_view} lines={2} />
                  </div>
                ) : null}
              </section>
            ) : null}
            {report.setups.length === 0 ? <p className="text-sm text-[var(--rd-muted)]">No long setups in this report.</p> : null}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {report.setups.map((setup, index) => {
                const count = setup.agreement ?? setup.sources?.length ?? 0;
                const multi = count >= 2;
                return (
                  <article key={`${setup.symbol}-${setup.summary}`} className="report-card rounded-2xl p-3.5" style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-2xl font-bold tracking-tight">{setup.symbol}</h3>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${multi ? "report-target" : "report-single"}`}>
                          {multi ? `${count} sources` : "1 source"}
                        </span>
                      </div>
                      <span className="report-num text-xs font-medium text-[var(--rd-muted)]">#{index + 1}</span>
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-1.5">
                      <div className="report-entry rounded-lg px-2 py-2">
                        <p className="text-xs font-semibold tracking-wide">Entry</p>
                        <p className={`report-level mt-1 ${missing(setup.entry) ? "font-sans text-xs italic opacity-70" : ""}`}>
                          {missing(setup.entry) ? "Not given" : setup.entry}
                        </p>
                      </div>
                      <div className="report-stop rounded-lg px-2 py-2">
                        <p className="text-xs font-semibold tracking-wide">Stop</p>
                        <p className={`report-level mt-1 ${missing(setup.stop_loss) ? "font-sans text-xs italic opacity-70" : ""}`}>
                          {missing(setup.stop_loss) ? "Not given" : setup.stop_loss}
                        </p>
                      </div>
                      <div className="report-target rounded-lg px-2 py-2">
                        <p className="text-xs font-semibold tracking-wide">Targets</p>
                        {setup.targets && setup.targets.length > 0 ? (
                          <div className="mt-1 flex flex-col gap-1">
                            {setup.targets.map((target, targetIndex) => (
                              <span key={`${target}-${targetIndex}`} className="report-num text-xs font-medium sm:text-xs">
                                TP{targetIndex + 1} {target}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="mt-1 text-xs italic opacity-70">Not given</p>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 text-sm leading-5">
                      <Clamp text={setup.summary} lines={3} />
                    </div>
                    {setup.sources && setup.sources.length > 0 ? (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {setup.sources.map((source) => (
                          <a
                            key={source.url}
                            href={source.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--rd-line)] px-2 py-1 text-xs font-medium text-[var(--rd-fg)]"
                          >
                            <SourceIcon kind={sourceKind(source.url)} />
                            {source.name}
                          </a>
                        ))}
                      </div>
                    ) : null}
                    <button type="button" className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-accent" onClick={() => void copySetup(setup)}>
                      <CopyIcon />
                      {copied === setup.symbol ? "Copied" : "Copy setup"}
                    </button>
                  </article>
                );
              })}
            </div>
            {report.broker_picks ? (
              <section className="report-acc overflow-hidden rounded-xl">
                <button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold" aria-expanded={openNote === "broker"} onClick={() => setOpenNote((value) => (value === "broker" ? null : "broker"))}>
                  <IndexIcon />
                  Broker picks
                </button>
                {openNote === "broker" ? <p className="whitespace-pre-wrap px-4 pb-3 text-sm leading-6">{report.broker_picks}</p> : null}
              </section>
            ) : null}
            {report.coverage_notes ? (
              <section className="report-acc overflow-hidden rounded-xl">
                <button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold" aria-expanded={openNote === "coverage"} onClick={() => setOpenNote((value) => (value === "coverage" ? null : "coverage"))}>
                  <SourceIcon kind="link" />
                  Coverage notes
                </button>
                {openNote === "coverage" ? <p className="whitespace-pre-wrap px-4 pb-3 text-sm leading-6">{report.coverage_notes}</p> : null}
              </section>
            ) : null}
            <p className="report-disclaimer rounded-xl px-4 py-3 text-xs leading-5">{report.disclaimer}</p>
          </>
        ) : null}
      </div>
    </div>
  );
}
