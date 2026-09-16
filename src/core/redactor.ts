import { SENSITIVE_HEADERS, SENSITIVE_BODY_FIELDS } from './types.js';

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const redacted: Record<string, string> = {};
  
  for (const [key, value] of Object.entries(headers)) {
    const lowerKey = key.toLowerCase();
    if (SENSITIVE_HEADERS.some(h => lowerKey.includes(h))) {
      redacted[key] = '[REDACTED]';
    } else {
      redacted[key] = value;
    }
  }
  
  return redacted;
}

export function redactBody(body: unknown): unknown {
  if (!body || typeof body !== 'object') {
    return body;
  }

  const redacted: any = Array.isArray(body) ? [...body] : { ...body };
  
  for (const [key, value] of Object.entries(redacted)) {
    const lowerKey = key.toLowerCase();
    
    if (SENSITIVE_BODY_FIELDS.some(f => lowerKey.includes(f))) {
      redacted[key] = '[REDACTED]';
    } else if (typeof value === 'object' && value !== null) {
      redacted[key] = redactBody(value);
    }
  }
  
  return redacted;
}