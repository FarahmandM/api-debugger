/**
 * Turns any header container (Headers, Node's IncomingHttpHeaders, axios'
 * AxiosHeaders, arrays of tuples or plain objects) into a flat string map.
 * Multi-value headers are joined with `, `; undefined/null values are dropped.
 */
export function normalizeHeaders(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;

  if (typeof Headers !== 'undefined' && input instanceof Headers) {
    input.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }

  if (Array.isArray(input)) {
    for (const entry of input) {
      if (Array.isArray(entry) && entry.length >= 2) {
        out[String(entry[0])] = String(entry[1]);
      }
    }
    return out;
  }

  if (typeof input === 'object') {
    const source =
      typeof (input as { toJSON?: unknown }).toJSON === 'function'
        ? (input as { toJSON: () => unknown }).toJSON()
        : input;
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        out[key] = value.map(String).join(', ');
      } else if (typeof value === 'object') {
        continue; // nested config objects (e.g. axios' `common`) are not headers
      } else {
        out[key] = String(value);
      }
    }
  }
  return out;
}

/**
 * Parses `Name: value` strings (as given to `-H` or typed into the TUI editor).
 * Blank lines are ignored; a line without a colon throws.
 */
export function parseHeaderLines(lines: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) {
      throw new Error(`Invalid header "${line}". Expected "Name: value".`);
    }
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

/** Inverse of parseHeaderLines. */
export function formatHeaderLines(headers: Record<string, string>): string[] {
  return Object.entries(headers).map(([k, v]) => `${k}: ${v}`);
}
