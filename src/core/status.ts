import { STATUS_CODES } from 'node:http';

/** Standard reason phrase for an HTTP status code. */
export function getStatusText(status: number): string {
  if (status === 0) return 'Network Error';
  return STATUS_CODES[status] ?? 'Unknown';
}
