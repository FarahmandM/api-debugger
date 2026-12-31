import { SavedRequest } from './types.js';
import { Variables } from './environment.js';
import { newRequestId } from './collections.js';
import { formatFormLine } from './form.js';
import { normalizeFolder } from './folders.js';

export interface PostmanImport {
  kind: 'collection' | 'environment';
  name: string;
  /** The collection's `auth`, for requests without their own. */
  auth?: string;
  /** Empty for an environment. */
  requests: SavedRequest[];
  /** The collection's or environment's variables. */
  variables: Variables;
  /** What could not be taken over, in words for the user. */
  notes: string[];
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);
const text = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const enabled = (v: Json) => v.disabled !== true && v.enabled !== false;

const MAX_DEPTH = 50;

/** Variable names may hold spaces and other characters in Postman, but not here. */
const variableName = (name: string) => name.trim().replace(/[^\w.$-]+/g, '_');

/**
 * Reads an exported Postman collection (v2.0 or v2.1) or environment.
 * Nothing is sent, and scripts in it are never run. Throws when the text is
 * neither.
 */
export function parsePostman(content: string): PostmanImport {
  let root: unknown;
  try {
    root = JSON.parse(content.replace(/^\ufeff/, ''));
  } catch {
    throw new Error('This file is not valid JSON');
  }
  // The Postman API wraps exports.
  if (isObject(root) && isObject(root.collection)) root = root.collection;
  if (isObject(root) && isObject(root.environment)) root = root.environment;
  if (!isObject(root)) throw new Error('This is not a Postman collection or environment');

  if (Array.isArray(root.values) && !root.item) {
    const { variables, notes } = readVariables(root.values);
    return { kind: 'environment', name: text(root.name) || 'environment', requests: [], variables, notes };
  }
  if (Array.isArray(root.requests) && !root.item) {
    throw new Error('This is a Postman v1 collection. Export it as "Collection v2.1" and import that');
  }
  if (!Array.isArray(root.item)) throw new Error('This is not a Postman collection or environment');
  return new CollectionReader().read(root);
}

function readVariables(values: unknown): { variables: Variables; notes: string[] } {
  const entries: [string, string][] = [];
  const empty: string[] = [];
  for (const v of list(values)) {
    const key = variableName(text(v.key ?? v.id));
    if (!key || !enabled(v)) continue;
    const value = text(v.value);
    // Postman leaves secret values out of exports.
    if (!value && v.type === 'secret') empty.push(key);
    entries.push([key, fixNames(value)]);
  }
  return {
    variables: Object.fromEntries(entries),
    notes: empty.length ? [`secret variables were exported without a value: ${empty.join(', ')}`] : [],
  };
}

const fixNames = (value: string) => value.replace(/\{\{([^{}]{1,200})\}\}/g, (_, name: string) => `{{${variableName(name)}}}`);

class CollectionReader {
  private requests: SavedRequest[] = [];
  private notes = new Map<string, Set<string>>();

  private note(what: string, where: string) {
    this.notes.set(what, (this.notes.get(what) ?? new Set()).add(where));
  }

  read(root: Json): PostmanImport {
    const info = isObject(root.info) ? root.info : {};
    this.items(root.item, [], undefined, 0);
    const auth = this.auth(root.auth, 'the collection');
    const { variables, notes } = readVariables(root.variable);
    if (list(root.event).some(hasScript)) this.note('scripts were not imported', 'the collection');
    for (const [what, where] of this.notes) {
      const names = [...where];
      notes.push(`${what}: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`);
    }
    return { kind: 'collection', name: text(info.name) || 'Postman', ...(auth && auth !== 'none' ? { auth } : {}), requests: this.requests, variables, notes };
  }

  private items(items: unknown, folders: string[], auth: unknown, depth: number) {
    for (const item of list(items)) {
      const name = text(item.name) || 'Untitled';
      if (Array.isArray(item.item)) {
        if (depth >= MAX_DEPTH) this.note('folders nested too deeply were skipped', name);
        else this.items(item.item, [...folders, name], item.auth ?? auth, depth + 1);
      } else if (item.request !== undefined) {
        this.requests.push(this.request(item, name, folders, auth));
      }
    }
  }

