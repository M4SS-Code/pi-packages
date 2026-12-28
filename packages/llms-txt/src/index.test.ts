import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderResultText, type LlmsTxtDetails } from "./index";

function details(overrides: Partial<LlmsTxtDetails> = {}): LlmsTxtDetails {
  return {
    hit: true,
    status: 200,
    truncated: true,
    miss: false,
    downloadTruncated: false,
    startLine: 1,
    endLine: 120,
    totalLines: 200,
    nextOffset: 121,
    ...overrides,
  };
}

describe("renderResultText", () => {
  it("names the shown end line rather than total lines", () => {
    const text = renderResultText("page one", details(), true);
    assert.match(text, /Lines 1-120 — more parts follow \(offset=121\)/);
    assert.doesNotMatch(text, /1-200/);
  });

  it("omits the paging note on the last page", () => {
    const text = renderResultText(
      "page three",
      details({
        truncated: false,
        startLine: 201,
        endLine: 240,
        totalLines: 240,
        nextOffset: undefined,
      }),
      true,
    );
    assert.equal(text, "page three");
  });
});
