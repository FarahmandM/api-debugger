import { SavedRequest } from './types.js';
import { Variables } from './environment.js';
import { newRequestId } from './collections.js';
import { normalizeFolder } from './folders.js';
import { formatFormLine } from './form.js';

export interface OpenApiImport {
  name: string;
  /** For the whole collection, when every operation uses the same. */
  auth?: string;
  requests: SavedRequest[];
  variables: Variables;
  notes: string[];
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const variable = (name: string) => `{{${name.trim().replace(/[^\w.-]+/g, '_')}}}`;
const own = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' && Object.hasOwn(value, key) ? (value as Json)[key] : undefined;

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const MAX_DEPTH = 6;
/** Sample values per body. Schemas that refer to each other could grow without end. */
const MAX_VALUES = 500;
/** Steps for the whole file: thousands of operations can share one large part, and each would get a copy. */
const MAX_STEPS = 5_000_000;

export const isOpenApi = (root: unknown): root is Json => isObject(root) && (typeof root.openapi === 'string' || root.swagger !== undefined);

/**
 * Turns an OpenAPI 3 or Swagger 2 description (already parsed) into
 * requests: one per operation, with its required parameters, a sample body
 * and a check for the documented success status. `base` is the name of the
 * variable for the server's address.
 */
export function readOpenApi(root: Json, base = 'base'): OpenApiImport {
  return new Reader(root, base).read();
}

class Reader {
  private notes = new Set<string>();
  private left = 0;
  private steps = MAX_STEPS;
  /** Schemas and properties looked at per operation: `allOf` can refer to itself many times over. */
  private work = 0;
  private known = new WeakMap<object, Json>();

  constructor(
    private root: Json,
    private base: string
  ) {}

  read(): OpenApiImport {
    const info = isObject(this.root.info) ? this.root.info : {};
    const auth = this.auth(this.root.security);
    const requests: SavedRequest[] = [];
    for (const [path, raw] of Object.entries(isObject(this.root.paths) ? this.root.paths : {})) {
      const item = this.resolve(raw);
      if (!isObject(item)) continue;
      for (const method of METHODS) {
        const operation = own(item, method);
        if (isObject(operation)) requests.push(this.operation(path, method, item, operation));
      }
    }
    if (!requests.length) throw new Error('This API description has no operations');
    return {
      name: text(info.title) || 'API',
      ...(auth && auth !== 'none' ? { auth } : {}),
      requests,
      variables: { [this.base]: this.server() },
      notes: [...this.notes],
    };
  }

  /** Follows `$ref`s inside the document. */
  private resolve(value: unknown): unknown {
    let current = value;
    for (let hops = 0; hops < 20; hops++) {
      const ref = own(current, '$ref');
      if (typeof ref !== 'string') return current;
      if (!ref.startsWith('#/')) {
        this.notes.add(`references to other files were skipped, e.g. ${ref}`);
        return undefined;
      }
      let target: unknown = this.root;
      for (const part of ref.slice(2).split('/')) {
        let key = part;
        try {
          key = decodeURIComponent(part);
        } catch {
          /* keep as it is */
        }
        target = own(target, key.replace(/~1/g, '/').replace(/~0/g, '~'));
      }
      current = target;
    }
    return undefined;
  }

  private list(value: unknown): Json[] {
    return Array.isArray(value) ? value.map((v) => this.resolve(v)).filter(isObject) : [];
  }

  private server(): string {
    let url: string;
    if (this.root.swagger !== undefined) {
      const schemes = Array.isArray(this.root.schemes) ? this.root.schemes.map(text) : [];
      const scheme = schemes.includes('https') || !schemes.length ? 'https' : schemes[0];
      url = this.root.host ? `${scheme}://${text(this.root.host)}${text(this.root.basePath)}` : text(this.root.basePath);
    } else {
      const server = this.list(this.root.servers)[0] ?? {};
      url = text(server.url).replace(/\{([^{}]{1,200})\}/g, (match, name: string) => {
        const value = own(own(server.variables, name), 'default');
        return value === undefined ? match : text(value);
      });
    }
    if (!/^[a-z][a-z\d+.-]*:\/\//i.test(url)) {
      this.notes.add(`the description has no full server address: set "${this.base}" in environment.json`);
      url = `http://localhost${url && !url.startsWith('/') ? '/' : ''}${url}`;
    }
    return url.replace(/\/+$/, '');
  }

