/** Bump when the chunking rules change. It is part of the index fingerprint, so the index is rebuilt. */
export const CHUNKER_VERSION = 2;

/** Sections longer than this are split at their top-level list items. */
export const LIST_SPLIT_CHARS = 800;
/**
 * List items are joined until a part has this many characters. Kept below the default
 * length of a result's text (300), so the start of every item in a part is visible.
 */
export const LIST_PART_MIN_CHARS = 200;

export interface HeadingInfo {
  heading: string;
  /** 1-6 */
  level: number;
  /** 0-based line where the heading starts. */
  line: number;
  /** 0-based last line of the heading; differs from `line` only for setext headings. */
  endLine: number;
}

export interface ChunkInput {
  path: string;
  content: string;
  /**
   * Headings as parsed by Obsidian's metadata cache. Lines that only look like
   * headings (inside code blocks, for example) are not in this list and stay body text.
   */
  headings: HeadingInfo[];
  /** 0-based line of the closing `---` of the frontmatter, or null when there is none. */
  frontmatterEndLine: number | null;
  maxChunkChars: number;
}

export interface Chunk {
  /** "note > H1 > H2" */
  breadcrumbs: string;
  /** The section as written; the first part of a section starts with its heading line. */
  text: string;
  /** What is sent to the embedding API: the breadcrumbs, a blank line, then the text. */
  embedText: string;
}

export function noteName(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.md$/i, "");
}

/**
 * Splits a note into one chunk per heading section (any depth), plus one for
 * the text before the first heading. Sections whose body is empty are skipped.
 * Long lists are split at their top-level items, and whatever is still over
 * `maxChunkChars` is split at paragraph boundaries.
 */
export function chunkNote(input: ChunkInput): Chunk[] {
  const lines = input.content.split(/\r?\n/);
  const bodyStart = input.frontmatterEndLine === null ? 0 : input.frontmatterEndLine + 1;
  const headings = input.headings
    .filter((h) => h.line >= bodyStart && h.line < lines.length)
    .sort((a, b) => a.line - b.line);
  const sections: { trail: string[]; text: string }[] = [];

  const preambleEnd = headings.length > 0 ? headings[0].line : lines.length;
  const preamble = lines.slice(bodyStart, preambleEnd).join("\n").trim();
  if (preamble) sections.push({ trail: [], text: preamble });

  const stack: HeadingInfo[] = [];
  headings.forEach((heading, i) => {
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) stack.pop();
    stack.push(heading);
    const end = i + 1 < headings.length ? headings[i + 1].line : lines.length;
    const body = lines.slice(heading.endLine + 1, end).join("\n").trim();
    if (!body) return;
    sections.push({
      trail: stack.map((h) => h.heading),
      text: lines.slice(heading.line, end).join("\n").trim(),
    });
  });

  const name = noteName(input.path);
  const chunks: Chunk[] = [];
  for (const section of sections) {
    const breadcrumbs = [name, ...section.trail].join(" > ");
    const parts = splitListItems(section.text).flatMap((part) => splitText(part, input.maxChunkChars));
    for (const part of parts) {
      chunks.push({ breadcrumbs, text: part, embedText: `${breadcrumbs}\n\n${part}` });
    }
  }
  return chunks;
}

const LIST_ITEM = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]/;
const FENCE_OPEN = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

/** Line numbers of the least indented list items, ignoring lines inside code blocks. */
function topLevelItemLines(lines: string[]): number[] {
  const items: { line: number; indent: number }[] = [];
  let fence: string | null = null;
  lines.forEach((text, line) => {
    if (fence !== null) {
      // A block is closed only by the same character, at least as many times.
      if (FENCE_CLOSE.exec(text)?.[1].startsWith(fence)) fence = null;
      return;
    }
    const item = LIST_ITEM.exec(text);
    if (item) items.push({ line, indent: item[1].replace(/\t/g, "    ").length });
    fence = FENCE_OPEN.exec(text)?.[1] ?? null;
  });
  const top = items.reduce((min, item) => Math.min(min, item.indent), Infinity);
  return items.filter((item) => item.indent === top).map((item) => item.line);
}

/**
 * Splits a section over LIST_SPLIT_CHARS at its top-level list items, so an item about one
 * topic is not diluted by the others. Nested items and following text stay with their item,
 * text before the list goes with the first one, and short items are joined
 * (see LIST_PART_MIN_CHARS).
 */
export function splitListItems(text: string): string[] {
  if (text.length <= LIST_SPLIT_CHARS) return [text];
  const lines = text.split("\n");
  const starts = topLevelItemLines(lines);
  if (starts.length < 2) return [text];
  const parts: string[] = [];
  let current = lines.slice(0, starts[0]).join("\n");
  starts.forEach((start, i) => {
    if (current.trim().length >= LIST_PART_MIN_CHARS) {
      parts.push(current);
      current = "";
    }
    const item = lines.slice(start, starts[i + 1] ?? lines.length).join("\n");
    current = current ? `${current}\n${item}` : item;
  });
  parts.push(current);
  // Only blank lines are dropped at the start: the indent of the first item is kept.
  return parts.map((part) => part.replace(/^(?:[ \t]*\n)+/, "").trimEnd());
}

/** Splits text into parts of at most `max` characters, preferring blank-line paragraph boundaries. */
export function splitText(text: string, max: number): string[] {
  if (text.length <= max || !(max >= 1)) return [text];
  const parts: string[] = [];
  let current = "";
  const flush = () => {
    if (current.trim()) parts.push(current.trim());
    current = "";
  };
  for (const paragraph of text.split(/\n[ \t]*\n/)) {
    if (paragraph.length > max) {
      flush();
      for (let i = 0; i < paragraph.length; i += max) {
        const piece = paragraph.slice(i, i + max);
        if (piece.trim()) parts.push(piece);
      }
      continue;
    }
    const candidate = current ? `${current}\n\n${paragraph}` : paragraph;
    if (candidate.length > max) {
      flush();
      current = paragraph;
    } else {
      current = candidate;
    }
  }
  flush();
  return parts;
}
