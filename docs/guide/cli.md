# Command line

Send one request and print the result, like `curl` but readable and with secrets masked.

```bash
api-debugger <method> <url> [options]
```

## Commands

| Command | |
| --- | --- |
| `get <url>` | `GET` |
| `post <url>` | `POST` |
| `put <url>` | `PUT` |
| `patch <url>` | `PATCH` |
| `delete <url>` | `DELETE` |
| `head <url>` | `HEAD` |
| `options <url>` | `OPTIONS` |
| `run <collection>` | [Send saved requests and check the responses](./testing) |
| `import <file>` | Import an [OpenAPI description](./collections#import-from-openapi), or a [Postman collection or environment](./collections#import-from-postman) |
| `request <method> <url>` | Any other method, e.g. `request PURGE https://…` |

Without a scheme, `http://` is assumed: `api-debugger get localhost:3000/health` works.

## Options

| Option | Description |
| --- | --- |
| `-H, --header "Name: value"` | Add a header. Repeat for more |
| `-d, --data <body>` | Request body. `@file` reads a file, `@-` reads stdin |
| `-F, --form <field>` | Form field `name=value`, or `name=@file` to upload a file. Repeat for more |
| `-e, --env <name>` | [Environment](./collections#environments) to use |
| `-v, --verbose` | Show request and response headers and bodies |
| `-o, --output <file>` | Append the exchange to a JSON log file (redacted unless `--no-redact`) |
| `--no-redact` | Show secrets instead of masking them |
| `-t, --timeout <ms>` | Abort after this many milliseconds |
| `--raw` | Print only the response body. On a terminal, control characters are shown as text; piped, the bytes are exact |
| `--fail` | Exit with code `22` when the status is 400 or above |
| `--max-body <bytes>` | Largest response body to read (default 10 MB). With `--raw`, a bigger body is an error |
| `--dir <path>` | Where `environment.json` lives, for <code v-pre>{{variables}}</code> (default `.api-debugger`) |
| `-h, --help` | Help for the command |

Placeholders work in `-d @file` and `-d @-` bodies too. When environment variables are sent to a host that came from a <code v-pre>{{variable}}</code>, or their placeholders came from a file, the CLI prints a `note:` on stderr naming them and the destination, so a file or `environment.json` from someone else can't send them quietly.

A request that sends environment variables or uploads files doesn't follow a redirect to another origin (including `http://` to `https://`): you get the 3xx response and a note, so use the final URL.

When you send a body without a `Content-Type` header, it is set for you: `application/json` if the body parses as a JSON object or array, otherwise `text/plain;charset=UTF-8`.

## Examples

```bash
# Headers and body
api-debugger post https://httpbin.org/post \
  -H "x-api-key: secret-key" \
  -d '{"email":"ada@example.com","password":"hunter2"}' \
  -v

# Body from a file, or from another command
api-debugger put https://httpbin.org/put -d @payload.json
echo '{"name":"Ada"}' | api-debugger patch https://httpbin.org/patch -d @-

# Upload a file
api-debugger post https://httpbin.org/post -F title=Me -F avatar=@./me.png

# Pipe the response body
api-debugger get https://api.github.com/users/octocat --raw | jq .login

# Keep a log of what you sent
api-debugger get https://api.example.com/me -H "Authorization: Bearer $TOKEN" -o requests.json

# Variables from .api-debugger/environment.json and the shell
api-debugger get "{{base}}/users" -H "Authorization: Bearer {{\$env.API_TOKEN}}"
```

## Output

```
POST https://httpbin.org/post
→ Headers:
  x-api-key: [REDACTED]
  content-type: application/json
→ Body:
{
  "email": "ada@example.com",
  "password": "[REDACTED]"
}

← 200 OK
← Headers:
  content-type: application/json
  …
← Body:
{ … }
Duration: 412ms
```

Status lines are coloured: green for 2xx, blue for 3xx, yellow for 4xx, red for 5xx and network errors. Colours are turned off automatically when the output is not a terminal. Set `NO_COLOR=1` or `FORCE_COLOR=1` to override.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | A response was received (any status, unless `--fail`) |
| `1` | Network error, timeout, invalid URL, header or option, or the `-o` file couldn't be written |
| `22` | HTTP status ≥ 400 with `--fail` (the same code curl uses) |

```bash
# In CI: fail the job when the health check fails
api-debugger get "$APP_URL/health" --fail --timeout 5000
```
