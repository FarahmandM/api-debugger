/** Parses text as JSON when possible, otherwise returns it unchanged. Empty → undefined. */
export function parseMaybeJson(text: string | undefined | null): unknown {
  if (text === undefined || text === null || text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Converts a captured body (Buffer, Uint8Array, string, object) to something loggable. */
export function toLoggableBody(body: unknown): unknown {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return parseMaybeJson(body);
  if (body instanceof Uint8Array) return parseMaybeJson(Buffer.from(body).toString('utf8'));
  if (body instanceof ArrayBuffer) return parseMaybeJson(Buffer.from(body).toString('utf8'));
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return Object.fromEntries(body.entries());
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const out: Record<string, string> = {};
    body.forEach((value, key) => {
      out[key] = typeof value === 'string' ? value : `[file ${(value as File).name ?? ''}]`;
    });
    return out;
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
    return String(body);
  }
}
