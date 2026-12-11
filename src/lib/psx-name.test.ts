import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeName } from "./psx.functions.ts";

describe("decodeName", () => {
  it("decodes named and numeric HTML entities", () => {
    assert.equal(decodeName("Trust Securities &amp; Co"), "Trust Securities & Co");
    assert.equal(decodeName("Say &quot;hello&quot;"), 'Say "hello"');
    assert.equal(decodeName("O&#39;Brien"), "O'Brien");
    assert.equal(decodeName("A&apos;B"), "A'B");
    assert.equal(decodeName("A &lt; B &gt; C"), "A < B > C");
    assert.equal(decodeName("&#65;&#x42;"), "AB");
    assert.equal(decodeName("A & B"), "A & B");
  });
});
