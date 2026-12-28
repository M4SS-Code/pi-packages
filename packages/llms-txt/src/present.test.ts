import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { presentPage } from "./present";

describe("presentPage", () => {
  // ~190 bytes per line: 500 lines ≈ 95KB, past pi's 50KB page limit.
  const longLine = (i: number) => `line ${i} ${"x".repeat(180)}`;
  const bigContent = Array.from({ length: 500 }, (_, i) =>
    longLine(i + 1),
  ).join("\n");

  it("returns short content whole with a no-truncation note", () => {
    const { text, page } = presentPage(
      "# Doc\n- a\n- b",
      1,
      false,
      "/cache/x.json",
    );
    assert.equal(page.truncated, false);
    assert.equal(page.nextOffset, undefined);
    assert.match(text, /Lines 1-3 of 3\. Truncated: no\./);
    assert.doesNotMatch(text, /Next part/);
    assert.doesNotMatch(text, /cached at/);
  });

  it("names the next offset and the cache path on a truncated page", () => {
    const { text, page } = presentPage(bigContent, 1, false, "/cache/x.json");
    assert.equal(page.truncated, true);
    assert.ok(page.nextOffset !== undefined && page.nextOffset > 1);
    assert.match(text, /Truncated: yes\./);
    assert.match(
      text,
      new RegExp(`Next part: llms_txt with offset=${page.nextOffset}\\.`),
    );
    assert.match(text, /Full content cached at \/cache\/x\.json/);
  });

  it("serves a later page from the given offset", () => {
    const first = presentPage(bigContent, 1, false, "/cache/x.json");
    assert.ok(first.page.nextOffset !== undefined);
    const second = presentPage(bigContent, first.page.nextOffset!, false, "/c");
    assert.equal(second.page.startLine, first.page.nextOffset);
    assert.match(second.text, new RegExp(`^line ${first.page.nextOffset}\\b`));
  });

  it("keeps paging until the last page has no next offset", () => {
    let offset = 1;
    let pages = 0;
    for (;;) {
      const { page } = presentPage(bigContent, offset, false, "/c");
      pages++;
      if (page.nextOffset === undefined) {
        // The last page ends at the final line of the content.
        assert.equal(page.truncated, false);
        assert.equal(page.endLine, page.totalLines);
        break;
      }
      assert.ok(page.truncated);
      offset = page.nextOffset;
      assert.ok(pages < 100);
    }
    assert.ok(pages > 1);
  });

  it("reports an incomplete download at the byte cap", () => {
    const { text } = presentPage("partial", 1, true, "/cache/x.json");
    assert.match(text, /download cap; the cached content is incomplete\./);
    assert.doesNotMatch(text, /forceRefresh/);
  });
});
