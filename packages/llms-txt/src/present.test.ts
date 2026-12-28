import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { presentPage, resolveLinks } from "./present";

describe("resolveLinks", () => {
  it("resolves relative targets against the file URL", () => {
    const out = resolveLinks(
      "# Title\n\n## Docs\n\n- [Quick start](quickstart.md)\n- [Guide](/guide)\n",
      "https://example.com/llms.txt",
    );
    assert.equal(
      out,
      "# Title\n\n## Docs\n\n- [Quick start](https://example.com/quickstart.md)\n- [Guide](https://example.com/guide)\n",
    );
  });

  it("resolves against a subpath file URL like the fetched page", () => {
    const out = resolveLinks(
      "# Title\n\n- [Page](page.md)\n",
      "https://example.com/docs/llms.txt",
    );
    assert.match(out, /\(https:\/\/example\.com\/docs\/page\.md\)/);
  });

  it("prefers a declared Base URL and appends its missing trailing slash", () => {
    const content = [
      "# Title",
      "",
      "Base URL: https://example.com/docs",
      "",
      "## Docs",
      "",
      "- [Page](page.md)\n",
    ].join("\n");
    const out = resolveLinks(content, "https://example.com/llms.txt");
    assert.match(out, /\(https:\/\/example\.com\/docs\/page\.md\)/);
  });

  it("ignores a Base URL line that appears only after the first heading", () => {
    const content = [
      "# Title",
      "",
      "## Docs",
      "",
      "Base URL: https://elsewhere.com/",
      "",
      "- [Page](page.md)\n",
    ].join("\n");
    const out = resolveLinks(content, "https://example.com/llms.txt");
    assert.match(out, /\(https:\/\/example\.com\/page\.md\)/);
  });

  it("keeps an invalid Base URL declaration from replacing the base", () => {
    const content = "# Title\n\nBase URL: not a url\n\n- [Page](page.md)\n";
    const out = resolveLinks(content, "https://example.com/llms.txt");
    assert.match(out, /\(https:\/\/example\.com\/page\.md\)/);
  });

  it("leaves absolute targets, other schemes, and fragments alone", () => {
    const out = resolveLinks(
      "- [Site](https://other.example/x.md)\n" +
        "- [Mail](mailto:a@example.com)\n" +
        "- [Jump](#section)\n",
      "https://example.com/llms.txt",
    );
    assert.match(out, /\(https:\/\/other\.example\/x\.md\)/);
    assert.match(out, /\(mailto:a@example\.com\)/);
    assert.match(out, /\(#section\)/);
  });

  it("resolves only outside fenced code blocks", () => {
    const out = resolveLinks(
      "```\nBase URL: https://fenced.example/\n- [Page](page.md)\n```\n- [Real](real.md)\n",
      "https://example.com/llms.txt",
    );
    assert.equal(
      out,
      "```\nBase URL: https://fenced.example/\n- [Page](page.md)\n```\n" +
        "- [Real](https://example.com/real.md)\n",
    );
  });

  it("resolves a page that it already resolved, changing nothing", () => {
    const once = resolveLinks(
      "# T\n\n- [P](p.md)\n",
      "https://example.com/llms.txt",
    );
    assert.equal(resolveLinks(once, "https://example.com/llms.txt"), once);
  });
});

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
