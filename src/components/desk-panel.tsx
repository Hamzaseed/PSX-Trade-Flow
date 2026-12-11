import { useEffect, useState } from "react";
import type { Bar } from "@/lib/bars";
import { circuitFor, circuitPctLabel } from "@/lib/circuit";
import { buildDeskView, DESK_PARTS, type DeskLevel, type DeskView, type GoldenZone } from "@/lib/desk-view";
import { formatInt, formatPx, formatR } from "@/lib/format";
import { getBookQuotes, getSessionChart, type BookQuote, type LiveQuote, type SessionPrint } from "@/lib/psx.functions";
import { karachiClock, karachiStamp, marketSessionOpen } from "@/lib/time";

function bandLabel(band: DeskView["band"]) {
  if (band === "actionable") return "Actionable";
  if (band === "watch") return "Watch";
  if (band === "weak") return "Weak";
  return "No trade";
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="truncate font-mono text-sm tabular-nums">{value}</dd>
    </div>
  );
}

function SrChart({ bars, price, levels }: { bars: Bar[]; price: number; levels: DeskLevel[] }) {
  const slice = bars.slice(-60);
  const w = 720;
  const h = 220;
  const padX = 8;
  const padY = 14;
  if (slice.length < 2) return null;
  const ys = [...slice.flatMap((bar) => [bar.high, bar.low]), price, ...levels.map((level) => level.price)];
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  const span = max - min || 1;
  const yOf = (p: number) => padY + ((max - p) / span) * (h - padY * 2);
  const slot = (w - padX * 2) / slice.length;
  const bodyW = Math.max(2.2, Math.min(7, slot * 0.62));
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-56 w-full rounded-md" role="img" aria-label="Candles with support and resistance">
      <rect width={w} height={h} fill="#f4faf8" rx="12" />
      {levels.map((level) => (
        <line
          key={`${level.role}-${level.price}`}
          x1={0}
          x2={w}
          y1={yOf(level.price)}
          y2={yOf(level.price)}
          stroke={level.role === "support" ? "#0d7a4b" : "#c43142"}
          strokeDasharray="6 5"
          strokeWidth={1.3}
          opacity={0.8}
        />
      ))}
      <line x1={0} x2={w} y1={yOf(price)} y2={yOf(price)} stroke="#c4a15a" strokeWidth={1.6} />
      <text
        x={w - 8}
        y={Math.max(14, Math.min(h - 8, yOf(price) - 5))}
        textAnchor="end"
        fontSize="12"
        fontFamily="IBM Plex Mono, ui-monospace, monospace"
        fill="#8a6a2f"
      >
        Live {formatPx(price)}
      </text>
      {slice.map((bar, index) => {
        const x = padX + index * slot + slot / 2;
        const up = bar.close >= bar.open;
        const color = up ? "#0d7a4b" : "#c43142";
        const top = yOf(Math.max(bar.open, bar.close));
        const body = Math.max(1.6, Math.abs(yOf(bar.open) - yOf(bar.close)));
        return (
          <g key={`${bar.time}-${index}`}>
            <line x1={x} x2={x} y1={yOf(bar.high)} y2={yOf(bar.low)} stroke={color} strokeWidth={1.2} />
            <rect x={x - bodyW / 2} y={top} width={bodyW} height={body} fill={color} />
          </g>
        );
      })}
    </svg>
  );
}

