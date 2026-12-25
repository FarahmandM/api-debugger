# Run & test collections

`api-debugger run` sends the saved requests of a collection in order, checks the responses, and exits with `0` or `1`. That makes a collection an API test you can run in CI.

```bash
api-debugger run users-api                 # a collection, by id or name
api-debugger run users-api/Users           # one folder
api-debugger run users-api/Login           # one request
api-debugger run users-api --env staging   # with an environment
```

```
Users API (staging)
  ✓ POST Login  200  84ms
  ✗ GET Profile  200  31ms
      json.role == "admin": got "guest"
1 passed, 1 failed (118ms)
```

A request passes when all its checks pass. Without a check on `status`, a status of 400 or above fails too.

## Checks

Write them in the editor's **Checks** field (<kbd>F4</kbd>), one per line, or in the collection file:

```json
"checks": ["status == 200", "json.items.length > 0", "duration < 500"]
```

| Value | Is |
| --- | --- |
| `status` | The status code |
| `duration` | Milliseconds until the response was complete |
| `header.<name>` | A response header, e.g. `header.content-type` |
| `body` | The whole body as text |
| `json.<path>` | A value in a JSON body, e.g. `json.items[0].id` or `json["odd name"]` |

| Operator | |
| --- | --- |
| `==` `!=` | Equal or not. The right side is read as JSON when it can be, so `5` is a number and `"5"` a text |
| `<` `<=` `>` `>=` | Compare numbers |
| `contains`, `not contains` | Part of a text, or an item in a list |
| `exists`, `not exists` | Whether it's there. `null` counts as there |

<code v-pre>{{variables}}</code> work on the right side. The TUI runs the checks too, and shows the results in the Response tab.

Checks are text, never code: a collection from someone else can't run anything on your machine.

## Use a response in the next request

The **Save** field keeps values from the response as variables:

```json
{
  "name": "Login",
  "method": "POST",
  "url": "{{base}}/login",
  "save": { "token": "json.access_token" }
}
```

Later requests can then use <code v-pre>Authorization: Bearer {{token}}</code>. The left side is the variable's name, and the right side uses the same values as checks. If the value isn't in the response, the request fails.

Saved values are kept in memory only, until the run ends, or in the TUI until you quit or switch the environment. Values that look secret by name (such as `token`) are masked wherever they show up.

## Permissions

The TUI asks before a request sends environment variables or uploads files. `run` can't ask, so it stops **before sending anything** and tells you what to allow:

```
error: Nothing was sent:
  environment variable API_TOKEN would be sent to https://api.example.com
  if you trust this host, allow it with --allow-env API_TOKEN@https://api.example.com
```

- `--allow-env API_TOKEN@api.example.com` lets the requests send this variable, to this host only. See [below](#limit-a-variable-to-a-host).
- `--allow-upload` lets them upload files from the current folder. Files outside it, and hidden ones such as `.env`, are always refused.

A request that sends either is not sent if a response changed its host or file, and doesn't follow a redirect to another origin.

### Limit a variable to a host

```bash
api-debugger run users-api --allow-env API_TOKEN@api.example.com
```

If someone changes the collection to send the variable anywhere else, the run stops before anything is sent. That matters most in CI, where nobody is watching.

- A host without `https://` means https. For http, write it out: `API_TOKEN@http://localhost:3000`. Another port is another host.
- For several hosts or variables, use commas or repeat the option: `--allow-env API_TOKEN@api.example.com,API_TOKEN@files.example.com`.
- The limit includes [values saved](#use-a-response-in-the-next-request) from the responses to those requests, such as a session token from a login. If the login and the API are on different hosts, allow both. The same goes for [OAuth 2](./collections#oauth-2).
- `--allow-env API_TOKEN`, without a host, allows every host in the collection. Only use it for collections that nobody else can change.

## Options

| Option | Description |
| --- | --- |
| `-e, --env <name>` | [Environment](./collections#environments) to use |
| `--allow-env <names>` | Environment variables the requests may send, as `NAME@host`, or `NAME` for any host |
| `--allow-upload` | Allow file uploads from the current folder |
| `--no-cookies` | Don't keep [cookies](./collections#cookies) between the requests |
| `--bail` | Stop after the first failure |
| `-t, --timeout <ms>` | Abort each request after this long (default 30000) |
| `-o, --output <file>` | Append the exchanges to a JSON log file (redacted unless `--no-redact`) |
| `--dir <path>` | Data directory (default `.api-debugger`) |

## In CI

```yaml
- run: npx api-debugger run users-api --env staging --allow-env API_TOKEN@staging.example.com
  env:
    API_TOKEN: ${{ secrets.API_TOKEN }}
```

Requests run one after another and stop on nothing by default, so you see every failure at once. Nothing is written to `history.json`.
