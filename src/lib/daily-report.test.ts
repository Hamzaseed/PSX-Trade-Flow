import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bearerToken, parseReport } from "./daily-report.ts";

describe("daily report", () => {
  it("accepts a long-setup report and rejects a bad date", () => {
    const ok = parseReport({
      date: "2026-11-12",
      title: "PSX Long Setups - 12 Nov 2026",
      kse100_view: "Index holds above 160k.",
      kse100_supports: ["176k-177k"],
      kse100_resistances: ["171,171 (200 DMA)"],
      setups: [
        {
          symbol: "PPL",
          summary: "Higher low on the daily.",
          entry: "210-215",
          stop_loss: "207",
          targets: ["228-230", "236.50"],
          sources: [{ name: "Akseer x Alpha Capital", url: "https://example.com/ppl" }],
          agreement: 2,
        },
      ],
      disclaimer: "Not investment advice.",
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.deepEqual(ok.report.kse100_supports, ["176k-177k"]);
      assert.deepEqual(ok.report.kse100_resistances, ["171,171 (200 DMA)"]);
    }
    assert.equal(parseReport({ date: "2026-02-31", title: "x", setups: [], disclaimer: "y" }).ok, false);
    assert.equal(parseReport({ date: "2026-11-12", title: "", setups: [], disclaimer: "y" }).ok, false);
    assert.equal(bearerToken("Bearer znAnO4dXrYvF0KkcpM3DgFYRNr-m0ecy"), "znAnO4dXrYvF0KkcpM3DgFYRNr-m0ecy");
    assert.equal(bearerToken("  bearer   znAnO4dXrYvF0KkcpM3DgFYRNr-m0ecy  "), "znAnO4dXrYvF0KkcpM3DgFYRNr-m0ecy");
    assert.equal(bearerToken('Bearer "znAnO4dXrYvF0KkcpM3DgFYRNr-m0ecy"'), "znAnO4dXrYvF0KkcpM3DgFYRNr-m0ecy");
  });
});