  private request(item: Json, name: string, folders: string[], inheritedAuth: unknown): SavedRequest {
    const raw: Json = isObject(item.request) ? item.request : { url: item.request };
    const headers = new Map<string, string>();
    const hasHeader = (wanted: string) => [...headers.keys()].some((k) => k.toLowerCase() === wanted);
    if (typeof raw.header === 'string') {
      for (const line of raw.header.split(/\r?\n/)) {
        const at = line.indexOf(':');
        if (at > 0) headers.set(line.slice(0, at).trim(), fixNames(line.slice(at + 1).trim()));
      }
    }
    for (const h of list(raw.header)) {
      if (enabled(h) && text(h.key).trim()) headers.set(text(h.key).trim(), fixNames(text(h.value)).replace(/[\r\n]+/g, ' ').trim());
    }

    const url = fixNames(readUrl(raw.url));
    const method = (text(raw.method) || 'GET').toUpperCase();
    const body = this.body(raw.body, name);
    if (body.type && !hasHeader('content-type')) headers.set('Content-Type', body.type);
    const auth = this.auth(raw.auth ?? inheritedAuth, name);
    const folder = normalizeFolder(folders.map((f) => f.replace(/\//g, '-')).join('/'));

    const scripts = list(item.event).filter(hasScript);
    const checks = scripts.flatMap(statusChecks);
    if (scripts.length) this.note('scripts were not imported (a simple status test becomes a check)', name);
    const all = [url, auth ?? '', ...headers.values(), body.body ?? '', ...(body.form ?? [])].join('\n');
    const dynamic = [...all.matchAll(/\{\{(\$(?!env\.)[\w.$-]+)\}\}/g)].map((m) => m[1]);
    for (const variable of dynamic) this.note(`Postman's {{${variable}}} has no equivalent`, name);

    return {
      id: newRequestId(),
      name,
      ...(folder ? { folder } : {}),
      method,
      url,
      headers: Object.fromEntries(headers),
      ...(auth ? { auth } : {}),
      ...(body.body ? { body: body.body } : {}),
      ...(body.form?.length ? { form: body.form } : {}),
      ...(checks.length ? { checks: [...new Set(checks)] } : {}),
    };
  }

  private body(raw: unknown, name: string): { body?: string; form?: string[]; type?: string } {
    if (!isObject(raw) || raw.disabled === true) return {};
    switch (raw.mode) {
      case 'raw': {
        const options = isObject(raw.options) && isObject(raw.options.raw) ? raw.options.raw : {};
        const types = new Map([['json', 'application/json'], ['xml', 'application/xml'], ['html', 'text/html'], ['javascript', 'application/javascript']]);
        const type = types.get(text(options.language));
        return { body: fixNames(text(raw.raw)), type };
      }
      case 'urlencoded': {
        const encode = (v: unknown) =>
          fixNames(text(v)).split(/(\{\{[^{}]+\}\})/).map((part, i) => (i % 2 ? part : encodeURIComponent(part).replace(/%20/g, '+'))).join('');
        const pairs = list(raw.urlencoded).filter(enabled).map((p) => `${encode(p.key)}=${encode(p.value)}`);
        return { body: typeof raw.urlencoded === 'string' ? fixNames(raw.urlencoded) : pairs.join('&'), type: 'application/x-www-form-urlencoded' };
      }
      case 'formdata': {
        const form: string[] = [];
        for (const field of list(raw.formdata).filter(enabled)) {
          const key = fixNames(text(field.key)).replace(/[=\r\n]+/g, '_').trim();
          if (!key) continue;
          if (field.type === 'file') {
            const files = (Array.isArray(field.src) ? field.src : [field.src]).map(text).filter(Boolean);
            if (!files.length) this.note(`the form field "${key}" has no file: add its path`, name);
            for (const file of files) form.push(formatFormLine({ name: key, file, ...(field.contentType ? { type: text(field.contentType) } : {}) }));
          } else {
            const value = fixNames(text(field.value));
            if (value.startsWith('@')) this.note(`the form field "${key}" starts with @, which means a file here, so it was skipped`, name);
            else if (/[\r\n]/.test(value)) {
              this.note(`line breaks in the form field "${key}" became spaces`, name);
              form.push(`${key}=${value.replace(/[\r\n]+/g, ' ')}`);
            } else form.push(`${key}=${value}`);
          }
        }
        return { form };
      }
      case 'graphql': {
        const graphql = isObject(raw.graphql) ? raw.graphql : {};
        let variables: unknown = graphql.variables;
        if (typeof variables === 'string') {
          try {
            variables = variables.trim() ? JSON.parse(variables) : undefined;
          } catch {
            this.note('GraphQL variables are not valid JSON and were skipped', name);
            variables = undefined;
          }
        }
        return { body: fixNames(JSON.stringify({ query: text(graphql.query), ...(variables ? { variables } : {}) }, null, 2)), type: 'application/json' };
      }
      case 'file':
        this.note('a body from a file was skipped', name);
        return {};
      default:
        return {};
    }
  }

  private auth(raw: unknown, name: string): string | undefined {
    if (!isObject(raw) || !raw.type) return undefined;
    const type = text(raw.type);
    if (type === 'noauth') return 'none';
    const source = raw[type];
    // v2.1 has a list of keys and values, v2.0 an object.
    const values = Array.isArray(source) ? Object.fromEntries(list(source).map((v) => [text(v.key), v.value])) : isObject(source) ? source : {};
    const get = (key: string) => fixNames(text(values[key])).replace(/[\r\n]+/g, ' ').trim();
    const need = (value: string, part: string) => value || `{{${part}}}`;
    if (type === 'bearer') return `bearer ${need(get('token'), 'token')}`;
    if (type === 'basic') return `basic ${need(get('username'), 'username')}:${get('password')}`;
    if (type === 'apikey') {
      const key = (get('key') || 'X-Api-Key').replace(/[\s:=]+/g, '-');
      return get('in') === 'query' ? `apikey ?${key}=${need(get('value'), 'api_key')}` : `apikey ${key}: ${need(get('value'), 'api_key')}`;
    }
    if (type === 'oauth2' && get('grant_type') === 'client_credentials') {
      const word = (value: string) => value.replace(/\s+/g, '');
      return ['oauth2', need(word(get('accessTokenUrl')), 'token_url'), `${need(word(get('clientId')), 'client_id')}:${need(word(get('clientSecret')), 'client_secret')}`, get('scope'), get('audience') && `audience=${word(get('audience'))}`]
        .filter(Boolean)
        .join(' ');
    }
    this.note(`"${type}" authorization is not supported`, name);
    return undefined;
  }
}

function readUrl(raw: unknown): string {
  if (!isObject(raw)) return text(raw);
  let url = text(raw.raw);
  if (!url) {
    const join = (v: unknown, separator: string) => (Array.isArray(v) ? v.map((p) => (isObject(p) ? text(p.value) : text(p))).join(separator) : text(v));
    const query = list(raw.query).filter(enabled).map((q) => `${text(q.key)}=${text(q.value)}`).join('&');
    url = `${raw.protocol ? `${text(raw.protocol)}://` : ''}${join(raw.host, '.')}${raw.port ? `:${text(raw.port)}` : ''}${raw.path ? `/${join(raw.path, '/').replace(/^\//, '')}` : ''}${query ? `?${query}` : ''}`;
  }
  // Path variables: /users/:id
  const [path, rest] = url.split(/(?=[?#])([\s\S]*)/, 2);
  const values = new Map(list(raw.variable).map((v) => [text(v.key ?? v.id), text(v.value)]));
  return path.replace(/\/:([^/?#]+)/g, (match, key: string) => (values.has(key) ? `/${values.get(key) || `{{${key}}}`}` : match)) + (rest ?? '');
}

const scriptText = (event: Json): string => {
  const exec = isObject(event.script) ? event.script.exec : undefined;
  return Array.isArray(exec) ? exec.map(text).join('\n') : text(exec);
};
const hasScript = (event: Json) => scriptText(event).trim() !== '';

/** `pm.response.to.have.status(200)`: the test nearly every collection has. */
const statusChecks = (event: Json): string[] =>
  event.listen === 'test' ? [...scriptText(event).matchAll(/pm\.response\.to\.have\.status\((\d{3})\)/g)].map((m) => `status == ${m[1]}`) : [];
