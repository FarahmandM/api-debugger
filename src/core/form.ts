import { openAsBlob } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { REDACTED } from './types.js';
import { interpolate, Variables } from './environment.js';
import { isSensitiveField, redactSecretsInText } from './redactor.js';

/** One field of a multipart form: a text, or a file to upload. */
export interface FormPart {
  name: string;
  value?: string;
  file?: string;
  type?: string;
  filename?: string;
}

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  pdf: 'application/pdf', json: 'application/json', xml: 'application/xml', zip: 'application/zip', csv: 'text/csv',
  txt: 'text/plain', md: 'text/markdown', html: 'text/html', mp3: 'audio/mpeg', mp4: 'video/mp4',
};

const typeOf = (file: string): string => {
  const extension = path.extname(file).slice(1).toLowerCase();
  return Object.hasOwn(TYPES, extension) ? TYPES[extension] : 'application/octet-stream';
};

/**
 * Parses a form field written as in curl's `-F`: `name=value`,
 * `name=@path/to/file` or `name=@file;type=image/png;filename=other.png`.
 */
export function parseFormLine(line: string): FormPart {
  const eq = line.indexOf('=');
  const name = line.slice(0, Math.max(0, eq)).trim();
  if (!name) throw new Error(`Invalid form field "${line.trim()}". Expected "name=value" or "name=@file".`);
  const value = line.slice(eq + 1);
  if (!value.startsWith('@')) return { name, value };

  const quoted = /^@"([^"]*)"/.exec(value);
  const file = quoted ? quoted[1] : value.slice(1).split(/;(?:type|filename)=/)[0].trim();
  if (!file) throw new Error(`Form field "${name}" has no file after @.`);
  const part: FormPart = { name, file };
  const rest = quoted ? value.slice(quoted[0].length) : value.slice(1);
  for (const m of rest.matchAll(/;(type|filename)=(?:"([^"]*)"|([^;]*))/g)) {
    part[m[1] as 'type' | 'filename'] = (m[2] ?? m[3]).trim();
  }
  return part;
}

/** Inverse of parseFormLine. */
export function formatFormLine(part: FormPart): string {
  if (part.file === undefined) return `${part.name}=${part.value ?? ''}`;
  const file = part.file.includes(';') ? `"${part.file}"` : part.file;
  return `${part.name}=@${file}${part.type ? `;type=${part.type}` : ''}${part.filename ? `;filename=${part.filename}` : ''}`;
}

/**
 * Parses form lines and fills in their placeholders. The line is parsed
 * first, so a variable whose value starts with `@` can't turn a text field
 * into a file upload.
 */
export function resolveForm(lines: string[], vars: Variables, env?: NodeJS.ProcessEnv): FormPart[] {
  const fill = (text: string) => interpolate(text, vars, env);
  return lines.map((line) => {
    const part = parseFormLine(line);
    return Object.fromEntries(Object.entries(part).map(([k, v]) => [k, fill(v as string)])) as unknown as FormPart;
  });
}

/** Paths of the files a form uploads. */
export const formFiles = (parts: FormPart[]): string[] => parts.flatMap((p) => (p.file === undefined ? [] : [p.file]));

/** Builds the body to send. Files are read while sending, not kept in memory. */
export async function buildFormData(parts: FormPart[]): Promise<FormData> {
  const form = new FormData();
  for (const part of parts) {
    if (part.file === undefined) {
      form.append(part.name, part.value ?? '');
      continue;
    }
    try {
      const stat = await fs.stat(part.file);
      if (!stat.isFile()) throw new Error('not a file');
      const type = part.type || typeOf(part.file);
      form.append(part.name, await openAsBlob(part.file, { type }), part.filename || path.basename(part.file));
    } catch (err) {
      const { code, message } = err as NodeJS.ErrnoException;
      throw new Error(`Can't upload ${part.file}: ${code === 'ENOENT' ? 'no such file' : code === 'EACCES' ? 'not readable' : message}`);
    }
  }
  return form;
}

/** Masks the values of sensitive fields in form lines, for display. */
export function redactForm(lines: string[]): string[] {
  return lines.map((line) => {
    const eq = line.indexOf('=');
    if (eq > 0 && !line.startsWith('@', eq + 1) && isSensitiveField(line.slice(0, eq).trim())) return `${line.slice(0, eq)}=${REDACTED}`;
    return redactSecretsInText(line);
  });
}
