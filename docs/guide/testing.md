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

## Wait and retry

Some things take a while: a job that runs, an order that ships. The **Retry** field sends a request again until it passes:

```json
{
  "name": "Wait for the report",
  "method": "GET",
  "url": "{{base}}/reports/{{id}}",
  "retry": "10 every 2s",
  "checks": ["json.state == \"done\""]
}
```

This sends it at most 10 times, 2 seconds apart (`ms`, `s` and `m` work, and without `every` it's one second). It passes as soon as all checks do. The TUI does the same, and <kbd>Esc</kbd> stops it.

For a flaky server, use `--retry` instead, for all requests:

```bash
api-debugger run users-api --retry 3
```

That only repeats a request when the server can't be reached, or answers with 408, 429, 502, 503 or 504. It waits 1, 2, 4… seconds, or as long as the server's `Retry-After` header asks (at most a minute). `POST` and `PATCH` are never repeated this way, because they could do something twice. Give such a request its own `retry` if that's fine.

## Run with a data file

```bash
api-debugger run users-api --data users.csv
```

```
user,password,role
ada,secret-1,admin
bob,secret-2,guest
```

The whole collection, folder or request runs once per row, and the columns are variables: <code v-pre>{{user}}</code>, <code v-pre>{{role}}</code>. They win over the environment's variables, and work in checks too.

- The first line of a CSV file holds the names. Commas, semicolons and tabs work as separators. A JSON file holds a list of objects.
- Every row starts afresh, without the cookies and saved values of the one before.
- Columns that look secret by name, such as `password`, are masked in the output.
- [Permissions](#permissions) are checked for all rows before anything is sent.

## Compare two runs

Save the responses of both runs, then compare them:

```bash
api-debugger run users-api --env staging -o staging.json
api-debugger run users-api --env production -o production.json
api-debugger diff staging.json production.json --ignore json.updatedAt
```

```
= GET https://api.example.com/health
≠ GET https://api.example.com/users/1
    ~ json.role: "guest" → "admin"
    + json.team: "core"
1 of 2 different
```

It compares the status and the body, and with `--headers` the response headers. `--ignore` leaves out what always changes, such as `json.updatedAt`, `json.items[*].id` or `header.etag`, and can be repeated. It exits with `0` when nothing differs, `1` when something does, and `2` on errors.

`-o` adds to a file that exists, so use new files for each comparison. Masked values can't be compared.

In the TUI, [mark a response](./tui#compare) to compare others with it.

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
- The limit includes [values saved](#use-a-response-in-the-next-request) from the responses to those requests, such as a session token from a login, and the cookies they set. If the login and the API are on different hosts, allow both. The same goes for [OAuth 2](./collections#oauth-2).
- `--allow-env API_TOKEN`, without a host, allows every host in the collection. Only use it for collections that nobody else can change.

## Options

| Option | Description |
| --- | --- |
| `-e, --env <name>` | [Environment](./collections#environments) to use |
| `--allow-env <names>` | Environment variables the requests may send, as `NAME@host`, or `NAME` for any host |
| `--allow-upload` | Allow file uploads from the current folder |
| `--no-cookies` | Don't keep [cookies](./collections#cookies) between the requests |
| `--data <file>` | Run once per row of a [CSV or JSON file](#run-with-a-data-file) |
| `--retry <times>` | [Send again](#wait-and-retry) when the server is unreachable or overloaded |
| `--junit <file>` | Write a [JUnit XML report](#in-ci) |
| `--cacert`, `--cert`, `--key`, `--cert-host` | [Certificates](./cli#certificates) |
| `--bail` | Stop after the first failure |
| `-t, --timeout <ms>` | Abort each request after this long (default 30000) |
| `-o, --output <file>` | Append the exchanges to a JSON log file, or a [HAR file](./collections#har) with a name ending in `.har` (redacted unless `--no-redact`) |
| `--dir <path>` | Data directory (default: `.api-debugger` in the current folder if it exists, otherwise `~/.api-debugger`) |

## In CI

```yaml
- run: npx api-debugger run users-api --env staging --allow-env API_TOKEN@staging.example.com
  env:
    API_TOKEN: ${{ secrets.API_TOKEN }}
```

Commands for the CI system in a name or a response, such as `##vso[…]` or `::add-mask::`, are printed with a space in them (`# #vso[…]`), so a server can't run them. This doesn't apply to `--raw`, which prints a response unchanged.

With `--junit report.xml`, GitLab, Jenkins and others can show each request as a test. For GitLab:

```yaml
api-tests:
  script: npx api-debugger run users-api --junit report.xml
  artifacts:
    when: always
    reports:
      junit: report.xml
```

The report holds the names of the requests and why they failed, with secrets masked. It isn't written when a run stops because of missing permissions.

Requests run one after another and stop on nothing by default, so you see every failure at once. Nothing is written to `history.json`.
