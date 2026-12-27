/** Station text matching shared by Find gauge and its server route. It follows RDP's search rules (INVENTORY.md). */

export const SEARCH_MIN_LETTERS = 3;
export const SEARCH_MAX_LENGTH = 100;
export const SEARCH_MAX_WORDS = 8;
/** RDP's maximum. A fuller answer means more later typing can be answered without another request. */
export const SEARCH_RESULTS = 50;

const OPTIONAL_WORDS = new Set(["at", "near", "the", "and", "river", "afon"]);

/** Lower case without accents or apostrophes; other punctuation separates words. */
export function searchText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\p{M}'‘’ʼ`´]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The words that must match. Words such as "river" count only when there is nothing else. */
export function searchWords(text: string): string[] {
  const words = searchText(text).split(" ").filter(Boolean);
  const kept = words.filter((word) => !OPTIONAL_WORDS.has(word));
  return [...new Set(kept.length ? kept : words)];
}

/** The one form of a query sent to the server, so equivalent queries share a cached answer. */
export function nationalQuery(text: string): string | undefined {
  const words = searchWords(text);
  const query = words.join(" ");
  if (
    query.replaceAll(" ", "").length < SEARCH_MIN_LETTERS ||
    query.length > SEARCH_MAX_LENGTH ||
    words.length > SEARCH_MAX_WORDS
  )
    return;
  return query;
}

/** Whether every station matching `query` also matches `earlier`, so a complete earlier answer already holds them. */
export function narrows(query: string, earlier: string): boolean {
  const words = query.split(" ");
  return earlier.split(" ").every((part) => words.some((word) => word.startsWith(part)));
}

/** Whether a word runs on from the start of a field's word across its spaces: "kingsmill" in "kings mill". */
function joined(field: string, word: string) {
  const parts = field.split(" ");
  return parts.some((_, start) => parts.slice(start).join("").startsWith(word));
}

/** Lower is better: exact, start of a field, start of words, part of words. Undefined does not match. */
export function searchRank(words: readonly string[], fields: readonly string[]) {
  const texts = fields.map(searchText).filter(Boolean);
  const text = ` ${texts.join(" ")}`;
  const run = (word: string) => texts.some((field) => joined(field, word));
  if (!words.length || !words.every((word) => text.includes(word) || run(word))) return undefined;
  const phrase = words.join(" ");
  const names = [...texts, ...texts.map((field) => searchWords(field).join(" "))];
  if (names.includes(phrase)) return 0;
  if (names.some((name) => name.startsWith(phrase))) return 1;
  return words.every((word) => text.includes(` ${word}`) || run(word)) ? 2 : 3;
}
