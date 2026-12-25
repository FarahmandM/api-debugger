import { createHash } from 'node:crypto';
import { executeRequest } from './fetcher.js';
import { redactValues } from './redactor.js';

/** What it takes to get a token with the OAuth 2 client credentials grant. */
export interface TokenRequest {
  url: string;
  clientId: string;
  clientSecret: string;
  /** Separated by spaces. */
  scope?: string;
  /** Asked for by some servers, e.g. Auth0. */
  audience?: string;
  resource?: string;
}

export interface TokenOptions {
  fetch?: typeof fetch;
  timeout?: number;
  signal?: AbortSignal;
}

/** Hosts that plain http may be used for: this machine and private networks. */
function isPrivateHost(host: string): boolean {
  return (
    (!host.includes('.') && !host.startsWith('[')) || host === '[::1]' || host.endsWith('.localhost') ||
    /^(?:127|10)\.\d+\.\d+\.\d+$|^192\.168\.\d+\.\d+$|^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)
  );
}

/** The secret as it is sent in a Basic header (RFC 6749, section 2.3.1). */
const basicCredentials = ({ clientId, clientSecret }: TokenRequest) => {
  const encode = (text: string) => new URLSearchParams([['', text]]).toString().slice(1);
  return Buffer.from(`${encode(clientId)}:${encode(clientSecret)}`).toString('base64');
};

/**
 * Gets tokens with the client credentials grant and keeps them, in memory
 * only, until shortly before they expire.
 */
export class TokenStore {
  private tokens = new Map<string, { token: string; expires: number }>();

  get size(): number {
    return this.tokens.size;
  }

  clear(): void {
    this.tokens.clear();
  }

  /** Forgets a token that the API refused, so the next request gets a new one. */
  forget(request: TokenRequest): void {
    this.tokens.delete(keyOf(request));
  }

  async get(request: TokenRequest, options: TokenOptions = {}): Promise<string> {
    const key = keyOf(request);
    const known = this.tokens.get(key);
    if (known && known.expires > Date.now()) return known.token;
    this.tokens.delete(key);
    const { token, lifetime } = await fetchToken(request, options);
    // Renewed a little early, so it doesn't expire on the way.
    this.tokens.set(key, { token, expires: Date.now() + (lifetime - Math.min(30, lifetime / 10)) * 1000 });
    return token;
  }
}

// A hash, so the secret isn't kept around in another form.
const keyOf = (r: TokenRequest) =>
  createHash('sha256').update(JSON.stringify([r.url, r.clientId, r.clientSecret, r.scope, r.audience, r.resource])).digest('hex');

async function fetchToken(request: TokenRequest, options: TokenOptions): Promise<{ token: string; lifetime: number }> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    throw new Error('the OAuth token URL is not a full URL, such as https://auth.example.com/token');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isPrivateHost(url.hostname))) {
    throw new Error(`the OAuth token URL must use https, because it gets the client secret: ${url.host}`);
  }

  const basic = basicCredentials(request);
  const hide = (text: string) => redactValues(text, [request.clientSecret, basic]);
  const send = async (inBody: boolean) => {
    const body = new URLSearchParams({ grant_type: 'client_credentials' });
    for (const name of ['scope', 'audience', 'resource'] as const) if (request[name]) body.set(name, request[name]);
    if (inBody) {
      body.set('client_id', request.clientId);
      body.set('client_secret', request.clientSecret);
    }
    const { data, error } = await executeRequest(url.href, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(inBody ? {} : { Authorization: `Basic ${basic}` }),
      },
      body: body.toString(),
      redirect: 'manual', // the secret goes to this address only
      timeout: options.timeout ?? 30_000,
      maxBodyBytes: 1_000_000,
      signal: options.signal,
      fetch: options.fetch,
    });
    if (error) throw new Error(hide(`no OAuth token from ${url.host}: ${error.message}`));
    return data.response;
  };

  // Servers must accept a Basic header, but some only read the body.
  let response = await send(false);
  if (response.status === 400 || response.status === 401) {
    const other = await send(true);
    if (other.status < 400 || errorOf(other.body) !== 'invalid_client') response = other;
  }

  const field = (name: string): unknown => {
    const { body } = response;
    return body !== null && typeof body === 'object' && Object.hasOwn(body, name) ? (body as Record<string, unknown>)[name] : undefined;
  };
  if (response.status < 200 || response.status >= 300) {
    const details = [field('error'), field('error_description')].filter((v): v is string => typeof v === 'string').join(': ').slice(0, 300);
    throw new Error(hide(`no OAuth token from ${url.host}: status ${response.status}${details ? `, ${details}` : ''}`));
  }
  const token = field('access_token');
  if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token)) throw new Error(`no OAuth token from ${url.host}: its response has no access_token`);
  const type = field('token_type');
  if (typeof type === 'string' && type.toLowerCase() !== 'bearer') throw new Error(`${url.host} returned a token of a type that isn't supported (only Bearer is)`);
  const seconds = Number(field('expires_in'));
  // Without a lifetime, it's asked for again after five minutes.
  return { token, lifetime: seconds > 0 ? Math.min(seconds, 86_400 * 365) : 300 };
}

const errorOf = (body: unknown) => (body !== null && typeof body === 'object' ? (body as { error?: unknown }).error : undefined);

/** All secret forms of a token request, to be masked wherever they show up. */
export const tokenSecrets = (request: TokenRequest): string[] => [request.clientSecret, basicCredentials(request)];