  private operation(path: string, method: string, item: Json, operation: Json): SavedRequest {
    const full = this.steps > 0;
    if (!full) this.notes.add('this description is very large: its last requests have no parameters or body');
    this.work = 20_000;
    // The operation's parameters replace the path's with the same name and place.
    const parameters = new Map<string, Json>();
    for (const p of full ? [...this.list(item.parameters), ...this.list(operation.parameters)] : []) parameters.set(`${text(p.in)} ${text(p.name)}`, p);
    const all = [...parameters.values()];
    const required = (place: string) => all.filter((p) => p.in === place && p.required === true);

    let url = path.replace(/\{([^{}]{1,200})\}/g, (_, name: string) => {
      const example = this.example(parameters.get(`path ${name}`));
      return example === undefined ? variable(name) : encodeURIComponent(example);
    });
    const query = required('query').map((p) => {
      const example = this.example(p);
      return `${encodeURIComponent(text(p.name))}=${example === undefined ? variable(text(p.name)) : encodeURIComponent(example)}`;
    });
    if (query.length) url += `${url.includes('?') ? '&' : '?'}${query.join('&')}`;

    const headers: [string, string][] = required('header')
      .filter((p) => !/^(accept|content-type|authorization)$/i.test(text(p.name)))
      .map((p) => [text(p.name), (this.example(p) ?? variable(text(p.name))).replace(/[\r\n]+/g, ' ')]);
    const body = full ? this.body(operation, all) : {};
    this.steps -= 10 + parameters.size + (20_000 - this.work);
    if (body.type) headers.push(['Content-Type', body.type]);

    const auth = operation.security === undefined ? undefined : this.auth(operation.security);
    const tag = Array.isArray(operation.tags) ? text(operation.tags[0]).replace(/\//g, '-') : '';
    const ok = Object.keys(isObject(operation.responses) ? operation.responses : {}).filter((s) => /^2\d\d$/.test(s));
    const name = (text(operation.summary) || text(operation.operationId) || `${method.toUpperCase()} ${path}`).replace(/\s+/g, ' ').trim();
    return {
      id: newRequestId(),
      name,
      ...(normalizeFolder(tag) ? { folder: normalizeFolder(tag) } : {}),
      method: method.toUpperCase(),
      url: `{{${this.base}}}${url.startsWith('/') ? '' : '/'}${url}`,
      headers: Object.fromEntries(headers),
      ...(auth ? { auth } : {}),
      ...(body.body ? { body: body.body } : {}),
      ...(body.form?.length ? { form: body.form } : {}),
      ...(ok.length ? { checks: [ok.length === 1 ? `status == ${ok[0]}` : 'status < 300'] } : {}),
    };
  }

  private auth(security: unknown): string | undefined {
    if (!Array.isArray(security)) return undefined;
    const names = security.filter(isObject).map((s) => Object.keys(s)[0]);
    // An empty list, or an empty alternative, means it also works without.
    const name = names.find(Boolean);
    if (!name) return 'none';
    const schemes = this.root.swagger !== undefined ? this.root.securityDefinitions : own(this.root.components, 'securitySchemes');
    const scheme = this.resolve(own(schemes, name));
    if (!isObject(scheme)) return undefined;
    const kind = text(scheme.type).toLowerCase();
    if (kind === 'oauth2') {
      const flow = this.root.swagger !== undefined ? (scheme.flow === 'application' ? scheme : undefined) : own(scheme.flows, 'clientCredentials');
      const tokenUrl = text(own(flow, 'tokenUrl')).trim();
      if (tokenUrl) {
        const wanted = own(security.filter(isObject).find((s) => Object.hasOwn(s, name)), name);
        const scopes = Array.isArray(wanted) ? wanted.map(text).filter((s) => /^[^\s{}]+$/.test(s)) : [];
        let url = tokenUrl;
        try {
          url = new URL(tokenUrl, `${this.server()}/`).href; // it may be relative to the server
        } catch {
          /* keep as it is */
        }
        return ['oauth2', url.replace(/\s+/g, '%20'), '{{client_id}}:{{client_secret}}', ...scopes].join(' ');
      }
    }
    if (kind === 'apikey') {
      if (scheme.in === 'cookie') {
        this.notes.add('API keys in cookies were skipped: add a Cookie header yourself');
        return undefined;
      }
      const key = text(scheme.name).trim().replace(/[\s:=]+/g, '-') || 'X-Api-Key';
      return scheme.in === 'query' ? `apikey ?${key}={{api_key}}` : `apikey ${key}: {{api_key}}`;
    }
    if (kind === 'basic' || (kind === 'http' && text(scheme.scheme).toLowerCase() === 'basic')) return 'basic {{username}}:{{password}}';
    if ((kind === 'http' && text(scheme.scheme).toLowerCase() === 'bearer') || kind === 'oauth2' || kind === 'openidconnect') return 'bearer {{token}}';
    this.notes.add(`the security scheme "${name}" is not supported`);
    return undefined;
  }

  /** A parameter's example as text, when the description has one. */
  private example(parameter: Json | undefined): string | undefined {
    if (!parameter) return undefined;
    const schema = this.resolve(parameter.schema);
    const first = Object.values(isObject(parameter.examples) ? parameter.examples : {})[0];
    const source = isObject(schema) ? schema : parameter; // Swagger 2 has no schema here
    const value = [parameter.example, own(this.resolve(first), 'value'), source.example, source.default, Array.isArray(source.enum) ? source.enum[0] : undefined]
      .find((v) => v !== undefined && v !== null);
    return value === undefined ? undefined : text(value);
  }

  private body(operation: Json, parameters: Json[]): { body?: string; form?: string[]; type?: string } {
    if (this.root.swagger !== undefined) {
      const inBody = parameters.find((p) => p.in === 'body');
      if (inBody) return { body: JSON.stringify(this.sampleOf(inBody.schema), null, 2), type: 'application/json' };
      const fields = parameters.filter((p) => p.in === 'formData');
      if (!fields.length) return {};
      const consumes = operation.consumes ?? this.root.consumes;
      const multipart = fields.some((p) => p.type === 'file') || (Array.isArray(consumes) && consumes.includes('multipart/form-data'));
      return this.fields(fields.map((p) => [text(p.name), this.example(p), p.type === 'file']), multipart);
    }
    const content = own(this.resolve(operation.requestBody), 'content');
    if (!isObject(content)) return {};
    const types = Object.keys(content);
    const type = types.find((t) => /^application\/json\b/i.test(t)) ?? types.find((t) => /[/+]json\b/i.test(t)) ?? types.find((t) => /form/i.test(t)) ?? types[0];
    if (!type) return {};
    const media = this.resolve(content[type]);
    if (!isObject(media)) return {};
    const named = this.resolve(Object.values(isObject(media.examples) ? media.examples : {})[0]);
    const given = media.example ?? own(named, 'value');

    if (/form/i.test(type)) {
      const schema = this.merged(media.schema);
      const properties = isObject(schema.properties) ? schema.properties : {};
      const fields = Object.entries(properties).map(([name, raw]): [string, string | undefined, boolean] => {
        const property = this.merged(raw);
        const items = this.merged(property.items);
        const isFile = [property, items].some((p) => p.format === 'binary' || p.contentMediaType !== undefined);
        const example = own(given, name) ?? (isFile ? undefined : this.sampleOf(raw));
        return [name, example === undefined ? undefined : text(example), isFile];
      });
      return this.fields(fields, /multipart/i.test(type));
    }
    const value = given ?? (/json/i.test(type) ? this.sampleOf(media.schema) : undefined);
    if (value === undefined) return { type };
    return { body: typeof value === 'string' && !/json/i.test(type) ? value : JSON.stringify(value, null, 2), type };
  }

  private fields(fields: [name: string, example: string | undefined, isFile: boolean][], multipart: boolean): { body?: string; form?: string[]; type?: string } {
    const valueOf = (name: string, example?: string) => example ?? variable(name);
    if (!multipart) {
      return {
        body: fields.map(([n, e]) => `${encodeURIComponent(n)}=${e === undefined ? variable(n) : encodeURIComponent(e)}`).join('&'),
        type: 'application/x-www-form-urlencoded',
      };
    }
    return {
      form: fields.map(([raw, example, isFile]) => {
        const name = raw.replace(/[=\r\n]+/g, '_');
        if (isFile) this.notes.add('files to upload are placeholders: change their path in the Form field');
        return isFile
          ? formatFormLine({ name, file: `${name.replace(/[^\w.-]+/g, '_')}.bin` })
          : `${name}=${valueOf(raw, example).replace(/[\r\n]+/g, ' ').replace(/^@+/, '')}`;
      }),
    };
  }

  private sampleOf(schema: unknown): unknown {
    this.left = MAX_VALUES;
    return this.sample(schema);
  }

  /** A schema with its reference followed and `allOf` parts put together. */
  private merged(raw: unknown, depth = 0): Json {
    if (this.work-- <= 0) return {};
    const schema = this.resolve(raw);
    if (!isObject(schema)) return {};
    if (!Array.isArray(schema.allOf) || depth >= MAX_DEPTH) {
      if (depth && isObject(schema.properties)) this.work -= Object.keys(schema.properties).length;
      return schema;
    }
    const before = this.known.get(schema);
    if (before) return before;
    const parts = [...schema.allOf.slice(0, 50).map((s) => this.merged(s, depth + 1)), schema];
    const result = Object.assign({}, ...parts, {
      properties: Object.assign({}, ...parts.map((p) => (isObject(p.properties) ? p.properties : {}))),
      allOf: undefined,
    }) as Json;
    if (!depth) this.known.set(schema, result); // deeper ones may be cut short
    return result;
  }

  private sample(raw: unknown, depth = 0): unknown {
    if (this.left-- <= 0 || depth > MAX_DEPTH) return null;
    const schema = this.merged(raw);
    if (schema.example !== undefined) return schema.example;
    if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
    if (schema.default !== undefined) return schema.default;
    if (schema.const !== undefined) return schema.const;
    if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
    for (const choice of [schema.oneOf, schema.anyOf]) if (Array.isArray(choice) && choice.length) return this.sample(choice[0], depth + 1);

    const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
    if (type === 'object' || isObject(schema.properties)) {
      const entries: [string, unknown][] = [];
      const properties = isObject(schema.properties) ? schema.properties : {};
      for (const name of Object.keys(properties)) {
        if (this.left <= 0) break;
        const property = properties[name];
        if (this.merged(property).readOnly !== true) entries.push([name, this.sample(property, depth + 1)]);
      }
      return Object.fromEntries(entries);
    }
    if (type === 'array') return depth >= MAX_DEPTH ? [] : [this.sample(schema.items, depth + 1)];
    if (type === 'integer' || type === 'number') return typeof schema.minimum === 'number' ? schema.minimum : 0;
    if (type === 'boolean') return false;
    if (type === undefined) return null;
    const formats: Record<string, string> = {
      'date-time': '2025-01-01T00:00:00Z', date: '2025-01-01', email: 'user@example.com', uuid: '00000000-0000-0000-0000-000000000000', uri: 'https://example.com',
    };
    const format = text(schema.format);
    return Object.hasOwn(formats, format) ? formats[format] : 'string';
  }
}
