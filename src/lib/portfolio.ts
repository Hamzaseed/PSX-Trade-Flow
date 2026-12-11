export type TradeSide = "buy" | "sell";

export type Trade = {
  id: string;
  at: string;
  side: TradeSide;
  symbol: string;
  qty: number;
  price: number;
  note: string;
  created: number;
};

export type Position = {
  symbol: string;
  qty: number;
  cost: number;
  avg: number;
  realized: number;
};

export function orderTrades(trades: Trade[]): Trade[] {
  return [...trades].sort((a, b) => a.at.localeCompare(b.at) || a.created - b.created);
}

export function checkBook(trades: Trade[]): string | null {
  const lots = new Map<string, number>();
  for (const trade of orderTrades(trades)) {
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(trade.symbol)) return `${trade.symbol} is not a symbol.`;
    if (!Number.isInteger(trade.qty) || trade.qty <= 0) return "Shares must be a whole number above zero.";
    if (!(trade.price > 0)) return "Price must be above zero.";
    const held = lots.get(trade.symbol) ?? 0;
    if (trade.side === "sell" && trade.qty > held) return `Cannot sell ${trade.qty} ${trade.symbol}. Only ${held} are in hand.`;
    lots.set(trade.symbol, held + (trade.side === "buy" ? trade.qty : -trade.qty));
  }
  return null;
}

export function foldBook(trades: Trade[]): { positions: Position[]; realized: number } {
  const lots = new Map<string, { qty: number; cost: number; realized: number }>();
  for (const trade of orderTrades(trades)) {
    const lot = lots.get(trade.symbol) ?? { qty: 0, cost: 0, realized: 0 };
    if (trade.side === "buy") {
      lot.qty += trade.qty;
      lot.cost += trade.qty * trade.price;
    } else {
      const avg = lot.qty > 0 ? lot.cost / lot.qty : 0;
      const qty = Math.min(trade.qty, lot.qty);
      lot.realized += (trade.price - avg) * qty;
      lot.cost -= avg * qty;
      lot.qty -= qty;
      if (lot.qty === 0) lot.cost = 0;
    }
    lots.set(trade.symbol, lot);
  }
  const positions = [...lots.entries()]
    .filter(([, lot]) => lot.qty > 0 || lot.realized !== 0)
    .map(([symbol, lot]) => ({
      symbol,
      qty: lot.qty,
      cost: lot.cost,
      avg: lot.qty > 0 ? lot.cost / lot.qty : 0,
      realized: lot.realized,
    }));
  const realized = positions.reduce((sum, lot) => sum + lot.realized, 0);
  return { positions, realized };
}
