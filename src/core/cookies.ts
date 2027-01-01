import { isIP } from 'node:net';
import { isSensitiveField } from './redactor.js';

interface Cookie {
  name: string;
  value: string;
  domain: string;
  /** Without a Domain attribute, a cookie goes to exactly the host that set it. */
  hostOnly: boolean;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  /** Milliseconds since 1970; undefined lasts as long as the jar. */
  expires?: number;
  /** Environment variables behind the request that got it (see `CookieJar.watch`). */
  from?: string[];
}

const MAX_COOKIES = 1000;
const MAX_SIZE = 4096;

const isLocal = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';

const domainMatches = (host: string, domain: string) => host === domain || (host.endsWith(`.${domain}`) && !isIP(host));

const SECOND_LEVEL = new Set(['ac', 'co', 'com', 'edu', 'go', 'gob', 'gov', 'gv', 'ltd', 'me', 'mil', 'ne', 'net', 'nhs', 'nom', 'or', 'org', 'plc', 'sch']);

/** Hosting services where each subdomain belongs to someone else. */
const SHARED = new Set([
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'herokuapp.com', 'web.app', 'firebaseapp.com', 'appspot.com',
  'onrender.com', 'fly.dev', 'railway.app', 'azurewebsites.net', 'cloudfront.net', 'ngrok.io', 'ngrok.app', 'ngrok-free.app', 'trycloudflare.com', 'surge.sh', 'glitch.me', 'deno.dev',
]);

/** The same, but with regions or services in between, like `s3.amazonaws.com`. */
const SHARED_BELOW = /(?:^|\.)(?:amazonaws\.com|run\.app)$/;

/** `com`, or something like `co.uk`: a cookie for it would go to unrelated sites. */
function isPublicSuffix(domain: string): boolean {
  const labels = domain.split('.');
  return labels.length < 2 || SHARED.has(domain) || SHARED_BELOW.test(domain) || (labels.length === 2 && labels[1].length === 2 && SECOND_LEVEL.has(labels[0]));
}

const pathMatches = (path: string, cookiePath: string) =>
  path === cookiePath || (path.startsWith(cookiePath) && (cookiePath.endsWith('/') || path[cookiePath.length] === '/'));

/**
 * Keeps cookies in memory and sends them back like a browser: only to the
 * host (or domain) that set them, by path, and `Secure` ones only over https
 * (or to localhost). Nothing is written to disk.
 */
export class CookieJar {
  private cookies = new Map<string, Cookie>();
  /**
   * Used by `runRequests`. A session cookie that a server returned for a
   * secret is worth as much as the secret, so cookies remember which
   * environment variables were behind them. `names` holds those of the
   * request being sent, and gets the ones of each cookie that goes with it.
   * `check` throws when a cookie may not go to a URL.
   * @internal
   */
  watch?: { names: Set<string>; check: (names: readonly string[], url: string) => void };

  get size(): number {
    return this.cookies.size;
  }

  clear(): void {
    this.cookies.clear();
  }

  /** Takes over a response's `Set-Cookie` headers. */
  store(url: string, setCookies: string[]): void {
    const { hostname, pathname, protocol } = new URL(url);
    for (const line of setCookies) {
      if (line.length > MAX_SIZE) continue;
      const [pair, ...attributes] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, Math.max(0, eq)).trim();
      if (!name) continue;
      const cookie: Cookie = {
        name,
        value: pair.slice(eq + 1).trim(),
        domain: hostname,
        hostOnly: true,
        path: pathname.lastIndexOf('/') > 0 ? pathname.slice(0, pathname.lastIndexOf('/')) : '/',
        secure: false,
        httpOnly: false,
        ...(this.watch?.names.size ? { from: [...this.watch.names] } : {}),
      };
      let valid = true;
      let maxAge = false;
      for (const attribute of attributes) {
        const at = attribute.indexOf('=');
        const key = (at === -1 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
        const value = at === -1 ? '' : attribute.slice(at + 1).trim();
        if (key === 'secure') cookie.secure = true;
        else if (key === 'httponly') cookie.httpOnly = true;
        else if (key === 'path' && value.startsWith('/')) cookie.path = value;
        else if (key === 'domain' && value) {
          const domain = value.replace(/^\./, '').toLowerCase();
          if (domain === hostname) cookie.hostOnly = isIP(hostname) !== 0;
          else if (!domainMatches(hostname, domain) || isPublicSuffix(domain)) valid = false;
          else Object.assign(cookie, { domain, hostOnly: false });
        } else if (key === 'max-age' && /^-?\d+$/.test(value)) {
          maxAge = true; // wins over Expires
          cookie.expires = Date.now() + Number(value) * 1000;
        } else if (key === 'expires' && !maxAge) {
          const time = Date.parse(value);
          if (!Number.isNaN(time)) cookie.expires = time;
        }
      }
      if (!valid || (cookie.secure && protocol !== 'https:' && !isLocal(hostname))) continue;
      if (/^__Host-/i.test(name) && !(cookie.secure && cookie.hostOnly && cookie.path === '/')) continue;
      if (/^__Secure-/i.test(name) && !cookie.secure) continue;

      // A plain http page can't replace a cookie that was set over https.
      if (protocol !== 'https:' && [...this.cookies.values()].some((c) =>
        c.secure && c.name === name && (domainMatches(c.domain, cookie.domain) || domainMatches(cookie.domain, c.domain)) && pathMatches(cookie.path, c.path) && !isLocal(hostname)
      )) continue;

      const id = `${cookie.domain}\n${cookie.path}\n${name}`;
      this.cookies.delete(id); // so the newest is last
      if (cookie.expires !== undefined && cookie.expires <= Date.now()) continue;
      this.cookies.set(id, cookie);
      if (this.cookies.size > MAX_COOKIES) this.cookies.delete(this.cookies.keys().next().value!);
    }
  }

  /** The cookies to send to a URL, the most specific path first. */
  for(url: string): { name: string; value: string }[] {
    const { hostname, pathname, protocol } = new URL(url);
    const now = Date.now();
    const found = [...this.cookies.values()]
      .filter(
        (c) =>
          (c.hostOnly ? hostname === c.domain : domainMatches(hostname, c.domain)) &&
          pathMatches(pathname, c.path) &&
          (!c.secure || protocol === 'https:' || isLocal(hostname)) &&
          (c.expires === undefined || c.expires > now)
      )
      .sort((a, b) => b.path.length - a.path.length);
    if (this.watch) {
      for (const { from = [] } of found) {
        this.watch.check(from, url);
        for (const name of from) this.watch.names.add(name);
      }
    }
    return found.map(({ name, value }) => ({ name, value }));
  }

  /**
   * Values that are secret: pages can't read `HttpOnly` cookies, so they
   * shouldn't be shown either. Long values are most likely sessions.
   */
  secrets(): string[] {
    return [...this.cookies.values()].filter((c) => c.httpOnly || c.value.length >= 16 || isSensitiveField(c.name)).map((c) => c.value);
  }
}

/** Adds the jar's cookies to a `Cookie` header. Cookies written in the request win. Returns the names added. */
export function addCookies(headers: Headers, jar: CookieJar, url: string): string[] {
  const own = headers.get('cookie');
  const names = new Set((own ?? '').split(';').map((c) => c.split('=')[0].trim()));
  const added = jar.for(url).filter((c) => !names.has(c.name));
  if (added.length) headers.set('cookie', [own, ...added.map((c) => `${c.name}=${c.value}`)].filter(Boolean).join('; '));
  return added.map((c) => c.name);
}
