import { describe, expect, test } from "bun:test";
import { chunkNote, splitListItems, splitText, type HeadingInfo } from "./chunker";

const h = (heading: string, level: number, line: number): HeadingInfo => ({
  heading,
  level,
  line,
  endLine: line,
});

const base = { frontmatterEndLine: null, maxChunkChars: 4000 };

describe("chunkNote", () => {
  test("a note without headings is one chunk named after the file", () => {
    const chunks = chunkNote({ ...base, path: "a/b/Note.md", content: "hello\n\nworld", headings: [] });
    expect(chunks).toEqual([
      { breadcrumbs: "Note", text: "hello\n\nworld", embedText: "Note\n\nhello\n\nworld" },
    ]);
  });

  test("frontmatter is left out", () => {
    const chunks = chunkNote({
      ...base,
      path: "Note.md",
      content: "---\ntags: [x]\n---\nbody",
      headings: [],
      frontmatterEndLine: 2,
    });
    expect(chunks.map((c) => c.text)).toEqual(["body"]);
  });

  test("text before the first heading, then one chunk per heading with its path", () => {
    const content = ["intro", "# Title", "t body", "## A", "a body", "### A1", "a1 body", "## B", "b body"].join("\n");
    const headings = [h("Title", 1, 1), h("A", 2, 3), h("A1", 3, 5), h("B", 2, 7)];
    const chunks = chunkNote({ ...base, path: "Note.md", content, headings });
    expect(chunks.map((c) => [c.breadcrumbs, c.text])).toEqual([
      ["Note", "intro"],
      ["Note > Title", "# Title\nt body"],
      ["Note > Title > A", "## A\na body"],
      ["Note > Title > A > A1", "### A1\na1 body"],
      ["Note > Title > B", "## B\nb body"],
    ]);
  });

  test("headings with no body of their own are not embedded", () => {
    const content = "# Title\n## Empty\n\n## Full\nx";
    const headings = [h("Title", 1, 0), h("Empty", 2, 1), h("Full", 2, 3)];
    const chunks = chunkNote({ ...base, path: "Note.md", content, headings });
    expect(chunks.map((c) => c.breadcrumbs)).toEqual(["Note > Title > Full"]);
  });

  test("emoji, full-width brackets and slashes in headings are kept as written", () => {
    const content = "# 📝 本日の振り返り（事実）\n## 個人/家族\n子供が発熱";
    const headings = [h("📝 本日の振り返り（事実）", 1, 0), h("個人/家族", 2, 1)];
    const chunks = chunkNote({ ...base, path: "Daily log/2026-09-03.md", content, headings });
    expect(chunks[0].breadcrumbs).toBe("2026-09-03 > 📝 本日の振り返り（事実） > 個人/家族");
    expect(chunks[0].embedText).toBe(
      "2026-09-03 > 📝 本日の振り返り（事実） > 個人/家族\n\n## 個人/家族\n子供が発熱",
    );
  });

  test("a long section is split at blank lines and every part keeps the breadcrumbs", () => {
    const content = "## H\naaaaaaaaaa\n\nbbbbbbbbbb\n\ncccccccccc";
    const chunks = chunkNote({ ...base, maxChunkChars: 20, path: "Note.md", content, headings: [h("H", 2, 0)] });
    expect(chunks.map((c) => c.text)).toEqual(["## H\naaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"]);
    expect(new Set(chunks.map((c) => c.breadcrumbs))).toEqual(new Set(["Note > H"]));
  });

  test("a note with only frontmatter has no chunks", () => {
    const chunks = chunkNote({ ...base, path: "Note.md", content: "---\na: 1\n---\n", headings: [], frontmatterEndLine: 2 });
    expect(chunks).toEqual([]);
  });

  // Review Focus 1: Obsidian does not list "# ..." inside code blocks as a heading.
  test("lines that look like headings but are not in the heading list stay in the body", () => {
    const content = "# Setup\n```bash\n# not a heading\necho hi\n```";
    const chunks = chunkNote({ ...base, path: "Note.md", content, headings: [h("Setup", 1, 0)] });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toContain("# not a heading");
  });

  // Review Focus 2
  test("CRLF line endings leave no carriage returns behind", () => {
    const chunks = chunkNote({ ...base, path: "Note.md", content: "# T\r\nbody\r\n", headings: [h("T", 1, 0)] });
    expect(chunks.map((c) => c.text)).toEqual(["# T\nbody"]);
    expect(chunks[0].embedText.includes("\r")).toBe(false);
  });
});

