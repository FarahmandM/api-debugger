import { SavedRequest } from './types.js';
import { hasLiteralAuth } from './auth.js';
import { envNames, missingVariables } from './environment.js';
import { isSensitiveField, isSensitiveHeader, redactSecretsInText, redactUrl } from './redactor.js';

/** Every text of a request that placeholders are filled in. */
const templateOf = (request: SavedRequest) =>
  [request.url, ...Object.entries(request.headers).flat(), request.auth ?? '', request.body ?? '', ...(request.form ?? [])].join('\n');

/** Names of the `{{$env.NAME}}` placeholders in a request. */
export const envPlaceholders = (request: SavedRequest): string[] => envNames(templateOf(request));

/** Names of all placeholders in a request. */
export const placeholders = (request: SavedRequest): string[] => missingVariables(templateOf(request));

/**
 * An environment with only these variables. Requests are filled in with it,
 * so a variable that wasn't found by `envPlaceholders`, and therefore not
 * asked about, can't be sent.
 */
export const onlyEnv = (names: string[]): NodeJS.ProcessEnv =>
  Object.fromEntries(names.filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n]]));

/**
 * Where a request stores a secret as plain text instead of a placeholder:
 * sensitive headers, query parameters or JSON fields with a literal value,
 * and values that look like well-known secrets. Used to warn when saving.
 */
export function literalSecrets(request: SavedRequest): string[] {
  const found: string[] = [];
  const literal = (v: unknown) => !(typeof v === 'string' && /\{\{[^{}]+\}\}/.test(v)) && v !== '' && v !== undefined;
  for (const [name, value] of Object.entries(request.headers)) {
    if ((isSensitiveHeader(name) && literal(value)) || redactSecretsInText(value) !== value) found.push(name);
  }
  const strip = (t: string) => t.replace(/\{\{[^{}]+\}\}/g, '');
  if (redactUrl(strip(request.url)) !== strip(request.url)) {
    try {
      const params = new URL(request.url.replace(/^\{\{[^{}]+\}\}/, 'http://x')).searchParams;
      for (const [k, v] of params) if (isSensitiveField(k) && literal(v)) found.push(`?${k}`);
    } catch {
      /* not a URL yet */
    }
    if (!found.some((f) => f.startsWith('?')) && redactSecretsInText(strip(request.url)) !== strip(request.url)) found.push('URL');
  }
  if (request.body) {
    const walk = (v: unknown, depth: number) => {
      if (!v || typeof v !== 'object' || depth > 50) return;
      for (const [k, inner] of Object.entries(v)) {
        if (isSensitiveField(k) && literal(inner) && (typeof inner !== 'object' || inner === null)) found.push(k);
        else walk(inner, depth + 1);
      }
    };
    try {
      walk(JSON.parse(request.body), 0);
    } catch {
      /* not JSON */
    }
    if (redactSecretsInText(strip(request.body)) !== strip(request.body) && !found.includes('body')) found.push('body');
  }
  if (request.auth && hasLiteralAuth(request.auth)) found.push('Auth');
  for (const line of request.form ?? []) {
    const eq = line.indexOf('=');
    const name = line.slice(0, eq).trim();
    const value = line.slice(eq + 1);
    if ((isSensitiveField(name) && !value.startsWith('@') && literal(value)) || redactSecretsInText(value) !== value) found.push(name);
  }
  return [...new Set(found)];
}
