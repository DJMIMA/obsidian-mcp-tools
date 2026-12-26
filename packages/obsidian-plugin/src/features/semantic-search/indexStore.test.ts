import { describe, expect, test } from "bun:test";
import {
  IndexStore,
  SHARD_COUNT,
  headingExcluded,
  headingPatterns,
  normalize,
  shardOf,
  type StoredChunk,
} from "./indexStore";

const stat = { mtime: 1, size: 10, hash: "h" };
const chunk = (text: string, vector: number[]): StoredChunk => ({
  breadcrumbs: `n > ${text}`,
  text,
  textHash: `t-${text}`,
  vector: Float32Array.from(vector),
});

describe("shardOf", () => {
  test("is stable and within range", () => {
    for (const path of ["a.md", "日記/2026-09-03.md", "My Notes/x.md"]) {
      expect(shardOf(path)).toBe(shardOf(path));
      expect(shardOf(path)).toBeGreaterThanOrEqual(0);
      expect(shardOf(path)).toBeLessThan(SHARD_COUNT);
    }
  });
});

describe("IndexStore", () => {
  test("stores normalized vectors and counts notes, failures and chunks", () => {
    const store = new IndexStore("fp", 2);
    store.putNote("a.md", stat, [chunk("A", [3, 4])]);
    store.putFailedNote("b.md", stat, "HTTP 400: too long");
    expect(Array.from(store.get("a.md")!.chunks[0].vector)).toEqual([0.6000000238418579, 0.800000011920929]);
    expect(store.stats()).toEqual({ notes: 2, failedNotes: 1, chunks: 1 });
    expect(store.failures()).toEqual([{ path: "b.md", error: "HTTP 400: too long" }]);
  });

  test("ranks by cosine similarity and honours limit and folder filters", () => {
    const store = new IndexStore("fp", 2);
    store.putNote("x/a.md", stat, [chunk("east", [1, 0])]);
    store.putNote("y/b.md", stat, [chunk("north", [0, 1])]);
    store.putNote("x/c.md", stat, [chunk("northeast", [1, 1])]);
    const query = Float32Array.from([1, 0.1]);
    expect(store.search(query, { limit: 3 }).map((h) => h.text)).toEqual(["east", "northeast", "north"]);
    expect(store.search(query, { limit: 1 }).map((h) => h.text)).toEqual(["east"]);
    expect(store.search(query, { limit: 3, folders: ["y/"] }).map((h) => h.path)).toEqual(["y/b.md"]);
    expect(store.search(query, { limit: 3, excludeFolders: ["x/"] }).map((h) => h.path)).toEqual(["y/b.md"]);
    const top = store.search(query, { limit: 1 })[0];
    expect(top).toMatchObject({ path: "x/a.md", breadcrumbs: "n > east" });
    expect(top.score).toBeCloseTo(1 / Math.sqrt(1.01), 5);
  });

  test("caps how many sections one note may contribute, filling the rest from other notes", () => {
    const store = new IndexStore("fp", 2);
    store.putNote("long.md", stat, [chunk("l1", [1, 0]), chunk("l2", [1, 0.01]), chunk("l3", [1, 0.02])]);
    store.putNote("other.md", stat, [chunk("o1", [1, 0.5])]);
    const query = Float32Array.from([1, 0]);
    expect(store.search(query, { limit: 3 }).map((h) => h.text)).toEqual(["l1", "l2", "l3"]);
    expect(store.search(query, { limit: 3, maxPerNote: 2 }).map((h) => h.text)).toEqual(["l1", "l2", "o1"]);
  });

  test("skips sections under excluded headings before capping sections per note", () => {
    const store = new IndexStore("fp", 2);
    const section = (breadcrumbs: string, vector: number[]): StoredChunk => ({
      breadcrumbs,
      text: breadcrumbs,
      textHash: breadcrumbs,
      vector: Float32Array.from(vector),
    });
    store.putNote("Notes/paper.md", stat, [
      section("paper > See also", [1, 0]),
      section("paper > See also > Older", [1, 0.01]),
      section("paper > Notes > Results", [1, 0.3]),
    ]);
    store.putNote("Notes/memo.md", stat, [section("memo > Topic", [1, 0.2])]);
    const query = Float32Array.from([1, 0]);
    // Without the filter, the list section is the note's one slot and its main section is lost.
    expect(store.search(query, { limit: 3, maxPerNote: 1 }).map((h) => h.breadcrumbs)).toEqual([
      "paper > See also",
      "memo > Topic",
    ]);
    expect(
      store.search(query, { limit: 3, maxPerNote: 1, excludeHeadings: ["see also"] }).map((h) => h.breadcrumbs),
    ).toEqual(["memo > Topic", "paper > Notes > Results"]);
  });

  test("takes its dimension from the first vector when it starts at 0, then rejects other sizes", () => {
    const store = new IndexStore("fp", 0);
    store.putNote("a.md", stat, [chunk("A", [1, 0, 0])]);
    expect(store.dimension).toBe(3);
    expect(() => store.putNote("b.md", stat, [chunk("B", [1, 0])])).toThrow("3");
    expect(() => store.search(Float32Array.from([1, 0]), { limit: 1 })).toThrow("3");
  });

  test("tracks which shards changed", () => {
    const store = new IndexStore("fp", 2);
    store.putNote("a.md", stat, [chunk("A", [1, 0])]);
    expect(store.dirtyShards()).toEqual([shardOf("a.md")]);
    store.markClean(shardOf("a.md"));
    store.touchNote("a.md", 2, 11);
    expect(store.get("a.md")).toMatchObject({ mtime: 2, size: 11 });
    expect(store.dirtyShards()).toEqual([shardOf("a.md")]);
    store.markClean(shardOf("a.md"));
    expect(store.removeNote("a.md")).toBe(true);
    expect(store.removeNote("a.md")).toBe(false);
    expect(store.paths()).toEqual([]);
    expect(store.dirtyShards()).toEqual([shardOf("a.md")]);
  });

  test("loadNote puts a record without marking the shard dirty", () => {
    const store = new IndexStore("fp", 2);
    store.loadNote("a.md", { ...stat, status: "ok", chunks: [chunk("A", [1, 0])] });
    expect(store.paths()).toEqual(["a.md"]);
    expect(store.dirtyShards()).toEqual([]);
  });
});

