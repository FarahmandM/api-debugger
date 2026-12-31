import { isUtf8 } from 'node:buffer';

// Node 22 has these; TypeScript's lib may not.
const rawJson = JSON as unknown as {
  rawJSON?: (text: string) => object;
  isRawJSON?: (value: unknown) => boolean;
};

/** True for a number kept as its exact JSON text (see parseJson). */
export const isRawJson = (value: unknown): boolean => rawJson.isRawJSON?.(value) ?? false;

/**
 * JSON.parse that doesn't change large integers: 9007199254740993 would
 * become ...992 as a JavaScript number, so integers beyond the safe range are
 * kept as `JSON.rawJSON` values, which JSON.stringify prints exactly.
 */
export function parseJson(text: string): unknown {
  if (rawJson.rawJSON && /\d{16}/.test(text)) {
    try {
      const reviver = (_key: string, value: unknown, context?: { source?: string }) =>
        typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source)
          ? rawJson.rawJSON!(context.source)
          : value;
      return JSON.parse(text, reviver as (key: string, value: unknown) => unknown);
    } catch {
      /* invalid, or nested too deeply for a reviver: let plain JSON.parse decide */
    }
  }
  return JSON.parse(text);
}

/** Parses text as JSON when possible, otherwise returns it unchanged. Empty → undefined. */
export function parseMaybeJson(text: string | undefined | null): unknown {
  if (text === undefined || text === null || text === '') return undefined;
  try {
    return parseJson(text);
  } catch {
    return text;
  }
}

/** Decodes bytes as UTF-8 text (JSON when possible); binary data becomes a placeholder. */
export function decodeBytes(bytes: Uint8Array): unknown {
  if (bytes.includes(0) || !isUtf8(bytes)) return `[BINARY - ${bytes.byteLength} bytes]`;
  return parseMaybeJson(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8'));
}

/** Converts a captured body (Buffer, Uint8Array, string, object) to something loggable. */
export function toLoggableBody(body: unknown): unknown {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return parseMaybeJson(body);
  if (body instanceof Uint8Array) return decodeBytes(body);
  if (body instanceof ArrayBuffer) return decodeBytes(new Uint8Array(body));
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return Object.fromEntries(body.entries());
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const fields = new Map<string, unknown>();
    body.forEach((value, key) => {
      const shown = typeof value === 'string' ? value : `[file ${(value as File).name ?? ''}]`;
      // A repeated name (e.g. several files) becomes a list.
      const before = fields.get(key);
      fields.set(key, before === undefined ? shown : Array.isArray(before) ? [...before, shown] : [before, shown]);
    });
    return Object.fromEntries(fields);
  }
  if (typeof (body as { pipe?: unknown }).pipe === 'function') return '[stream]';
  return body;
}

/** Replaces a body with a placeholder when its serialized size exceeds `maxBytes`. */
export function limitBody(body: unknown, maxBytes: number): unknown {
  if (body === undefined) return undefined;
  let size: number;
  try {
    const str = typeof body === 'string' ? body : JSON.stringify(body);
    size = Buffer.byteLength(str ?? '', 'utf8');
  } catch {
    return '[UNSERIALIZABLE BODY]';
  }
  return size > maxBytes ? `[BODY TOO LARGE - ${size} bytes]` : body;
}

/** Pretty-prints a body for display. */
export function formatBody(body: unknown): string {
  if (body === undefined) return '';
  if (typeof body === 'string') return body;
  try {
    return JSON.stringify(body, null, 2);
  } catch {
    // Nested too deeply, where String() fails too, or circular.
    return '[UNSERIALIZABLE BODY]';
  }
}
