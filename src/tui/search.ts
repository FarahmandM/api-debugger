/** Where a search text was found: line number, start column and length. */
export interface Match {
  line: number;
  start: number;
  length: number;
}

/** Enough to jump through; more would only cost memory on huge bodies. */
export const MAX_MATCHES = 10_000;

/** True when the text contains every word of the query, in any order and case. */
export function matchesWords(text: string, query: string): boolean {
  const lower = text.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((word) => lower.includes(word));
}

/** Finds a text (not a pattern) in lines, ignoring case. */
export function findInLines(lines: { text: string }[], query: string): Match[] {
  const matches: Match[] = [];
  if (!query) return matches;
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  for (let line = 0; line < lines.length; line++) {
    for (const m of lines[line].text.matchAll(pattern)) {
      matches.push({ line, start: m.index, length: m[0].length });
      if (matches.length >= MAX_MATCHES) return matches;
    }
  }
  return matches;
}

/** Brings any step count (also negative) into 0..length-1, so searching wraps around. */
export const wrapIndex = (index: number, length: number) => (length ? ((index % length) + length) % length : 0);
