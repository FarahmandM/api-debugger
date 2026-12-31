import path from 'node:path';
import { readDataFile } from './files.js';
import { parseJson } from './body.js';
import { Variables } from './environment.js';

const MAX_ROWS = 100_000;

/** The delimiter used most in the first line: spreadsheets write `;` in many countries. */
function delimiterOf(text: string): string {
  const end = text.search(/[\r\n]/);
  const header = (end === -1 ? text : text.slice(0, end)).replace(/"[^"]*"/g, '');
  const count = (d: string) => header.split(d).length;
  return [',', ';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best));
}

/** Splits CSV into records, each with the line it starts on. Quoted values can hold delimiters, line breaks and `""`. */
function parseCsv(text: string): { line: number; fields: string[] }[] {
  const delimiter = delimiterOf(text);
  const records: { line: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let line = 1;
  let start = 1;
  let i = 0;
  while (i < text.length) {
    let value = '';
    let quoted = false;
    if (text[i] === '"') {
      quoted = true;
      i++;
      for (;;) {
        const end = text.indexOf('"', i);
        if (end === -1) throw new Error(`line ${start}: a quote is never closed`);
        const part = text.slice(i, end);
        value += part;
        line += part.split('\n').length - 1;
        i = end + 1;
        if (text[i] !== '"') break;
        value += '"';
        i++;
      }
      if (i < text.length && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') throw new Error(`line ${line}: text after a closing quote`);
    } else {
      const from = i;
      while (i < text.length && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') i++;
      value = text.slice(from, i);
    }
    fields.push(value);
    if (text[i] === delimiter) {
      i++;
      if (i < text.length) continue;
      fields.push(''); // the file ends with an empty value
    }
    if (text[i] === '\r') i++;
    if (text[i] === '\n') i++;
    if (fields.length > 1 || fields[0] !== '' || quoted) records.push({ line: start, fields });
    fields = [];
    start = ++line;
  }
  return records;
}

/**
 * Reads rows of variables: CSV whose first line holds the names, or a JSON
 * array of objects.
 */
export function parseDataRows(content: string): Variables[] {
  const text = content.replace(/^\ufeff/, '');
  let rows: Variables[];
  if (/^\s*[[{]/.test(text)) {
    const parsed = parseJson(text);
    if (!Array.isArray(parsed)) throw new Error('expected a list of objects');
    rows = parsed.map((row: unknown, i) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`item ${i + 1} is not an object`);
      return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)]));
    });
  } else {
    const [header, ...records] = parseCsv(text);
    const names = header?.fields.map((name) => name.trim()) ?? [];
    if (names.some((name) => !name)) throw new Error('a column has no name in the first line');
    const twice = names.find((name, i) => names.indexOf(name) !== i);
    if (twice) throw new Error(`the column "${twice}" appears twice`);
    rows = records.map(({ line, fields }) => {
      if (fields.length !== names.length) throw new Error(`line ${line} has ${fields.length} value(s), but there are ${names.length} column(s)`);
      return Object.fromEntries(fields.map((value, i) => [names[i], value]));
    });
  }
  if (!rows.length) throw new Error('it has no rows');
  if (rows.length > MAX_ROWS) throw new Error(`it has more than ${MAX_ROWS} rows`);
  return rows;
}

/** Reads a CSV or JSON file with one set of variables per row. */
export async function loadDataRows(file: string): Promise<Variables[]> {
  try {
    return parseDataRows(await readDataFile(file));
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    throw new Error(`can't read ${path.basename(file)}: ${code === 'ENOENT' ? 'no such file' : message}`);
  }
}