export function DeskPanel({
  item,
  bars,
  loading,
  error,
  benchmark,
  onBack,
  variant = "swing",
}: {
  item: LiveQuote;
  bars: Bar[] | null;
  loading: boolean;
  error: string | null;
  benchmark: string;
  onBack?: () => void;
  variant?: "live" | "swing";
}) {
  const view = bars && bars.length > 0 ? buildDeskView(bars, item.price) : null;
  const tone = view?.direction === "LONG" ? "text-up" : view?.direction === "SHORT" ? "text-down" : "text-muted";
  const volume = item.volume > 0 ? item.volume : (view?.volume ?? 0);
  const up = item.change > 0;
  const down = item.change < 0;
  const supports = (view?.levels ?? []).filter((level) => level.role === "support").sort((a, b) => b.price - a.price);
  const resistances = (view?.levels ?? []).filter((level) => level.role === "resistance").sort((a, b) => a.price - b.price);

  return (
    <section className={variant === "live" ? "grid min-w-0 gap-3" : "grid min-w-0 gap-3 p-3 sm:p-4"}>
      {onBack ? (
        <button type="button" className="h-9 w-fit rounded-md border border-line px-3 text-xs text-muted lg:hidden" onClick={onBack}>
          Back to prices
        </button>
      ) : null}
      {variant === "live" ? (
        <LiveCard item={item} view={view} loading={loading} error={error} volume={volume} up={up} down={down} tone={tone} supports={supports} resistances={resistances} />
      ) : view ? (
        <SwingCard item={item} view={view} bars={bars ?? []} volume={volume} benchmark={benchmark} tone={tone} supports={supports} resistances={resistances} />
      ) : (
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <p className="text-2xl font-semibold tracking-tight">{item.symbol}</p>
          {item.name ? <p className="mt-0.5 text-sm text-muted">{item.name}</p> : null}
          {loading ? <p className="mt-3 text-sm text-muted">Reading confirmed daily bars.</p> : null}
          {error ? <p className="text-sm text-down">{error}</p> : null}
          {!loading && !error ? <p className="text-sm text-muted">Not enough confirmed daily bars yet.</p> : null}
        </div>
      )}
      <p className="text-xs leading-5 text-muted">Before 17:00 Pakistan time today's bar is ignored. Scanner output, not financial advice.</p>
    </section>
  );
}

function LiveCard({
  item,
  view,
  loading,
  error,
  volume,
  up,
  down,
  tone,
  supports,
  resistances,
}: {
  item: LiveQuote;
  view: DeskView | null;
  loading: boolean;
  error: string | null;
  volume: number;
  up: boolean;
  down: boolean;
  tone: string;
  supports: DeskLevel[];
  resistances: DeskLevel[];
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
      <div className="border-b border-line bg-surface-2 px-4 py-4">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">Live tape</p>
        <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-3xl font-semibold tracking-tight">{item.symbol}</p>
            {item.name ? <p className="mt-0.5 text-sm text-muted">{item.name}{item.sector ? ` · ${item.sector}` : ""}</p> : null}
          </div>
          <div className="text-right">
            <p className="font-mono text-3xl font-semibold tabular-nums">{formatPx(item.price)}</p>
            <p className={`mt-1 font-mono text-sm ${up ? "text-up" : down ? "text-down" : "text-muted"}`}>
              {item.change > 0 ? "+" : ""}{formatR(item.change)} · {item.changePct > 0 ? "+" : ""}{formatR(item.changePct)}%
            </p>
            <p className="mt-1 text-xs text-muted">Vol {formatInt(volume)}</p>
          </div>
        </div>
      </div>
      <div className="p-4">
        {view ? (
          <>
            <p className={`text-sm font-semibold ${tone}`}>{view.direction} plan · desk score {view.score}/100</p>
            <p className="mt-1 text-sm text-muted">{bandLabel(view.band)}. This is the swing-desk read, not the scanner score in the list.</p>
            {view.entryLow != null && view.stop != null ? (
              <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <PlanChip label="Entry" value={`${formatPx(view.entryLow)} – ${formatPx(view.entryHigh)}`} tone="teal" />
                <PlanChip label="Stop" value={formatPx(view.stop)} tone="red" />
                <PlanChip label="TP1" value={formatPx(view.tp1)} tone="green" />
                <PlanChip label="TP2" value={formatPx(view.tp2)} tone="green" />
                <PlanChip label="TP3" value={view.tp3 == null ? "None" : formatPx(view.tp3)} tone="green" />
                <PlanChip label="R to TP2" value={view.rr == null ? "—" : `${view.rr.toFixed(1)}R`} tone="gold" />
              </dl>
            ) : (
              <p className="mt-4 text-sm text-muted">No stop or targets could be placed.</p>
            )}
          </>
        ) : (
          <>
            {loading ? <p className="text-sm text-muted">Reading confirmed daily bars.</p> : null}
            {error ? <p className="text-sm text-down">{error}</p> : null}
            {!loading && !error ? <p className="text-sm text-muted">Not enough confirmed daily bars yet.</p> : null}
          </>
        )}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <LevelStrip title="Nearest support" levels={supports.slice(0, 2)} price={item.price} />
          <LevelStrip title="Nearest resistance" levels={resistances.slice(0, 2)} price={item.price} />
        </div>
      </div>
    </div>
  );
}

