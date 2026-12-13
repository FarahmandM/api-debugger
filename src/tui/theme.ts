export const METHOD_COLORS: Record<string, string> = {
  GET: 'green',
  POST: 'yellow',
  PUT: 'blue',
  PATCH: 'magenta',
  DELETE: 'red',
  HEAD: 'cyan',
  OPTIONS: 'cyan',
};

export const methodColor = (method: string) => METHOD_COLORS[method.toUpperCase()] ?? 'white';

export function statusColor(status: number): string {
  if (status === 0 || status >= 500) return 'red';
  if (status >= 400) return 'yellow';
  if (status >= 300) return 'blue';
  return 'green';
}

/** Cuts text to `width` columns, adding an ellipsis when shortened. */
export function truncate(text: string, width: number): string {
  if (width <= 0) return '';
  if (text.length <= width) return text;
  return width === 1 ? '…' : text.slice(0, width - 1) + '…';
}
