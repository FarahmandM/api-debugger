import fs from 'node:fs/promises';
import tls from 'node:tls';

export interface TlsOptions {
  /** More certificate authorities to trust, as PEM text. The usual ones stay trusted. */
  ca?: string[];
  /** Client certificate and its key as PEM text (`cert` may hold both). */
  cert?: string;
  key?: string;
  /** Client certificate and key as a PKCS#12 file (`.p12`, `.pfx`). */
  pfx?: Uint8Array;
  passphrase?: string;
  /** Where the client certificate may be used, e.g. `api.internal` or `https://localhost:8443`. Required with one. */
  hosts?: string[];
}

/** `api.internal` or `https://api.internal:8443` → its origin. */
function httpsOrigin(host: string): string {
  let url: URL | undefined;
  try {
    url = new URL(host.includes('://') ? host : `https://${host}`);
  } catch {
    /* reported below */
  }
  if (!url || url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password || url.hostname.includes('*')) {
    throw new Error(`invalid certificate host "${host}". Write api.example.com or https://localhost:8443`);
  }
  return url.origin;
}

/** What Node trusts anyway: a custom list would replace it. */
function defaultCAs(): string[] {
  const { getCACertificates } = tls as unknown as { getCACertificates?: (type?: string) => string[] };
  return getCACertificates ? getCACertificates('default') : [...tls.rootCertificates];
}

/**
 * A `fetch` that trusts more certificate authorities, or identifies itself
 * with a client certificate. The client certificate is offered to the given
 * hosts only: another server that a request or redirect leads to could
 * otherwise ask for it and learn who you are. Certificates are always checked.
 */
export async function createTlsFetch(options: TlsOptions): Promise<typeof fetch> {
  const { cert, key, pfx, passphrase } = options;
  const extra = options.ca ?? [];
  if (extra.some((pem) => !pem.includes('-----BEGIN CERTIFICATE-----'))) throw new Error('the CA file is not a PEM certificate (it has no "BEGIN CERTIFICATE" line)');
  const identity = cert || pfx ? { cert, key: key ?? cert, pfx: pfx && Buffer.from(pfx), passphrase } : undefined;
  if (key && !cert) throw new Error('a key needs its certificate too');
  const origins = new Set((options.hosts ?? []).map(httpsOrigin));
  if (identity && !origins.size) throw new Error('say which host may get the client certificate');
  try {
    tls.createSecureContext({ ca: extra.length ? extra : undefined, ...identity });
  } catch (err) {
    const { message, code } = err as NodeJS.ErrnoException;
    const reason = /mac verify|bad decrypt|bad password|passphrase|interrupted or cancelled/i.test(message) ? 'the passphrase is missing or wrong'
      : /unsupported/i.test(message) ? 'its encryption is too old for OpenSSL 3. Export it again, or convert it to PEM'
      : /no start line|NO_START_LINE/i.test(`${message} ${code}`) ? 'it is not a PEM certificate with its key'
      : message;
    throw new Error(`can't use the certificate: ${reason}`);
  }

  // Node's own fetch can't take certificates, so this is the same library as a package.
  const undici = await import('undici');
  const ca = extra.length ? [...defaultCAs(), ...extra] : undefined;
  const dispatcher = new undici.Agent({
    // Called once per origin, also for the ones that redirects lead to.
    factory: (origin, opts) =>
      new undici.Pool(origin, { ...(opts as object), connect: { ca, ...(origins.has(new URL(origin).origin) ? identity : {}) } }),
  });

  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const request = input instanceof Request ? new Request(input, init) : undefined;
    let body: BodyInit | null | undefined = request ? request.body : init.body;
    const headers = new Headers(request ? request.headers : init.headers);
    if (body instanceof FormData) {
      // The package doesn't know Node's FormData: let Node encode it.
      const encoded = new Response(body);
      headers.set('content-type', encoded.headers.get('content-type')!);
      body = encoded.body;
    }
    return undici.fetch(request?.url ?? String(input), {
      method: request?.method ?? init.method,
      headers: [...headers] as [string, string][],
      body: body as never,
      redirect: request?.redirect ?? init.redirect,
      signal: (request?.signal ?? init.signal) as never,
      ...(body instanceof ReadableStream ? { duplex: 'half' as const } : {}),
      dispatcher,
    });
  }) as unknown as typeof fetch;
}

export interface TlsFiles {
  cacert?: string[];
  cert?: string;
  key?: string;
  certHost?: string[];
}

/** The passphrase of a client certificate's key is read from here: options are visible to other users in the process list. */
export const PASSPHRASE_VARIABLE = 'API_DEBUGGER_KEY_PASSPHRASE';

/** Reads the files named by `--cacert`, `--cert` and `--key`. Undefined when there are none. */
export async function loadTlsFetch({ cacert, cert, key, certHost }: TlsFiles): Promise<typeof fetch | undefined> {
  const hosts = certHost?.flatMap((h) => h.split(',')).map((h) => h.trim()).filter(Boolean);
  if (!cacert?.length && !cert && !key) {
    if (hosts?.length) throw new Error('--cert-host needs --cert');
    return undefined;
  }
  if (key && !cert) throw new Error('--key needs --cert');
  if (cert && !hosts?.length) throw new Error('--cert needs --cert-host, the host that may get your certificate, e.g. --cert-host api.example.com');
  const read = async (file: string) => {
    try {
      return await fs.readFile(file);
    } catch (err) {
      throw new Error(`can't read ${file}: ${(err as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (err as Error).message}`);
    }
  };
  const isPfx = cert !== undefined && /\.(p12|pfx)$/i.test(cert);
  return createTlsFetch({
    ca: await Promise.all((cacert ?? []).map(async (f) => (await read(f)).toString('utf8'))),
    ...(cert ? (isPfx ? { pfx: await read(cert) } : { cert: (await read(cert)).toString('utf8') }) : {}),
    ...(key ? { key: (await read(key)).toString('utf8') } : {}),
    passphrase: process.env[PASSPHRASE_VARIABLE],
    hosts,
  });
}

/** What to try when a server's certificate was refused. */
export const certificateHint = (error: string): string | undefined =>
  /self[- ]signed certificate|unable to (?:verify the first|get (?:local )?issuer) certificate/i.test(error)
    ? "the server's certificate comes from an authority this computer doesn't know. If it's your company's, add it with --cacert <file>"
    : undefined;
