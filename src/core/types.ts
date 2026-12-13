export interface DebugOptions {
  /** Mask secrets in headers, bodies and URLs (default: true). */
  redact?: boolean;
  /** Print headers and bodies, not only the status line (default: false). */
  verbose?: boolean;
  /** Append every captured exchange to this JSON file. */
  exportJson?: string;
  /** Custom sink. Receives the (already redacted, unless `redact: false`) log. */
  logger?: (data: LogData) => void;
}

export interface LogRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

export interface LogResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body?: unknown;
}

export interface LogData {
  request: LogRequest;
  response: LogResponse;
  /** Round-trip time in milliseconds. */
  duration: number;
  /** ISO-8601 timestamp of when the exchange finished. */
  timestamp: string;
  /** Set when the request failed before a response arrived. */
  error?: string;
}

/** A request saved in a collection on disk. */
export interface SavedRequest {
  id: string;
  name: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface Collection {
  /** File-safe identifier, also the file name (without `.json`). */
  id: string;
  name: string;
  requests: SavedRequest[];
}

export type FetchLike = typeof fetch;

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export const REDACTED = '[REDACTED]';

/**
 * Header names that are always masked. Compared case-insensitively after
 * stripping `-` and `_`, so `X-Api-Key`, `x_api_key` and `xapikey` all match.
 */
export const SENSITIVE_HEADERS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'auth-token',
  'access-token',
  'refresh-token',
  'id-token',
  'x-csrf-token',
  'csrf-token',
  'x-xsrf-token',
  'xsrf-token',
  'x-amz-security-token',
  'x-session-token',
  'session-token',
] as const;

/**
 * Body fields and query parameters that are masked. Compared the same way as
 * headers. Entries are matched exactly; names that end with one of
 * SENSITIVE_SUFFIXES (e.g. `db_password`, `clientSecret`, `csrfToken`) or
 * start with `password` are masked too. Suffix matching keeps harmless names
 * such as `max_tokens` or `token_type` visible.
 */
export const SENSITIVE_BODY_FIELDS = [
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'api_key',
  'apikey',
  'access_token',
  'refresh_token',
  'id_token',
  'auth',
  'authorization',
  'cookie',
  'credit_card',
  'card_number',
  'cvv',
  'ssn',
  'private_key',
  'client_secret',
  'sessionid',
] as const;

export const SENSITIVE_SUFFIXES = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'privatekey',
  'creditcard',
  'cardnumber',
] as const;
