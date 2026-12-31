export interface DebugOptions {
  /** Mask secrets in headers, bodies and URLs (default: true). */
  redact?: boolean;
  /**
   * More header, body field and query parameter names to mask, on top of the
   * built-in rules, e.g. `['customerRef', 'X-Internal-Id']`. Matched like the
   * built-in names: case-insensitive, ignoring `-`, `_` and spaces.
   */
  redactFields?: string[];
  /** Print headers and bodies, not only the status line (default: false). */
  verbose?: boolean;
  /** Append every captured exchange to this JSON file (created readable by its owner only). */
  exportJson?: string;
  /** Only the newest entries are kept in the `exportJson` file (default: 1000). */
  exportMaxEntries?: number;
  /**
   * Custom sink. Receives the log already redacted (unless `redact: false`).
   * It is your code: whatever it does with the data (print it, send it to a
   * logging service) is up to you.
   */
  logger?: (data: LogData) => void | Promise<void>;
}

export interface LogRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  /** Set when the body was a multipart form: `body` then holds its fields, with files as `[file name]`. */
  form?: true;
  /** Names of the cookies added from a cookie jar. Their values aren't logged. */
  jarCookies?: string[];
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
  /** Set when the request failed, or its response was cut off. */
  error?: string;
}

/** A request saved in a collection on disk. */
export interface SavedRequest {
  id: string;
  name: string;
  /** Where it is shown in the collection, e.g. `Users/Admin`. */
  folder?: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  /**
   * `bearer <token>`, `basic <user>:<password>`, `apikey <Header>: <value>`,
   * `apikey ?<parameter>=<value>`,
   * `oauth2 <token URL> <client id>:<client secret> [scope…] [audience=…]`
   * (client credentials), or `none` to not use the collection's.
   */
  auth?: string;
  body?: string;
  /** Multipart form fields as in curl's `-F`: `name=value` or `name=@path/to/file`. Sent instead of `body`. */
  form?: string[];
  /** What the response must be like, e.g. `status == 200` or `json.id exists`. */
  checks?: string[];
  /** Response values to keep as variables for later requests, e.g. `{ "token": "json.access_token" }`. */
  save?: Record<string, string>;
  /** Send it again until it passes, e.g. `10 every 2s`: at most 10 times, 2 seconds apart. */
  retry?: string;
}

export interface Collection {
  /** File-safe identifier, also the file name (without `.json`). */
  id: string;
  name: string;
  /** Used by every request that has no `auth` itself. */
  auth?: string;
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
  'x-functions-key',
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
  'credentials',
  'jwt',
  'cvc',
  'otp',
  'sig',
] as const;

/**
 * Names that contain one of these anywhere are masked: `secretCredential`,
 * `x_secret_ref`, `passwordHint`, `stripeApiKeyLive`. (`token` is matched as
 * a suffix only, so `max_tokens` and `token_type` stay visible.)
 */
export const SENSITIVE_PARTS = ['password', 'passwd', 'secret', 'apikey', 'privatekey', 'credential'] as const;

export const SENSITIVE_SUFFIXES = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'privatekey',
  'creditcard',
  'cardnumber',
  'accesskey',
  'secretkey',
  'subscriptionkey',
  'signature',
] as const;