// Issue #52: one matching item in a long list was diluted by the others and cut out of the result text.
describe("splitListItems", () => {
  const item = (name: string, chars: number, marker = "-") => `${marker} ${name} `.padEnd(chars, "x");

  test("a section up to 800 characters stays whole", () => {
    const text = ["# H", item("a", 390), item("b", 390)].join("\n");
    expect(text.length).toBeLessThanOrEqual(800);
    expect(splitListItems(text)).toEqual([text]);
  });

  test("a longer one is split at top-level items; the heading and intro stay with the first", () => {
    const [a, b, c] = [item("a", 300), item("b", 300), item("c", 300)];
    expect(splitListItems(["# H", "intro", "", a, b, c].join("\n"))).toEqual([`# H\nintro\n\n${a}`, b, c]);
  });

  test("nested items, continuation lines and blank lines stay with their parent", () => {
    const a = [item("a", 200), "    - child", "", "\t- tab child", "  continued"].join("\n") + "y".repeat(300);
    const b = [item("b", 200), "    1. child"].join("\n") + "y".repeat(300);
    expect(splitListItems(`${a}\n\n${b}`)).toEqual([a, b]);
  });

  test("short items are joined until a part has 200 characters", () => {
    const items = Array.from({ length: 12 }, (_, i) => item(`i${i}`, 90));
    const parts = splitListItems(items.join("\n"));
    expect(parts).toEqual([0, 3, 6, 9].map((i) => items.slice(i, i + 3).join("\n")));
  });

  test("a long intro is its own part, so the first item is not cut out of the result text", () => {
    const intro = `# H\n${"p".repeat(500)}`;
    const [a, b] = [item("a", 300), item("b", 300)];
    expect(splitListItems([intro, a, b].join("\n"))).toEqual([intro, a, b]);
  });

  test("ordered lists and * or + markers count as items", () => {
    const items = [item("a", 300, "1."), item("b", 300, "2)"), item("c", 300, "*"), item("d", 300, "+")];
    expect(splitListItems(items.join("\n"))).toEqual(items);
  });

  test("lines that look like items inside a code block do not split it", () => {
    const code = ["```yaml", item("x", 500), "~~~", item("y", 500), "```"].join("\n");
    expect(splitListItems(code)).toEqual([code]);
    const [a, b] = [`- a\n  ${code.split("\n").join("\n  ")}`, item("b", 300)];
    expect(splitListItems(`${a}\n${b}`)).toEqual([a, b]);
  });

  test("a single item, or prose without a list, is left whole", () => {
    const one = `${item("a", 500)}\n    - ${"c".repeat(500)}`;
    expect(splitListItems(one)).toEqual([one]);
    expect(splitListItems("p".repeat(2000))).toEqual(["p".repeat(2000)]);
  });

  test("chunkNote gives every part the section's breadcrumbs and still cuts items over the limit", () => {
    const content = ["# 記録", item("a", 300), item("b", 1000), item("c", 300)].join("\n");
    const chunks = chunkNote({ ...base, maxChunkChars: 600, path: "2026-01-05.md", content, headings: [h("記録", 1, 0)] });
    expect(chunks.map((c) => c.text.length)).toEqual([305, 600, 400, 300]);
    expect(new Set(chunks.map((c) => c.breadcrumbs))).toEqual(new Set(["2026-01-05 > 記録"]));
    expect(chunks[3].embedText).toBe(`2026-01-05 > 記録\n\n${item("c", 300)}`);
  });
});

describe("splitText", () => {
  test("text within the limit is returned as is", () => {
    expect(splitText("short", 10)).toEqual(["short"]);
  });
  test("a limit below 1 returns the text whole instead of looping", () => {
    expect(splitText("abc\n\ndef", 0)).toEqual(["abc\n\ndef"]);
  });
  test("a single paragraph over the limit is cut at the limit", () => {
    const text = "# H\n" + "x".repeat(25);
    const parts = splitText(text, 10);
    expect(parts.every((p) => p.length <= 10)).toBe(true);
    expect(parts.join("")).toBe(text);
  });
});
