import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { circuitFor, circuitPct, tick } from "./circuit.ts";

describe("PSX circuit schedule", () => {
  it("keeps 5% until the 2020 ramp, then the fortnightly steps through 7.5%", () => {
    assert.equal(circuitPct("2019-12-31"), 0.05);
    assert.equal(circuitPct("2020-01-19"), 0.05);
    assert.equal(circuitPct("2020-01-20"), 0.055);
    assert.equal(circuitPct("2020-02-04"), 0.06);
    assert.equal(circuitPct("2020-02-19"), 0.065);
    assert.equal(circuitPct("2020-03-05"), 0.07);
    assert.equal(circuitPct("2020-03-19"), 0.07);
    assert.equal(circuitPct("2020-03-20"), 0.075);
    assert.equal(circuitPct("2024-05-26"), 0.075);
  });

  it("follows PSX/N-477 from 27 May 2024 and reaches 10% on 22 July 2024", () => {
    assert.equal(circuitPct("2024-05-27"), 0.08);
    assert.equal(circuitPct("2024-06-10"), 0.085);
    assert.equal(circuitPct("2024-06-24"), 0.09);
    assert.equal(circuitPct("2024-07-08"), 0.095);
    assert.equal(circuitPct("2024-07-21"), 0.095);
    assert.equal(circuitPct("2024-07-22"), 0.1);
    assert.equal(circuitPct("2026-11-26"), 0.1);
  });

  it("uses the percent or Re 1, whichever is higher", () => {
    assert.equal(circuitFor("2024-07-22", 50), 5);
    assert.equal(circuitFor("2024-03-01", 40), 3);
    assert.equal(circuitFor("2024-07-22", 8), 1);
    assert.equal(circuitFor("2019-06-01", 30), 1.5);
    assert.equal(circuitFor("2019-06-01", 8), 1);
  });

  it("ticks every regular-market price by one paisa", () => {
    assert.equal(tick(4.5), 0.01);
    assert.equal(tick(100), 0.01);
    assert.equal(tick(250.5), 0.01);
  });
});
