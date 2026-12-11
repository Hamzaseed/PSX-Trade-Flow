import { useEffect, useRef, useState } from "react";
import type { Time } from "lightweight-charts";
import type { ChartModel, Zone } from "@/lib/scan";

type Rect = {
  key: string;
  left: number;
  width: number;
  top: number;
  height: number;
  side: Zone["side"];
};

function token(name: string, fallback: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export function PriceChart({ model, livePrice, className = "h-64 sm:h-80" }: { model: ChartModel; livePrice?: number | null; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [rects, setRects] = useState<Rect[]>([]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let dead = false;
    let cleanup = () => {};

    void import("lightweight-charts").then((lc) => {
      if (dead || !host.current) return;
      const bg = token("--color-bg", "#0c1117");
      const fg = token("--color-muted", "#8b9bb0");
      const grid = token("--color-line", "#2a3646");
      const accent = token("--color-accent", "#e2a23a");
      const up = token("--color-up", "#3dbe86");
      const down = token("--color-down", "#e36b74");
      const impulse = token("--color-impulse", "#6cb6ff");
      const text = token("--color-fg", "#e6edf3");

      const chart = lc.createChart(host.current, {
        autoSize: true,
        layout: {
          background: { type: lc.ColorType.Solid, color: bg },
          textColor: fg,
          fontFamily: '"IBM Plex Sans", sans-serif',
        },
        grid: {
          vertLines: { color: grid },
          horzLines: { color: grid },
        },
        crosshair: { mode: lc.CrosshairMode.Normal },
        rightPriceScale: { borderColor: grid },
        timeScale: { borderColor: grid, rightOffset: 4 },
        handleScroll: true,
        handleScale: true,
      });

      const candles = chart.addCandlestickSeries({
        upColor: up,
        downColor: down,
        borderVisible: false,
        wickUpColor: up,
        wickDownColor: down,
      });
      candles.setData(
        model.bars.map((bar) => ({
          time: bar.time as Time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
        })),
      );

      const addLine = (points: ChartModel["ema13"], color: string, width: 1 | 2, style?: number) => {
        if (points.length === 0) return;
        const series = chart.addLineSeries({
          color,
          lineWidth: width,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          lineStyle: style,
        });
        series.setData(points.map((p) => ({ time: p.time as Time, value: p.value })));
      };

      addLine(model.ema13, accent, 2);
      addLine(model.ema50, up, 1);
      addLine(model.ema100, impulse, 1);
      addLine(model.ema200, fg, 1);
      addLine(model.vwap, text, 1, lc.LineStyle.Dashed);

      const toneColor = {
        accent,
        down,
        up,
        muted: fg,
        fg: text,
      };
      for (const level of model.levels) {
        candles.createPriceLine({
          price: level.price,
          color: toneColor[level.tone],
          lineWidth: 1,
          lineStyle: level.title === "Entry" || level.title === "SL" ? lc.LineStyle.Solid : lc.LineStyle.Dashed,
          axisLabelVisible: true,
          title: level.title,
        });
      }
      if (livePrice != null && livePrice > 0) {
        candles.createPriceLine({
          price: livePrice,
          color: "#c4a15a",
          lineWidth: 2,
          lineStyle: lc.LineStyle.Solid,
          axisLabelVisible: true,
          title: "Live",
        });
      }

      chart.timeScale().fitContent();

      const paint = () => {
        const next: Rect[] = [];
        model.zones.forEach((zone, index) => {
          const x1 = chart.timeScale().timeToCoordinate(zone.from as Time);
          const x2 = chart.timeScale().timeToCoordinate(zone.to as Time);
          const yTop = candles.priceToCoordinate(zone.top);
          const yBot = candles.priceToCoordinate(zone.bottom);
          if (x1 == null || x2 == null || yTop == null || yBot == null) return;
          const top = Math.min(yTop, yBot);
          const height = Math.max(3, Math.abs(yBot - yTop));
          next.push({
            key: `${zone.side}-${index}`,
            left: Math.min(x1, x2),
            width: Math.max(8, Math.abs(x2 - x1)),
            top,
            height,
            side: zone.side,
          });
        });
        setRects(next);
      };

      chart.timeScale().subscribeVisibleLogicalRangeChange(paint);
      chart.timeScale().subscribeSizeChange(paint);
      paint();

      cleanup = () => {
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(paint);
        chart.timeScale().unsubscribeSizeChange(paint);
        chart.remove();
      };
    });

    return () => {
      dead = true;
      cleanup();
    };
  }, [model, livePrice]);

  return (
    <div className={`relative w-full ${className}`}>
      <div ref={host} className="h-full w-full" />
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {rects.map((rect) => (
          <div
            key={rect.key}
            className={
              rect.side === "demand"
                ? "absolute border border-up/70 bg-up/15"
                : "absolute border border-down/70 bg-down/15"
            }
            style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
          />
        ))}
      </div>
    </div>
  );
}