describe("headingExcluded", () => {
  const patterns = headingPatterns([" See also ", "", "references"]);

  test("normalizes patterns: trimmed, lowercased, blanks dropped", () => {
    expect(patterns).toEqual(["see also", "references"]);
    expect(headingPatterns(undefined)).toEqual([]);
  });

  test("matches the section's heading or a heading above it, by prefix and ignoring case", () => {
    expect(headingExcluded("a/paper.md", "paper > See also", patterns)).toBe(true);
    expect(headingExcluded("a/paper.md", "paper > See also elsewhere", patterns)).toBe(true);
    expect(headingExcluded("a/paper.md", "paper > See also > Older notes", patterns)).toBe(true);
    expect(headingExcluded("a/paper.md", "paper > Notes > References", patterns)).toBe(true);
    expect(headingExcluded("a/paper.md", "paper > Notes > Results", patterns)).toBe(false);
    // A prefix, not a substring.
    expect(headingExcluded("a/paper.md", "paper > Unrelated findings", headingPatterns(["related"]))).toBe(false);
  });

  test("never matches the note name or the text before the first heading", () => {
    expect(headingExcluded("See also.md", "See also", patterns)).toBe(false);
    expect(headingExcluded("See also.md", "See also > Summary", patterns)).toBe(false);
    expect(headingExcluded("a/paper.md", "paper > See also", [])).toBe(false);
  });

  test("ignores a section number in front of the heading", () => {
    const excluded = (heading: string, pattern = "see also") =>
      headingExcluded("a/paper.md", `paper > ${heading}`, headingPatterns([pattern]));
    for (const heading of ["9. See also", "10. See also", "9 See also", "9) See also", "9． See also", "1.2 See also > Older", "1.2. See also", "Notes > 3. See also"]) {
      expect([heading, excluded(heading)]).toEqual([heading, true]);
    }
    for (const heading of ["3D see also", "2024 see also", "9. Results", "9. Not see also"]) {
      expect([heading, excluded(heading)]).toEqual([heading, false]);
    }
    // A pattern written with its number still matches only that number.
    expect(excluded("5. References", "5. references")).toBe(true);
    expect(excluded("6. References", "5. references")).toBe(false);
    // The note name is not a heading, numbered or not.
    expect(headingExcluded("9. See also.md", "9. See also > Summary", headingPatterns(["see also"]))).toBe(false);
  });
});

describe("normalize", () => {
  test("leaves a zero vector as zeros", () => {
    expect(Array.from(normalize(Float32Array.from([0, 0])))).toEqual([0, 0]);
  });
});