function SwingCard({
  item,
  view,
  bars,
  volume,
  benchmark,
  tone,
  supports,
  resistances,
}: {
  item: LiveQuote;
  view: DeskView;
  bars: Bar[];
  volume: number;
  benchmark: string;
  tone: string;
  supports: DeskLevel[];
  resistances: DeskLevel[];
}) {
  return (
    <>
      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#ead7a4] tint-warn px-4 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-warn">Swing desk</p>
            <p className="mt-1 text-3xl font-semibold tracking-tight">{item.symbol}</p>
            {item.name ? <p className="mt-0.5 text-sm text-muted">{item.name}{item.sector ? ` · ${item.sector}` : ""}</p> : null}
            <p className="mt-2 font-mono text-2xl font-semibold tabular-nums">{formatPx(item.price)}</p>
            <p className={`font-mono text-sm ${item.change > 0 ? "text-up" : item.change < 0 ? "text-down" : "text-muted"}`}>
              {item.change > 0 ? "+" : ""}{formatR(item.change)} · {item.changePct > 0 ? "+" : ""}{formatR(item.changePct)}% · Live
            </p>
          </div>
          <div className="text-right">
            <p className={`font-mono text-3xl font-semibold ${tone}`}>{view.score}<span className="text-base text-muted">/100</span></p>
            <p className={`text-sm font-semibold ${tone}`}>{view.direction} · {bandLabel(view.band)}</p>
            <p className="mt-1 text-xs text-muted">{view.asOf}{benchmark ? ` · ${benchmark}` : ""} · Vol {formatInt(volume)}</p>
          </div>
        </div>
        <div className="p-4">
          <p className="text-sm text-muted">{view.reason}</p>
          {view.entryLow != null && view.stop != null ? (
            <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <PlanChip label="Entry" value={`${formatPx(view.entryLow)} – ${formatPx(view.entryHigh)}`} tone="teal" />
              <PlanChip label="Stop" value={formatPx(view.stop)} tone="red" />
              <PlanChip label="TP1" value={formatPx(view.tp1)} tone="green" />
              <PlanChip label="TP2" value={formatPx(view.tp2)} tone="green" />
              <PlanChip label="TP3" value={view.tp3 == null ? "None" : formatPx(view.tp3)} tone="green" />
              <PlanChip label="R to TP2" value={view.rr == null ? "—" : `${view.rr.toFixed(1)}R`} tone="gold" />
            </dl>
          ) : (
            <p className="mt-4 text-sm text-muted">No stop or targets could be placed. The swing has no clear invalidation level.</p>
          )}
          {view.stop != null ? (
            <p className="mt-3 text-sm text-muted">
              {view.direction === "SHORT" ? `Invalid if the daily close is above ${formatPx(view.stop)}.` : `Invalid if the daily close is below ${formatPx(view.stop)}.`}
            </p>
          ) : null}
          <GoldenRead zone={view.golden} side={view.direction} price={item.price} />
          <SweepNote bars={bars} supports={supports} resistances={resistances} />
          <PoolNote supports={supports} resistances={resistances} price={item.price} />
          <PaceNote bars={bars} volume={volume} />
          <SessionRange symbol={item.symbol} />
        </div>
      </div>
      <div className="grid gap-3 lg:grid-cols-[1.15fr_0.85fr]">
        <div className="rounded-2xl border border-line bg-surface p-3 shadow-sm sm:p-4">
          <h3 className="text-sm font-semibold">Support and resistance</h3>
          <p className="mb-3 mt-1 text-xs text-muted">Major daily swings only. Levels inside half an average range are one zone. Nearest three each side.</p>
          <SrChart bars={bars} price={item.price} levels={view.levels} />
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <LevelColumn title="Support" levels={supports} price={item.price} />
            <LevelColumn title="Resistance" levels={resistances} price={item.price} />
          </div>
        </div>
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
          <h3 className="desk-score mb-3 text-sm font-semibold">Desk score</h3>
          <ul className="grid gap-3">
            {DESK_PARTS.map((part) => (
              <li key={part.key}>
                <div className="mb-1 flex items-center justify-between text-sm">
                  <span className="text-muted">{part.label}</span>
                  <span className="font-mono tabular-nums">{view.parts[part.key]}/{part.max}</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                  <div className="h-full rounded-full bg-warn" style={{ width: `${part.max ? (view.parts[part.key] / part.max) * 100 : 0}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
        <h3 className="mb-3 text-sm font-semibold">Technicals</h3>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="EMA 9" value={formatPx(view.ema.e9)} />
          <Field label="EMA 21" value={formatPx(view.ema.e21)} />
          <Field label="EMA 50" value={formatPx(view.ema.e50)} />
          <Field label="EMA 200" value={formatPx(view.ema.e200)} />
          <Field label="Anchored VWAP" value={formatPx(view.vwap)} />
          <Field label="POC" value={formatPx(view.profile.poc)} />
          <Field label="Value high" value={formatPx(view.profile.vah)} />
          <Field label="Value low" value={formatPx(view.profile.val)} />
          <Field label="Relative volume" value={view.relativeVolume == null ? "—" : `${view.relativeVolume.toFixed(2)}x`} />
        </dl>
        <p className="mt-3 text-xs text-muted">{view.ema.stack}. {view.vwapSide}.</p>
      </div>
    </>
  );
}

function LevelStrip({ title, levels, price }: { title: string; levels: DeskLevel[]; price: number }) {
  return (
    <div className="rounded-xl bg-bg px-3 py-2">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</p>
      {levels.length === 0 ? <p className="mt-1 text-sm text-muted">None nearby</p> : null}
      {levels.map((level) => (
        <p key={`${level.role}-${level.price}`} className="mt-1 flex items-baseline justify-between gap-2 font-mono text-sm">
          <span className={level.role === "support" ? "text-up" : "text-down"}>{formatPx(level.price)}</span>
          <span className="text-xs text-muted">{distance(level.price, price)}</span>
        </p>
      ))}
    </div>
  );
}

function LevelColumn({ title, levels, price }: { title: string; levels: DeskLevel[]; price: number }) {
  return (
    <div>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{title}</p>
      {levels.length === 0 ? <p className="text-sm text-muted">No clean level inside 12%.</p> : null}
      <ul className="grid gap-2">
        {levels.map((level, index) => (
          <li key={`${level.role}-${level.price}`} className="level-row flex items-center justify-between gap-2 rounded-lg bg-bg px-3 py-2 text-sm">
            <span>
              <span className={level.role === "support" ? "text-up" : "text-down"}>{title[0]}{index + 1}</span>
              <span className="text-muted"> · {level.source === "value" ? "value area" : poolLabel(level)}</span>
            </span>
            <span className="text-right font-mono tabular-nums">
              {formatPx(level.price)}
              <span className="ml-2 text-xs text-muted">{distance(level.price, price)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GoldenRead({ zone, side, price }: { zone: GoldenZone | null; side: DeskView["direction"]; price: number }) {
  if (!zone) return null;
  const stamp = karachiStamp().ymd;
  const width = price > 0 ? circuitFor(stamp, price) : 0;
  const away = price > 0 ? (zone.awayPct / 100) * price : 0;
  const beyondCircuit = zone.state === "early" && width > 0 && away > width;
  const title = zone.state === "in" ? "In the golden zone" : zone.state === "deep" ? "In the deep zone" : zone.state === "broken" ? "Pullback too deep" : "Not in the zone yet";
  const skin = zone.state === "in" ? "border-[#ead7a4] tint-warn" : zone.state === "deep" ? "border-[#f0d7a8] bg-[#fff8ee]" : zone.state === "broken" ? "border-[#f0c2c8] tint-down" : "border-line bg-bg";
  const pullback = side === "SHORT" ? "bounce" : "pullback";
  const note =
    zone.state === "in"
      ? `Price is between the 50% and 61.8% ${pullback} of the last impulse.`
      : zone.state === "deep"
        ? "Price is between 61.8% and 78.6%. The impulse is still valid, but the pullback is deep."
        : zone.state === "broken"
          ? "Price has gone through 78.6%. This impulse is no longer a clean pullback."
          : "The 50–61.8% band has not been reached. A strong trend often turns before 50%.";
  return (
    <div className={`mt-4 rounded-xl border px-3 py-3 ${skin}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold">{title}</p>
        <p className="font-mono text-xs text-muted">{Math.round(zone.retrace * 100)}% back</p>
      </div>
      <p className="mt-1 text-sm text-muted">{note}{zone.confluence ? " A nearby level sits in the same band." : ""}</p>
      <dl className="mt-3 grid grid-cols-3 gap-2">
        <PlanChip label="50%" value={formatPx(zone.mid)} tone="gold" />
        <PlanChip label="61.8%" value={formatPx(zone.pocket)} tone="gold" />
        <PlanChip label="78.6%" value={formatPx(zone.deep)} tone="gold" />
      </dl>
      {beyondCircuit ? (
        <p className="mt-2 text-xs text-muted">The zone is more than one {circuitPctLabel(stamp)} circuit away (Re 1 if that is wider), so it may not be reached today.</p>
      ) : null}
    </div>
  );
}

function poolLabel(level: DeskLevel): string {
  const tests = `${level.touches} test${level.touches === 1 ? "" : "s"}`;
  const recent = level.recent ? " · recent" : "";
  if (level.touches < 2) return `${tests}${recent}`;
  if (level.role === "resistance") return `${tests}${recent} · buy-side pool, short stops, not a buy`;
  return `${tests}${recent} · sell-side pool, long stops, not a sell`;
}

function nearestPool(levels: DeskLevel[], price: number): DeskLevel | null {
  const pools = levels.filter((level) => level.touches >= 2 && level.source === "swing");
  if (pools.length === 0 || !(price > 0)) return null;
  return pools.reduce((best, level) => (Math.abs(level.price - price) < Math.abs(best.price - price) ? level : best));
}

function PoolNote({ supports, resistances, price }: { supports: DeskLevel[]; resistances: DeskLevel[]; price: number }) {
  const sell = nearestPool(supports, price);
  const buy = nearestPool(resistances, price);
  if (!sell && !buy) return null;
  return (
    <p className="mt-3 text-sm text-muted">
      {sell ? `Nearest sell-side pool ${formatPx(sell.price)} (${distance(sell.price, price)}). Long stops, not a sell.` : "No sell-side pool nearby."}
      {buy ? ` Nearest buy-side pool ${formatPx(buy.price)} (${distance(buy.price, price)}). Short stops, not a buy.` : ""}
    </p>
  );
}

function circuitBar(bars: Bar[]): boolean {
  if (bars.length < 2) return false;
  const last = bars[bars.length - 1]!;
  const prev = bars[bars.length - 2]!.close;
  const width = circuitFor(last.time, prev);
  return last.high >= prev + width - 0.009 || last.low <= prev - width + 0.009;
}

function confirmedVolume(bars: Bar[]): boolean {
  const last = bars[bars.length - 1];
  const prior = bars.slice(-21, -1);
  if (!last || prior.length < 5) return false;
  const avg = prior.reduce((sum, bar) => sum + bar.volume, 0) / prior.length;
  return avg > 0 && last.volume >= avg;
}

function SweepNote({ bars, supports, resistances }: { bars: Bar[]; supports: DeskLevel[]; resistances: DeskLevel[] }) {
  if (bars.length < 6 || circuitBar(bars)) return null;
  const last = bars[bars.length - 1]!;
  const support = supports
    .filter((level) => level.source === "swing" && last.low < level.price && level.price <= last.close)
    .sort((a, b) => b.price - a.price)[0];
  const resistance = resistances
    .filter((level) => level.source === "swing" && last.high > level.price && level.price >= last.close)
    .sort((a, b) => a.price - b.price)[0];
  const lines: string[] = [];
  if (support && last.close > support.price && confirmedVolume(bars)) lines.push("Sell-side sweep, close back. A wick alone would not count.");
  else if (supports.some((level) => level.source === "swing" && last.low < level.price && last.close <= level.price)) lines.push("Wick through support. A wick alone is not enough.");
  if (resistance && last.close < resistance.price && confirmedVolume(bars)) lines.push("Buy-side sweep, close back. A wick alone would not count.");
  else if (resistances.some((level) => level.source === "swing" && last.high > level.price && last.close >= level.price)) lines.push("Wick through resistance. A wick alone is not enough.");
  if (lines.length === 0) return null;
  return <p className="mt-3 text-sm text-muted">{lines.join(" ")}</p>;
}

function PaceNote({ bars, volume }: { bars: Bar[]; volume: number }) {
  if (!marketSessionOpen() || !(volume > 0) || bars.length < 10) return null;
  const sample = bars.slice(-20);
  const avg = sample.reduce((sum, bar) => sum + bar.volume, 0) / sample.length;
  const clock = karachiClock();
  const minute = clock.hour * 60 + clock.minute;
  const open = 9 * 60 + 15;
  const close = 15 * 60 + 30;
  const elapsed = Math.min(close, Math.max(open, minute)) - open;
  const expected = avg * (elapsed / (close - open));
  if (!(expected > 0)) return null;
  const ratio = volume / expected;
  const where = ratio >= 1.15 ? "ahead of the usual rate" : ratio <= 0.85 ? "behind the usual rate" : "in line with the usual rate";
  return <p className="mt-3 text-sm text-muted">Pace {ratio.toFixed(2)}× · {where}. The closed-day relative volume is unchanged.</p>;
}

function minuteOf(clock: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function SessionRange({ symbol }: { symbol: string }) {
  const [prints, setPrints] = useState<SessionPrint[]>([]);
  useEffect(() => {
    let stop = false;
    setPrints([]);
    void getSessionChart({ data: { symbol } })
      .then((result) => {
        if (!stop) setPrints(result.prints);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [symbol]);
  if (prints.length < 2) return null;
  const openAt = 9 * 60 + 15;
  const opening = prints.filter((print) => {
    const minute = minuteOf(print.time);
    return minute != null && minute >= openAt && minute < openAt + 30;
  });
  const range = opening.length >= 2 ? opening : prints.slice(0, Math.min(prints.length, 8));
  const high = Math.max(...range.map((print) => print.price));
  const low = Math.min(...range.map((print) => print.price));
  let pv = 0;
  let vol = 0;
  for (const print of prints) {
    const weight = print.volume > 0 ? print.volume : 1;
    pv += print.price * weight;
    vol += weight;
  }
  const vwap = vol > 0 ? pv / vol : null;
  return (
    <p className="mt-3 text-sm text-muted">
      Opening range {formatPx(low)} – {formatPx(high)}. Session VWAP {vwap == null ? "—" : formatPx(vwap)}. The monthly anchored VWAP above is separate.
    </p>
  );
}

function distance(level: number, price: number): string {
  if (!(price > 0)) return "";
  const pct = ((level - price) / price) * 100;
  return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

function PlanChip({ label, value, tone }: { label: string; value: string; tone: "teal" | "red" | "green" | "gold" }) {
  const skin =
    tone === "red"
      ? "border-[#f0c2c8] tint-down text-down"
      : tone === "green"
        ? "border-[#b7ddd2] tint-up text-up"
        : tone === "gold"
          ? "border-[#ead7a4] tint-warn text-warn"
          : "border-[#b7d5da] bg-surface-2 text-accent";
  return (
    <div className={`rounded-xl border px-3 py-2 ${skin}`}>
      <dt className="text-xs font-semibold uppercase tracking-wide opacity-80">{label}</dt>
      <dd className="mt-1 font-mono text-sm font-semibold text-fg">{value}</dd>
    </div>
  );
}

export function LiveDayRail({ item, bars }: { item: LiveQuote; bars: Bar[] | null }) {
  const [prints, setPrints] = useState<SessionPrint[]>([]);
  const [chartError, setChartError] = useState<string | null>(null);
  const [chartBusy, setChartBusy] = useState(true);
  const [book, setBook] = useState<BookQuote | null>(null);
  const [bookAt, setBookAt] = useState<number | null>(null);

  useEffect(() => {
    let stop = false;
    setBook(null);
    setBookAt(null);
    const load = () => {
      void getBookQuotes({ data: { symbols: [item.symbol] } })
        .then((result) => {
          if (stop) return;
          const next = result.quotes[0];
          if (!next) return;
          setBook(next);
          setBookAt(Date.now());
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 5_000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [item.symbol]);

  useEffect(() => {
    let stop = false;
    setChartBusy(true);
    setChartError(null);
    setPrints([]);
    void getSessionChart({ data: { symbol: item.symbol } })
      .then((result) => {
        if (stop) return;
        setPrints(result.prints);
        setChartBusy(false);
      })
      .catch((err: unknown) => {
        if (stop) return;
        setChartError(err instanceof Error ? err.message : "Today's prices did not load.");
        setChartBusy(false);
      });
    return () => {
      stop = true;
    };
  }, [item.symbol]);

  const year = (bars ?? []).slice(-252);
  let weekHigh = book?.weekHigh ?? null;
  let weekLow = book?.weekLow ?? null;
  if (weekHigh == null || weekLow == null) {
    const fromBarsHigh = year.reduce((max, bar) => Math.max(max, bar.high), 0);
    const fromBarsLow = year.reduce((min, bar) => Math.min(min, bar.low), Number.POSITIVE_INFINITY);
    if (year.length >= 20) {
      weekHigh = weekHigh ?? (fromBarsHigh > 0 ? fromBarsHigh : null);
      weekLow = weekLow ?? (Number.isFinite(fromBarsLow) ? fromBarsLow : null);
    }
  }
  if (weekHigh != null && item.high != null) weekHigh = Math.max(weekHigh, item.high);
  if (weekLow != null && item.low != null) weekLow = Math.min(weekLow, item.low);

  return (
    <aside className="min-w-0 overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
      <div className="border-b border-line bg-surface-2 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">Today</p>
        <p className="mt-1 text-sm text-muted">
          {item.symbol} session prices. Bid and ask refresh every few seconds
          {bookAt ? ` · ${quoteClock(bookAt)}` : ""}.
        </p>
      </div>
      <div className="p-4">
        {chartBusy ? <p className="text-sm text-muted">Reading today's tape.</p> : null}
        {chartError ? <p className="text-sm text-down">{chartError}</p> : null}
        {prints.length >= 2 ? <SessionChart prints={prints} /> : null}
        <QuoteFacts item={item} book={book} weekHigh={weekHigh} weekLow={weekLow} />
        {!book && chartBusy ? <p className="mt-2 text-xs text-muted">Snapshot, order book and ranges load with the quote.</p> : null}
      </div>
    </aside>
  );
}

function QuoteFacts({ item, book, weekHigh, weekLow }: { item: LiveQuote; book: BookQuote | null; weekHigh: number | null; weekLow: number | null }) {
  const width = item.previous > 0 ? circuitFor(karachiStamp().ymd, item.previous) : 0;
  const lower = book?.lowerLock ?? (item.previous > 0 ? item.previous - width : null);
  const upper = book?.upperLock ?? (item.previous > 0 ? item.previous + width : null);
  const dayLow = book?.dayLow ?? item.low;
  const dayHigh = book?.dayHigh ?? item.high;
  const spread = book?.spread ?? (book?.bid != null && book.ask != null ? book.ask - book.bid : null);
  const last = book?.last ?? item.price;
  const num = (value: number | null | undefined) => (value == null ? "—" : formatInt(value));
  return (
    <div className="mt-4 grid gap-4">
      <section>
        <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Snapshot</h3>
        <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-3 border-t border-line pt-2">
          <Fact label="Open" value={item.open != null ? formatPx(item.open) : "—"} />
          <Fact label="Prev close" value={item.previous > 0 ? formatPx(item.previous) : "—"} />
          <Fact label="Volume" value={num(item.volume)} />
          <Fact label="Current" value={formatPx(item.price)} />
          <Fact label="Free float" value={num(book?.freeFloat)} />
          <Fact label="Shares" value={num(book?.shares)} />
        </dl>
      </section>
      <section>
        <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Order book</h3>
        <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-3 border-t border-line pt-2">
          <Fact label="Bid price" value={book?.bid == null ? "—" : formatPx(book.bid)} />
          <Fact label="Ask price" value={book?.ask == null ? "—" : formatPx(book.ask)} />
          <Fact label="Bid volume" value={book?.bidQty == null ? "—" : formatInt(book.bidQty)} />
          <Fact label="Ask volume" value={book?.askQty == null ? "—" : formatInt(book.askQty)} />
          <Fact label="Spread" value={spread == null ? "—" : formatPx(spread)} />
          <Fact label="Last price" value={formatPx(last)} />
        </dl>
      </section>
      <section>
        <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Ranges</h3>
        <div className="mt-2 grid gap-3 border-t border-line pt-2 sm:grid-cols-3">
          <RangeMeter title="Day range" leftLabel="Day low" rightLabel="Day high" lo={dayLow} hi={dayHigh} value={item.price} />
          <RangeMeter title="52-week range" leftLabel="52 week low" rightLabel="52 week high" lo={weekLow} hi={weekHigh} value={item.price} />
          <RangeMeter title="Circuit breaker" leftLabel="Lower lock" rightLabel="Upper lock" lo={lower} hi={upper} value={item.price} />
        </div>
      </section>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 truncate font-mono text-sm font-semibold">{value}</dd>
    </div>
  );
}

function RangeMeter({ title, leftLabel, rightLabel, lo, hi, value }: { title: string; leftLabel: string; rightLabel: string; lo: number | null; hi: number | null; value: number | null }) {
  const spot = lo != null && hi != null && value != null && hi > lo ? Math.min(100, Math.max(0, ((value - lo) / (hi - lo)) * 100)) : null;
  return (
    <div className="min-w-0">
      <p className="text-xs font-semibold">{title}</p>
      <div className="mt-1 grid grid-cols-2 gap-2">
        <Fact label={leftLabel} value={lo == null ? "—" : formatPx(lo)} />
        <Fact label={rightLabel} value={hi == null ? "—" : formatPx(hi)} />
      </div>
      <div className="relative mt-1 h-1.5 rounded-full bg-[#e6ebed]">
        {spot != null ? <span className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#c43142]" style={{ left: `${spot}%` }} /> : null}
      </div>
    </div>
  );
}

function quoteClock(at: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date(at));
}

function SessionChart({ prints }: { prints: SessionPrint[] }) {
  const width = 420;
  const padL = 6;
  const padR = 46;
  const padT = 12;
  const priceH = 128;
  const volumeH = 36;
  const gap = 16;
  const padB = 18;
  const height = padT + priceH + gap + volumeH + padB;
  const innerW = width - padL - padR;
  const closes = prints.map((print) => print.price);
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min || 1;
  const lo = min - span * 0.08;
  const hi = max + span * 0.08;
  const xOf = (index: number) => padL + (prints.length <= 1 ? innerW / 2 : (index / (prints.length - 1)) * innerW);
  const yOf = (value: number) => padT + priceH - ((value - lo) / (hi - lo || 1)) * priceH;
  const line = prints.map((print, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)},${yOf(print.price).toFixed(1)}`).join("");
  const area = `${line} L${xOf(prints.length - 1).toFixed(1)},${(padT + priceH).toFixed(1)} L${xOf(0).toFixed(1)},${(padT + priceH).toFixed(1)} Z`;
  const up = prints[prints.length - 1].price >= prints[0].price;
  const color = up ? "#0d7a4b" : "#c43142";
  const volMax = Math.max(...prints.map((print) => print.volume), 1);
  const volumeTop = padT + priceH + gap;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-52 w-full" role="img" aria-label="Today's price and volume">
      <rect x="0" y="0" width={width} height={height} rx="12" fill="#f3f6f5" />
      <path d={area} fill={color} opacity="0.12" />
      <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
      <text x={width - 4} y={yOf(hi) + 4} textAnchor="end" fontSize="10" fill="#5c6e76" fontFamily="IBM Plex Mono, ui-monospace, monospace">
        {formatPx(hi)}
      </text>
      <text x={width - 4} y={yOf(lo) + 4} textAnchor="end" fontSize="10" fill="#5c6e76" fontFamily="IBM Plex Mono, ui-monospace, monospace">
        {formatPx(lo)}
      </text>
      <text x={padL} y={volumeTop - 2} fontSize="9" fill="#5c6e76">
        Volume
      </text>
      {prints.map((print, index) => {
        const slot = innerW / prints.length;
        const h = (print.volume / volMax) * (volumeH - 4);
        return <rect key={`${print.time}-${index}`} x={padL + index * slot} y={volumeTop + volumeH - h} width={Math.max(1, slot - 0.6)} height={Math.max(h, 0.6)} fill={color} opacity="0.5" />;
      })}
      <text x={padL} y={height - 4} fontSize="10" fill="#5c6e76">
        {prints[0]?.time}
      </text>
      <text x={width - padR} y={height - 4} textAnchor="end" fontSize="10" fill="#5c6e76">
        {prints[prints.length - 1]?.time}
      </text>
    </svg>
  );
}
