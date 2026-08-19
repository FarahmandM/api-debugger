export interface DebugOptions {
  redact?: boolean;
  verbose?: boolean;
  exportJson?: string;
  logger?: (data: LogData) => void;
}

export interface LogData {
  request: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: unknown;
  };
  response: {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    body?: unknown;
  };
  duration: number;
  timestamp: Date;
}

export type FetchLike = typeof fetch;

export const SENSITIVE_HEADERS = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'api_key',
  'x-api-key',
  'access-token',
  'access_token',
  'refresh-token',
  'refresh_token',
  'x-auth-token',
  'x-auth-token',
  'x-csrf-token',
  'csrf-token',
  'csrf_token',
  'x-request-id',
] as const;

export const SENSITIVE_BODY_FIELDS = [
  'password',
  'password_confirmation',
  'confirm_password',
  'current_password',
  'new_password',
  'secret',
  'token',
  'api_key',
  'apiKey',
  'access_token',
  'accessToken',
  'refresh_token',
  'refreshToken',
  'auth',
  'authorization',
] as const;