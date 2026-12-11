import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkBook, foldBook, type Trade } from "./portfolio.ts";

function trade(partial: Partial<Trade> & Pick<Trade, "side" | "qty" | "price">): Trade {
  return {
    id: partial.id ?? String(partial.created ?? 1),
    at: partial.at ?? "2026-11-01",
    side: partial.side,
    symbol: partial.symbol ?? "FCCL",
    qty: partial.qty,
    price: partial.price,
    note: "",
    created: partial.created ?? 1,
  };
}

describe("portfolio book", () => {
  it("averages buys and realizes a partial sell", () => {
    const trades = [
      trade({ side: "buy", qty: 100, price: 50, created: 1 }),
      trade({ side: "buy", qty: 100, price: 70, created: 2, at: "2026-11-02" }),
      trade({ side: "sell", qty: 50, price: 80, created: 3, at: "2026-11-03" }),
    ];
    assert.equal(checkBook(trades), null);
    const book = foldBook(trades);
    const lot = book.positions.find((item) => item.symbol === "FCCL");
    assert.ok(lot);
    assert.equal(lot.qty, 150);
    assert.ok(Math.abs(lot.avg - 60) < 1e-9);
    assert.ok(Math.abs(lot.realized - 1000) < 1e-6);
    assert.ok(Math.abs(book.realized - 1000) < 1e-6);
  });

  it("refuses a sell that is larger than the shares in hand", () => {
    const trades = [trade({ side: "buy", qty: 10, price: 5 }), trade({ side: "sell", qty: 12, price: 6, created: 2, at: "2026-11-02" })];
    assert.match(checkBook(trades) ?? "", /Cannot sell/);
  });
});
