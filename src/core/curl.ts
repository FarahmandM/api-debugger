import { randomBytes } from 'node:crypto';
import { REDACTED, SavedRequest } from './types.js';
import { interpolate, missingVariables, Variables } from './environment.js';
import { FormPart, formatFormLine, parseFormLine, resolveForm } from './form.js';
import { addQuery, isUserSecret, parseAuth } from './auth.js';
import { isSensitiveField, redactBody, redactSecretsInText, redactHeaders, redactUrl } from './redactor.js';

export interface ToCurlOptions {
  /** Values for `{{name}}` placeholders. */
  vars?: Variables;
  /** Mask secrets with `[REDACTED]` (default: true). */
  redact?: boolean;
  /**
   * Write `{{$env.NAME}}` as the shell variable `"$NAME"`, so the command
   * works without containing the value (default: true).
   */
  env?: boolean;
}

export interface ParsedCurl {
  request: Pick<SavedRequest, 'method' | 'url' | 'headers' | 'body' | 'form' | 'auth'>;
  /** What could not be taken over, in words for the user. */
  notes: string[];
}

// ---------------------------------------------------------------- to cURL

/** Quotes literal text for a POSIX shell. Control characters are escaped, so pasting can't trigger anything. */
function quoteLiteral(text: string): string {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) {
    const escaped = text.replace(/[\\']/g, '\\$&').replace(/[\x00-\x1f\x7f-\x9f]/g, (c) =>
      c === '\n' ? '\\n' : c === '\t' ? '\\t' : [...Buffer.from(c, 'utf8')].map((b) => `\\x${b.toString(16).padStart(2, '0')}`).join('')
    );
    return `$'${escaped}'`;
  }
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Puts back values that are only a shell variable: they reveal nothing, so they needn't be masked. */
function restoreParams(original: string, masked: string, isVariable: (v: string) => boolean): string {
  const a = original.split(/([?&#])/);
  const b = masked.split(/([?&#])/);
  if (a.length !== b.length) return masked;
  return b.map((part, i) => (part !== a[i] && isVariable(a[i].slice(a[i].indexOf('=') + 1)) ? a[i] : part)).join('');
}

function restoreJson(original: unknown, masked: unknown, isVariable: (v: string) => boolean): unknown {
  if (typeof original === 'string') return masked === REDACTED && isVariable(original) ? original : masked;
  if (!original || !masked || typeof original !== 'object' || typeof masked !== 'object') return masked;
  if (Array.isArray(masked)) return masked.map((v, i) => restoreJson((original as unknown[])[i], v, isVariable));
  return Object.fromEntries(
    Object.entries(masked).map(([k, v]) => [k, restoreJson((original as Record<string, unknown>)[k], v, isVariable)])
  );
}

function maskBody(body: string, isVariable: (v: string) => boolean): string {
  const masked = redactBody(body) as string;
  if (masked === body) return body;
  try {
    const parsed = JSON.parse(body);
    // Masking re-writes JSON compactly: keep the original text when nothing was masked.
    if (JSON.stringify(parsed) === masked) return body;
    return JSON.stringify(restoreJson(parsed, JSON.parse(masked), isVariable));
  } catch {
    return restoreParams(body, masked, isVariable);
  }
}

/**
 * Writes a request as a `curl` command for bash, zsh and other POSIX shells.
 * Secrets are masked unless `redact` is false; environment variables stay
 * variables (`{{$env.TOKEN}}` becomes `"$TOKEN"`).
 */
export function toCurl(request: Pick<SavedRequest, 'method' | 'url' | 'headers' | 'body' | 'form' | 'auth'>, options: ToCurlOptions = {}): string {
  const { vars = {}, redact = true, env = true } = options;

  // Environment variables are swapped for unguessable markers first, so text
  // that comes from a variable or the request can never become one.
  const nonce = randomBytes(8).toString('hex');
  const names: string[] = [];
  const envMarkers = new Proxy({} as NodeJS.ProcessEnv, {
    get: (_, name) => {
      if (!env || typeof name !== 'string' || !/^[A-Za-z_]\w*$/.test(name)) return undefined;
      if (!names.includes(name)) names.push(name);
      return `\uE000${nonce}:${names.indexOf(name)}\uE001`;
    },
  });
  const marker = new RegExp(`\uE000${nonce}:(\\d+)\uE001`, 'g');
  const isVariable = (value: string) =>
    value.replace(marker, '') !== value && /^\s*(?:(?:Bearer|Basic|Token|ApiKey)\s+)?$/i.test(value.replace(marker, ''));
  const fill = (text: string) => interpolate(text, vars, envMarkers);
  const quote = (text: string) =>
    text
      .split(marker)
      .map((part, i) => (i % 2 ? `"$${names[Number(part)]}"` : part && quoteLiteral(part)))
      .join('') || `''`;

  const method = request.method.toUpperCase();
  let url = fill(request.url).trim().replace(/\s/g, '%20');
  if (url && !/^[a-z][a-z\d+\-.]*:\/\//i.test(url)) url = `http://${url}`;
  let headers = Object.entries(request.headers).map(([k, v]) => [fill(k), fill(v).replace(/[\r\n]+/g, ' ')] as const);
  // Shown as -u for Basic, otherwise as the header or parameter it becomes.
  const auth = request.auth ? parseAuth(request.auth) : undefined;
  const hasHeader = (name: string) => headers.some(([k]) => k.toLowerCase() === name.toLowerCase());
  const secret = (value: string) => (redact && !isVariable(value) ? REDACTED : value);
  let user: string | undefined;
  if (auth?.type === 'bearer' && !hasHeader('authorization')) headers.push(['Authorization', `Bearer ${secret(fill(auth.token))}`]);
  if (auth?.type === 'oauth2' && !hasHeader('authorization')) {
    // A command can't get the token first, so it's left as a shell variable.
    if (!names.includes('ACCESS_TOKEN')) names.push('ACCESS_TOKEN');
    headers.push(['Authorization', `Bearer \uE000${nonce}:${names.indexOf('ACCESS_TOKEN')}\uE001`]);
  }
  if (auth?.type === 'basic' && !hasHeader('authorization')) {
    const [name, password] = [fill(auth.user), fill(auth.password)];
    user = `${isUserSecret(password) ? secret(name) : name}:${password && secret(password)}`;
  }
  if (auth?.type === 'apikey' && auth.in === 'header' && !hasHeader(auth.name)) headers.push([auth.name, secret(fill(auth.value))]);
  if (auth?.type === 'apikey' && auth.in === 'query') {
    const value = secret(fill(auth.value));
    const encoded = value.split(marker).map((part, i) => (i % 2 ? `\uE000${nonce}:${part}\uE001` : encodeURIComponent(part))).join('');
    url = addQuery(url, encodeURIComponent(auth.name), encoded);
  }
  const parts: FormPart[] | undefined = request.form?.length && method !== 'HEAD' ? resolveForm(request.form, vars, envMarkers) : undefined;
  // curl sets a form's content type itself: it holds the boundary.
  if (parts) headers = headers.filter(([k]) => k.toLowerCase() !== 'content-type');
  let body = parts || method === 'HEAD' || !request.body ? undefined : fill(request.body);
  // curl would call it a form; API Debugger sends text without a type as text.
  if (body !== undefined && !headers.some(([k]) => k.toLowerCase() === 'content-type')) {
    headers.push(['content-type', 'text/plain;charset=UTF-8']);
  }

  if (redact) {
    url = restoreParams(url, redactUrl(url), isVariable);
    headers = headers.map(([k, v]) => [k, isVariable(v) ? v : redactHeaders({ [k]: v })[k]] as const);
    if (body !== undefined) body = maskBody(body, isVariable);
  }

  const args = [`curl ${quote(url)}`];
  if (method === 'HEAD') args.push('--head');
  else if (method !== (body === undefined && !parts ? 'GET' : 'POST')) args.push(`-X ${/^[A-Z]+$/.test(method) ? method : quote(method)}`);
  if (user !== undefined) args.push(`-u ${quote(user)}`);
  if (/[[\]{}]/.test(url)) args.push('--globoff');
  // "Name;" is how curl sends a header without a value.
  for (const [k, v] of headers) args.push(`-H ${quote(v ? `${k}: ${v}` : `${k};`)}`);
  if (body !== undefined) args.push(`--data-raw ${quote(body)}`);
  for (const part of parts ?? []) {
    if (part.file === undefined) {
      const value = part.value ?? '';
      const shown = !redact || isVariable(value) ? value : isSensitiveField(part.name) ? REDACTED : redactSecretsInText(value);
      args.push(`--form-string ${quote(`${part.name}=${shown}`)}`);
    } else {
      // Always quoted for curl, so a ; or , in the path isn't read as an option.
      const file = `@"${part.file.replace(/[\\"]/g, '\\$&')}"`;
      args.push(`-F ${quote(`${part.name}=${file}${part.type ? `;type=${part.type}` : ''}${part.filename ? `;filename=${part.filename}` : ''}`)}`);
    }
  }
  return args.join(' \\\n  ');
}

// -------------------------------------------------------------- from cURL

const SIMPLE_ESCAPES: Record<string, string> = {
  n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v',
};

/** Reads a $'...' string starting after the quote; returns the text and the position after the closing quote. */
function ansiString(input: string, start: number): [string, number] {
  // Bytes, because \xNN and \NNN can spell out UTF-8.
  const parts: Buffer[] = [];
  let i = start;
  while (i < input.length && input[i] !== "'") {
    if (input[i] !== '\\') {
      const run = /[^\\']+/y;
      run.lastIndex = i;
      const text = run.exec(input)![0];
      parts.push(Buffer.from(text));
      i += text.length;
      continue;
    }
    const escape = /\\(?:x([\da-f]{1,2})|u([\da-f]{1,4})|U([\da-f]{1,8})|([0-7]{1,3})|([\s\S]))/iy;
    escape.lastIndex = i;
    const m = escape.exec(input);
    if (!m) break;
    // The pattern ignores case for hex digits, but \X and \U differ from \x and \u.
    if (m[1] && input[i + 1] === 'x') parts.push(Buffer.from([parseInt(m[1], 16)]));
    else if ((m[2] || m[3]) && /[uU]/.test(input[i + 1])) {
      const digits = input[i + 1] === 'u' ? /^[\da-f]{1,4}/i : /^[\da-f]{1,8}/i;
      const hex = digits.exec(input.slice(i + 2, i + 10))![0];
      const code = parseInt(hex, 16);
      let text = code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
      let length = 2 + hex.length;
      // Browsers write emoji as two \u escapes.
      const low = code >= 0xd800 && code <= 0xdbff ? /^\\u(d[c-f][\da-f]{2})/i.exec(input.slice(i + length, i + length + 6)) : null;
      if (low) {
        text += String.fromCharCode(parseInt(low[1], 16));
        length += low[0].length;
      }
      parts.push(Buffer.from(text));
      i += length;
      continue;
    } else if (m[4]) parts.push(Buffer.from([parseInt(m[4], 8) & 0xff]));
    else parts.push(Buffer.from(SIMPLE_ESCAPES[input[i + 1]] ?? (/[\\'"?]/.test(input[i + 1]) ? input[i + 1] : m[0])));
    i += m[0].length;
  }
  if (i >= input.length) throw new Error('This command has an unclosed quote');
  return [Buffer.concat(parts).toString('utf8'), i + 1];
}

/** Splits a command into words like a POSIX shell. `$NAME` becomes `{{$env.NAME}}`; nothing is ever run. */
function splitWords(input: string, expand: boolean): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let i = 0;
  const add = (text: string) => (word = (word ?? '') + text);

  const variable = (): boolean => {
    if (!expand) return false;
    if (input[i] === '`' || input.startsWith('$(', i)) {
      throw new Error('This command runs another command ($(...) or `...`). Replace that with its value first');
    }
    const re = /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/y;
    re.lastIndex = i;
    const m = re.exec(input);
    if (!m) return false;
    add(`{{$env.${m[1] ?? m[2]}}}`);
    i += m[0].length;
    return true;
  };

  while (i < input.length) {
    const c = input[i];
    if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
      // A new line without a backslash ends the command.
      if (c === '\n' && words.length) return words;
      i++;
    } else if (c === '\\') {
      const next = /^\\(\r?\n|[\s\S]|$)/.exec(input.slice(i, i + 3))![1];
      if (next !== '\n' && next !== '\r\n') add(next);
      i += 1 + next.length;
    } else if (c === "'" ) {
      const end = input.indexOf("'", i + 1);
      if (end === -1) throw new Error('This command has an unclosed quote');
      add(input.slice(i + 1, end));
      i = end + 1;
    } else if (expand && input.startsWith("$'", i)) {
      const [text, next] = ansiString(input, i + 2);
      add(text);
      i = next;
    } else if (c === '"' || (expand && input.startsWith('$"', i))) {
      i += c === '"' ? 1 : 2;
      add('');
      while (i < input.length && input[i] !== '"') {
        if (input[i] === '\\') {
          const next = /^\\(\r?\n|[\s\S]|$)/.exec(input.slice(i, i + 3))![1];
          if (next !== '\n' && next !== '\r\n') add(/^[\\"$`]$/.test(next) ? next : `\\${next}`);
          i += 1 + next.length;
        } else if (!variable()) add(input[i++]);
      }
      if (i >= input.length) throw new Error('This command has an unclosed quote');
      i++;
    } else if (word === undefined && /^(?:[|&;#]|\d*[<>])/.test(input.slice(i, i + 4))) {
      return words; // a pipe, redirection, comment or the next command
    } else if (c === ';' && /^;(?:\s|$)/.test(input.slice(i, i + 2))) {
      break;
    } else if (!variable()) {
      add(c);
      i++;
    }
  }
  if (word !== undefined) words.push(word);
  return words;
}

/** Undoes cmd.exe quoting (browsers' "Copy as cURL (cmd)"). */
const isCmd = (text: string) => /^\S+\s+(?:-\S+\s+)*\^"/.test(text) || /\^\r?\n/.test(text);
const fromCmd = (text: string) => text.replace(/\^\r?\n\s*/g, ' ').replace(/\^([\s\S])/g, '$1');

const VALUE_OPTIONS: Record<string, string> = {
  X: 'request', H: 'header', d: 'data', u: 'user', b: 'cookie', A: 'user-agent', e: 'referer', F: 'form', T: 'upload-file',
  o: 'output', m: 'max-time', x: 'proxy', w: 'write-out', c: 'cookie-jar', E: 'cert', K: 'config', r: 'range', U: 'proxy-user',
  D: 'dump-header', y: 'speed-time', Y: 'speed-limit', z: 'time-cond', C: 'continue-at', P: 'ftp-port', Q: 'quote', t: 'telnet-option', h: 'help',
};
const LONG_VALUE_OPTIONS = new Set([
  ...Object.values(VALUE_OPTIONS).filter((name) => name !== 'help'),
  'data-raw', 'data-ascii', 'data-binary', 'data-urlencode', 'json', 'url', 'url-query', 'form-string', 'oauth2-bearer',
  'connect-timeout', 'retry', 'retry-delay', 'retry-max-time', 'key', 'cacert', 'capath', 'cert-type', 'key-type', 'pass', 'ciphers',
  'tls13-ciphers', 'tls-max', 'resolve', 'connect-to', 'interface', 'limit-rate', 'max-redirs', 'max-filesize', 'noproxy', 'preproxy',
  'proxy-header', 'socks4', 'socks4a', 'socks5', 'socks5-hostname', 'unix-socket', 'abstract-unix-socket', 'dns-servers', 'doh-url',
  'keepalive-time', 'local-port', 'output-dir', 'proto', 'proto-default', 'proto-redir', 'pinnedpubkey', 'aws-sigv4', 'service-name',
  'expect100-timeout', 'happy-eyeballs-timeout-ms', 'stderr', 'trace', 'trace-ascii', 'crlfile', 'curves', 'engine', 'netrc-file', 'variable',
]);
const SHORT_FLAGS: Record<string, string> = { G: 'get', I: 'head', k: 'insecure', ':': 'next' };
/** Options that change the request in a way API Debugger can't copy. */
const UNSUPPORTED: Record<string, string> = {
  insecure: 'certificates are always checked', proxy: 'proxies are not supported', cert: 'start API Debugger with --cert instead',
  key: 'start API Debugger with --key instead', cacert: 'start API Debugger with --cacert instead', 'aws-sigv4': 'AWS signing is not supported', 'unix-socket': 'Unix sockets are not supported',
  resolve: 'custom DNS is not supported', 'connect-to': 'custom DNS is not supported', config: 'config files are not read',
  range: 'add a Range header instead', next: 'only the first request was imported', 'url-query': 'add it to the URL instead',
};

/** Percent-encodes text, but not the placeholders in it. */
const encode = (text: string) =>
  text.split(/(\{\{[^{}]+\}\})/).map((part, i) => (i % 2 ? part : encodeURIComponent(part).replace(/%20/g, '+'))).join('');

/**
 * Reads a `curl` command (bash/zsh, or Windows cmd as copied by browsers)
 * into a request. Nothing is run and no file is read. Shell variables become
 * `{{$env.NAME}}`. Throws when the text isn't a curl command with a URL.
 */
export function parseCurl(command: string): ParsedCurl {
  const text = command.trim().replace(/^[$%>]\s+/, '');
  const cmd = isCmd(text);
  const words = splitWords(cmd ? fromCmd(text) : text, !cmd);
  if (!/^(?:.*[\\/])?curl(?:\.exe)?$/i.test(words[0] ?? '')) throw new Error('This is not a curl command');

  const notes = new Set<string>();
  // A page that you copied this from can have put them there.
  const variables = missingVariables(command);
  if (variables.length) notes.add(`it uses your variables ${variables.map((n) => `{{${n}}}`).join(', ')}, so check where they go`);
  const urls: string[] = [];
  const headers: [string, string][] = [];
  const data: string[] = [];
  const form: string[] = [];
  const defaults: Record<string, string> = {};
  let method: string | undefined;
  let auth: string | undefined;
  let asQuery = false;
  let head = false;
  let compressed = false;

  const addHeader = (name: string, value: string) => {
    const same = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    if (same) same[1] += (name.toLowerCase() === 'cookie' ? '; ' : ', ') + value;
    else headers.push([name, value]);
  };
  const addData = (value: string, readsFiles: boolean) => {
    if (readsFiles && value.startsWith('@')) notes.add(`the body comes from the file ${value.slice(1)}: paste its content yourself`);
    else data.push(value);
  };

  const apply = (name: string, value: string) => {
    switch (name) {
      case 'request': method = value.toUpperCase(); break;
      case 'url': urls.push(value); break;
      case 'header': {
        const m = /^([^:;]+)(?::([\s\S]*)|;\s*)$/.exec(value);
        if (value.startsWith('@')) notes.add('headers from a file were skipped');
        else if (m) {
          const content = (m[2] ?? '').replace(/[\r\n]+/g, ' ').trim();
          // "Name:" removes a header in curl; "Name;" sends it empty.
          if (content || m[2] === undefined) addHeader(m[1].trim(), content);
        }
        break;
      }
      case 'data': case 'data-ascii': case 'data-binary': addData(value, true); break;
      case 'data-raw': addData(value, false); break;
      case 'json':
        addData(value, true);
        defaults['content-type'] = 'application/json';
        defaults.accept = 'application/json';
        break;
      case 'data-urlencode': {
        const m = /^([^=@]*)([=@])([\s\S]*)$/.exec(value);
        if (m?.[2] === '@') notes.add(`the body comes from the file ${m[3]}: paste its content yourself`);
        else data.push(m ? (m[1] ? `${m[1]}=` : '') + encode(m[3]) : encode(value));
        break;
      }
      case 'user':
        auth = `basic ${value.includes(':') ? value : `${value}:`}`;
        break;
      case 'oauth2-bearer': auth = `bearer ${value}`; break;
      case 'cookie':
        if (value.includes('=')) addHeader('Cookie', value);
        else if (value) notes.add('cookies from a file were skipped');
        break;
      case 'user-agent': defaults['user-agent'] = value; break;
      case 'referer': defaults.referer = value.replace(/;auto$/, ''); break;
      case 'form': case 'form-string': {
        const at = value.indexOf('=');
        const content = value.slice(at + 1);
        if (at < 1) throw new Error(`Invalid form field "${value}"`);
        if (name === 'form' && content.startsWith('<')) {
          notes.add(`the form field "${value.slice(0, at)}" comes from a file: paste its content yourself`);
        } else if (name === 'form' && content.startsWith('@')) {
          // curl escapes \ and " in quoted paths.
          const path = /^@"((?:\\[\s\S]|[^"\\])*)"([\s\S]*)$/.exec(content);
          const part = parseFormLine(path ? `${value.slice(0, at)}=@"x"${path[2]}` : value);
          if (path) part.file = path[1].replace(/\\([\\"])/g, '$1');
          if (part.file === '-') notes.add(`the file for "${part.name}" comes from stdin: add its path yourself`);
          else form.push(formatFormLine(part));
        } else if (content.startsWith('@')) {
          notes.add(`the form field "${value.slice(0, at)}" starts with @, which means a file here, so it was skipped`);
        } else {
          const plain = name === 'form' ? content.replace(/;type=[^;]*$/, '') : content;
          if (/[\r\n]/.test(plain)) notes.add(`line breaks in the form field "${value.slice(0, at)}" became spaces`);
          form.push(`${value.slice(0, at)}=${plain.replace(/[\r\n]+/g, ' ')}`);
        }
        break;
      }
      case 'upload-file':
        throw new Error("-T can't be imported: it sends a file as the whole body. Forms (-F) can upload files");
      case 'get': asQuery = true; break;
      case 'head': head = true; break;
      case 'compressed': compressed = true; break;
      default:
        if (Object.hasOwn(UNSUPPORTED, name)) notes.add(`--${name} was skipped: ${UNSUPPORTED[name]}`);
    }
  };

  let onlyUrls = false;
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    const next = (option: string) => {
      if (i + 1 >= words.length) throw new Error(`${option} needs a value`);
      return words[++i];
    };
    if (onlyUrls || !word.startsWith('-') || word === '-') {
      urls.push(word);
    } else if (word === '--') {
      onlyUrls = true;
    } else if (word.startsWith('--')) {
      const name = word.slice(2);
      if (name === 'next') {
        apply(name, '');
        break;
      }
      apply(name, LONG_VALUE_OPTIONS.has(name) ? next(word) : '');
    } else {
      // Short options can be joined: -sSL, -XPOST, -sXPOST
      for (let j = 1; j < word.length; j++) {
        const long = VALUE_OPTIONS[word[j]];
        if (long && long !== 'help') {
          apply(long, word.slice(j + 1) || next(`-${word[j]}`));
          break;
        }
        apply(SHORT_FLAGS[word[j]] ?? '', '');
      }
    }
  }

  if (!urls.length || !urls[0]) throw new Error('This curl command has no URL');
  if (urls.length > 1) notes.add('only the first URL was imported');
  let url = urls[0];

  if (form.length && data.length) throw new Error('This command has both -d and -F, which curl refuses too');
  let body: string | undefined = data.length ? data.join('&') : undefined;
  if (asQuery && body !== undefined) {
    const [main, hash] = url.split(/(?=#)/, 2);
    url = `${main}${main.includes('?') ? '&' : '?'}${body}${hash ?? ''}`;
    body = undefined;
  } else if (body !== undefined && !defaults['content-type']) {
    defaults['content-type'] = 'application/x-www-form-urlencoded';
  }
  for (const [name, value] of Object.entries(defaults)) {
    if (value && !headers.some(([k]) => k.toLowerCase() === name)) headers.push([name, value]);
  }
  const kept = headers.filter(([name]) => {
    const n = name.toLowerCase();
    // Worked out again when sending; a copied length would be wrong after an edit.
    if (form.length && n === 'content-type') return false;
    return n !== 'content-length' && !(compressed && n === 'accept-encoding');
  });

  const finalMethod = method ?? (head ? 'HEAD' : body !== undefined || form.length ? 'POST' : 'GET');
  if ((body !== undefined || form.length) && (finalMethod === 'GET' || finalMethod === 'HEAD')) {
    notes.add(`the body is not sent with ${finalMethod}`);
  }
  return {
    request: { method: finalMethod, url, headers: Object.fromEntries(kept), ...(body !== undefined ? { body } : {}), ...(form.length ? { form } : {}), ...(auth ? { auth } : {}) },
    notes: [...notes],
  };
}
