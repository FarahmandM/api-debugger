import { SavedRequest, Collection, REDACTED } from './types.js';

/** A request's `auth`, taken apart. Its parts can hold placeholders. */
export type Auth =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | { type: 'basic'; user: string; password: string }
  | { type: 'apikey'; in: 'header' | 'query'; name: string; value: string };

/**
 * Parses `bearer <token>`, `basic <user>:<password>`, `apikey <Header>: <value>`,
 * `apikey ?<parameter>=<value>` or `none`.
 */
export function parseAuth(text: string): Auth {
  const line = text.trim();
  const [, type, rest] = /^(\S*)\s*([\s\S]*)$/.exec(line)!;
  const kind = type.toLowerCase();
  if (kind === 'none' && !rest) return { type: 'none' };
  if (kind === 'bearer' && rest) return { type: 'bearer', token: rest };
  if (kind === 'basic' && rest) {
    const at = rest.indexOf(':');
    return { type: 'basic', user: at === -1 ? rest : rest.slice(0, at), password: at === -1 ? '' : rest.slice(at + 1) };
  }
  if (kind === 'apikey') {
    const query = /^\?([^=\s]+)=([\s\S]+)$/.exec(rest);
    if (query) return { type: 'apikey', in: 'query', name: query[1], value: query[2] };
    const header = /^([^:\s]+):\s*(\S[\s\S]*)$/.exec(rest);
    if (header) return { type: 'apikey', in: 'header', name: header[1], value: header[2] };
  }
  throw new Error('Invalid auth. Use "bearer <token>", "basic <user>:<password>", "apikey <Header>: <value>", "apikey ?<parameter>=<value>" or "none"');
}

/** What an `auth` adds to a request once its placeholders are filled in. */
export interface AppliedAuth {
  header?: [name: string, value: string];
  query?: [name: string, value: string];
  /** Its secret parts, to be masked wherever they show up. */
  secrets: string[];
}

export function applyAuth(text: string, fill: (text: string) => string): AppliedAuth {
  const auth = parseAuth(text);
  switch (auth.type) {
    case 'none':
      return { secrets: [] };
    case 'bearer': {
      const token = fill(auth.token);
      return { header: ['Authorization', `Bearer ${token}`], secrets: [token] };
    }
    case 'basic': {
      const password = fill(auth.password);
      const encoded = Buffer.from(`${fill(auth.user)}:${password}`).toString('base64');
      return { header: ['Authorization', `Basic ${encoded}`], secrets: [password, encoded] };
    }
    case 'apikey': {
      const value = fill(auth.value);
      return { [auth.in]: [auth.name, value], secrets: [value] };
    }
  }
}

/** Adds a query parameter in front of the fragment. `value` must be encoded already. */
export function addQuery(url: string, name: string, value: string): string {
  const at = url.indexOf('#');
  const main = at === -1 ? url : url.slice(0, at);
  return `${main}${main.includes('?') ? '&' : '?'}${name}=${value}${at === -1 ? '' : url.slice(at)}`;
}

/** The request with the collection's `auth`, unless it has its own. */
export function withCollectionAuth(collection: Collection, request: SavedRequest): SavedRequest {
  return request.auth || !collection.auth ? request : { ...request, auth: collection.auth };
}

/** Only `{{variables}}`: nothing secret in the text itself. */
export const isPlaceholder = (text: string) => /^(?:\{\{[^{}]+\}\})+$/.test(text);

/** An `auth` as it can be shown: `basic ada:[REDACTED]`. Placeholders stay visible. */
export function describeAuth(text: string): string {
  const mask = (value: string) => (!value || isPlaceholder(value) ? value : REDACTED);
  try {
    const auth = parseAuth(text);
    switch (auth.type) {
      case 'none':
        return 'none';
      case 'bearer':
        return `bearer ${mask(auth.token)}`;
      case 'basic':
        return `basic ${auth.user}:${mask(auth.password)}`;
      case 'apikey':
        return auth.in === 'query' ? `apikey ?${auth.name}=${mask(auth.value)}` : `apikey ${auth.name}: ${mask(auth.value)}`;
    }
  } catch {
    return REDACTED;
  }
}

/** True when an `auth` holds a secret as plain text instead of a placeholder. */
export function hasLiteralAuth(text: string): boolean {
  return describeAuth(text).includes(REDACTED);
}
