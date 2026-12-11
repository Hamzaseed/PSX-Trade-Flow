import { useEffect, useState } from "react";
import { formatInt, formatPx } from "@/lib/format";
import { read15, type Read15 } from "@/lib/intraday-15";
import { getSessionChart, type SessionPrint } from "@/lib/psx.functions";

function karachiMinute(): number {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  const [hour, minute] = clock.split(":").map(Number);
  return hour * 60 + minute;
}

export function Intraday15({ symbol, livePrice }: { symbol: string; livePrice: number | null }) {
  const [prints, setPrints] = useState<SessionPrint[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(karachiMinute);

  useEffect(() => {
    let stop = false;
    const load = () => {
      setNow(karachiMinute());
      void getSessionChart({ data: { symbol } })
        .then((result) => {
          if (stop) return;
          setPrints(result.prints);
          setError(null);
        })
        .catch((err: unknown) => {
          if (stop) return;
          setError(err instanceof Error ? err.message : "Today's tape did not load.");
        });
    };
    setPrints(null);
    setError(null);
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [symbol]);

  const read = prints ? read15(prints, livePrice, now) : null;

  return (
    <section className="mx-auto grid w-full max-w-6xl gap-3 px-3 py-3 sm:px-4">
      <div className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
        <p className="text-xs font-semibold tracking-[0.14em] text-accent">15 MIN · VWAP RECLAIM</p>
        <p className="mt-1 text-sm text-muted">After 9:45. Long only when VWAP is rising, a 15-minute bar dips to VWAP and closes back above it, and that bar trades more than the one before. Once +DI and -DI are ready, +DI must lead.</p>
        {prints == null && !error ? <p className="mt-3 text-sm text-muted">Reading today's tape.</p> : null}
        {error ? <p className="mt-3 text-sm text-down">{error}</p> : null}
        {read ? <Readout read={read} /> : null}
      </div>
      {read && read.bars.length > 0 ? (
        <div className="overflow-auto rounded-2xl border border-line bg-surface">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-muted">
              <tr className="border-b border-line">
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-2 py-2 text-right font-medium">Open</th>
                <th className="px-2 py-2 text-right font-medium">High</th>
                <th className="px-2 py-2 text-right font-medium">Low</th>
                <th className="px-2 py-2 text-right font-medium">Close</th>
                <th className="px-2 py-2 text-right font-medium">VWAP</th>
                <th className="px-2 py-2 text-right font-medium">Volume</th>
              </tr>
            </thead>
            <tbody>
              {read.bars.map((bar) => (
                <tr key={bar.time} className={`border-b border-line last:border-0 ${bar.time === read.barTime && read.long ? "bg-[#0B7A53]/10" : ""}`}>
                  <td className="px-3 py-2 font-mono">{bar.time}</td>
                  <td className="px-2 py-2 text-right font-mono">{formatPx(bar.open)}</td>
                  <td className="px-2 py-2 text-right font-mono">{formatPx(bar.high)}</td>
                  <td className="px-2 py-2 text-right font-mono">{formatPx(bar.low)}</td>
                  <td className="px-2 py-2 text-right font-mono">{formatPx(bar.close)}</td>
                  <td className="px-2 py-2 text-right font-mono">{bar.vwap == null ? "—" : formatPx(bar.vwap)}</td>
                  <td className="px-2 py-2 text-right font-mono">{formatInt(bar.volume)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function Readout({ read }: { read: Read15 }) {
  const slope = read.slope === "up" ? "Rising" : read.slope === "flat" ? "Flat" : read.slope === "down" ? "Falling" : "Waiting";
  return (
    <div className="mt-3 grid gap-2">
      {read.long ? (
        <p className="rounded-xl border border-[#0B7A53]/30 bg-[#0B7A53]/10 px-3 py-2 text-sm text-[#0B7A53]" role="status">
          VWAP reclaim long{read.buyersLead ? ". +DI is above -DI" : ""}. Stop under {read.stop == null ? "the bar" : formatPx(read.stop)}.
        </p>
      ) : (
        <p className="text-sm text-muted">{waiting(read)}</p>
      )}
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="Price" value={read.price == null ? "—" : formatPx(read.price)} />
        <Stat label="VWAP" value={read.vwap == null ? "—" : formatPx(read.vwap)} />
        <Stat label="VWAP slope" value={slope} />
        <Stat label="+DI" value={read.plusDI == null ? "—" : read.plusDI.toFixed(1)} />
        <Stat label="-DI" value={read.minusDI == null ? "—" : read.minusDI.toFixed(1)} />
        <Stat label="Stop" value={read.stop == null ? "—" : formatPx(read.stop)} />
      </dl>
    </div>
  );
}

function waiting(read: Read15): string {
  if (!read.sessionReady) return "Waiting for 9:45. The first 30 minutes are left out.";
  if (read.barTime == null) return "Waiting for a closed 15-minute bar after 9:45.";
  if (read.slope === "wait") return "VWAP slope needs about 45 minutes of tape.";
  if (read.slope === "flat") return "VWAP is flat. That is a range day, so there is no long.";
  if (read.slope === "down") return "VWAP is falling, so there is no long.";
  if (!read.reclaim) return "No reclaim yet. The last closed bar did not dip to VWAP and close back above it.";
  if (!read.volumeOk) return "The reclaim bar did not trade more than the bar before it.";
  if (read.buyersLead === false) return "+DI is not above -DI, so buyers do not lead.";
  return "Price is back under VWAP, so the long is off.";
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-surface-2 px-3 py-2">
      <dt className="text-[11px] uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 font-mono text-sm">{value}</dd>
    </div>
  );
}
