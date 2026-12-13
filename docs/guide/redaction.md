# Secret redaction

API Debugger masks secrets **before** they are printed, shown in the TUI or written to a log file. Masked values are replaced with `[REDACTED]`. Requests themselves are never changed: the server always receives the real values.

Redaction is on by default everywhere:

| Where | Switch it off with |
| --- | --- |
| CLI | `--no-redact` |
| TUI | <kbd>F9</kbd> while running, or start with `api-debugger --no-redact` |
| Middleware | `redact: false` |
| Library | Don't call `redactLog`. `executeRequest` returns raw data |

## What is masked

Names are compared without case and without `-`, `_` or spaces, so `X-Api-Key`, `x_api_key`, `xApiKey` and `XAPIKEY` are all the same name.

### Headers

`authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, `api-key`, `x-auth-token`, `auth-token`, `access-token`, `refresh-token`, `id-token`, `x-csrf-token`, `csrf-token`, `x-xsrf-token`, `xsrf-token`, `x-amz-security-token`, `x-session-token`, `session-token`, plus any header matching the name patterns below.

### Body fields and query parameters

`password`, `passwd`, `pwd`, `secret`, `token`, `api_key`, `apikey`, `access_token`, `refresh_token`, `id_token`, `auth`, `authorization`, `cookie`, `credit_card`, `card_number`, `cvv`, `ssn`, `private_key`, `client_secret`, `sessionid`.

### Name patterns

Any header, field or query parameter whose name

- **ends with** `password`, `passwd`, `secret`, `token`, `apikey`, `privatekey`, `creditcard` or `cardnumber` (e.g. `db_password`, `clientSecret`, `csrfToken`, `stripeApiKey`), or
- **starts with** `password` (e.g. `password_confirmation`).

Matching by ending keeps ordinary fields visible. `max_tokens`, `token_type`, `tokens_used`, `author` and `authority` are **not** masked.

## Where it looks

| Location | Example |
| --- | --- |
| Headers | `Authorization: [REDACTED]` |
| JSON bodies, at any depth, including arrays | `{"user":{"password":"[REDACTED]"}}` |
| JSON sent as a string | `'{"token":"[REDACTED]"}'` |
| Form bodies (`a=1&b=2`) | `user=ada&password=%5BREDACTED%5D` |
| URL query strings | `/search?q=x&api_key=%5BREDACTED%5D` |

In form bodies and URLs the placeholder is URL-encoded (`%5BREDACTED%5D`), so the result is still a valid URL.

Masking never changes the value you pass in: it returns a copy. Circular objects are handled and shown as `[Circular]`.

## Limits

Redaction works on names, not values. A secret inside a free-text field (`"note": "my password is hunter2"`), in a URL path (`/reset/3f9c…`) or in an unknown header name won't be caught. For custom rules, pass your own `logger` to the [middleware](/middleware/) and adjust the log there, or use `transformLog` on Fastify.

## Using it directly

```ts
import { redactHeaders, redactBody, redactUrl, redactLog, isSensitiveField } from 'api-debugger';

redactHeaders({ Authorization: 'Bearer x', Accept: '*/*' });
// { Authorization: '[REDACTED]', Accept: '*/*' }

redactBody({ user: { email: 'a@b.c', apiKey: 'k' }, max_tokens: 100 });
// { user: { email: 'a@b.c', apiKey: '[REDACTED]' }, max_tokens: 100 }

redactUrl('https://x.io/?page=2&access_token=abc');
// 'https://x.io/?page=2&access_token=%5BREDACTED%5D'

isSensitiveField('clientSecret'); // true
```

See the [library API](/reference/api#redaction) for every function.
