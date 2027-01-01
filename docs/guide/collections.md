# Collections & variables

Everything the TUI saves lives in one data directory:

- **`~/.api-debugger/`** by default, so your requests are there wherever you start it.
- **`.api-debugger/` in the current folder**, if it exists. Use this for collections that belong to a project and are shared with your team. Create it once:

  ```bash
  mkdir .api-debugger
  ```

- **Any other folder** with `--dir <path>`.

The title bar shows which one is used. Only the current folder is looked at, not the ones above it, so start API Debugger in the project's main folder. The same goes for `run`, `import`, `export` and single requests.

```
.api-debugger/
├── collections/
│   ├── auth.json
│   └── users-api.json   # one file per collection
├── environment.json     # variables for {{name}} placeholders
├── environments/        # one file per environment (optional)
└── history.json         # requests sent from the TUI (redacted, newest 200)
```

## Collections

A collection is a JSON file holding a name and a list of requests:

```json
{
  "name": "Users API",
  "requests": [
    {
      "id": "a1b2c3d4",
      "name": "List users",
      "folder": "Users",
      "method": "GET",
      "url": "{{base}}/users?page=1",
      "headers": { "Accept": "application/json" }
    },
    {
      "id": "e5f6a7b8",
      "name": "Create user",
      "method": "POST",
      "url": "{{base}}/users",
      "headers": {
        "Content-Type": "application/json",
        "Authorization": "Bearer {{$env.API_TOKEN}}"
      },
      "body": "{\n  \"name\": \"Ada\"\n}"
    }
  ]
}
```

- The file name is the collection's id. A new collection called *Users API* is saved as `users-api.json`.
- Files are pretty-printed with a stable key order, so diffs stay small. Commit them, review them in pull requests, or write them by hand or from a script.
- `body` is always text. JSON bodies are stored as a JSON string.
- Optional: [`folder`](#folders), [`auth`](#authorization), [`form`](#forms-and-file-uploads) instead of `body`, and [`checks` and `save`](./testing) for the response.
- A file that can't be read is skipped instead of stopping the TUI from starting.

### Creating and moving requests

In the TUI, **F7** creates a request in the collection under the cursor. In the editor, typing a different collection name moves the request there, and a name that doesn't exist yet creates the collection. **F8** on a collection heading deletes the collection and its file, after asking.

### Folders

Set a request's **Folder** in the editor, such as `Users` or `Users/Admin`. The tree groups requests by it, and a folder exists as long as a request is in it. **F7** on a folder adds a request there, and **F8** deletes the folder with its requests, after asking.

[`api-debugger run users-api/Users`](./testing) sends just that folder.

## Authorization

The editor's **Auth** field adds the right header or parameter when the request is sent:

| Auth | Sends |
| --- | --- |
| <code v-pre>bearer {{token}}</code> | `Authorization: Bearer …` |
| <code v-pre>basic ada:{{password}}</code> | `Authorization: Basic …`, encoded for you |
| <code v-pre>apikey X-Api-Key: {{key}}</code> | The header `X-Api-Key` |
| <code v-pre>apikey ?api_key={{key}}</code> | The query parameter `api_key` |
| <code v-pre>oauth2 {{auth}}/token {{id}}:{{$env.SECRET}}</code> | A token it gets first, see [below](#oauth-2) |
| `none` | Nothing, even if the collection has an `auth` |

To use one for every request, add it to the collection's file. Requests with their own `auth` keep theirs:

```json
{
  "name": "Users API",
  "auth": "bearer {{$env.API_TOKEN}}",
  "requests": []
}
```

A header you write yourself wins over `auth`. Its secret parts are masked wherever they show up, and it's dropped when a redirect leads to another origin. Requests from history or an imported curl command start with `none` in such a collection, because they may go to another host.

### OAuth 2

For APIs that use the *client credentials* grant (an ID and a secret, no user signing in):

```
oauth2 https://auth.example.com/token my-app:{{$env.CLIENT_SECRET}} read write audience=https://api.example.com
```

That's the token URL, `<client id>:<client secret>`, and then, if the server needs them, scopes and an `audience=` or `resource=`. Put values with spaces in a variable.

The token is requested when the first request needs it, sent as `Authorization: Bearer …`, and renewed shortly before it expires or after the API answers with a 401. It's kept in memory only and masked everywhere. <kbd>K</kbd> or switching the environment forgets it.

- The token URL must use https, except on this machine and private networks. Redirects from it aren't followed.
- With an environment variable, you're asked to approve both hosts: the one that gets the secret, and the one that gets the token.
- *Copy as cURL* writes `$ACCESS_TOKEN` in place of the token.

Logging in through the browser isn't supported. Get the token elsewhere and use `bearer` for those APIs.

## Cookies

Cookies that a response sets are sent with later requests, like in a browser: only to the host that set them, and `Secure` ones only over https or to localhost. That's how a login keeps working in the TUI and in [`run`](./testing).

- They are kept in memory only. They're gone when you quit, switch the environment or press <kbd>K</kbd>.
- The Headers tab lists the names of the cookies that were sent. Values of `HttpOnly` cookies are masked everywhere.
- Services where each subdomain belongs to someone else, such as `github.io` or `vercel.app`, can't set a cookie for all of them.
- A `Cookie` header in the request wins over a stored cookie with the same name.
- `--no-cookies` turns this off. One-off CLI requests never keep cookies.

## Variables

Placeholders in a request's URL, headers and body are filled in when the request is sent. That covers the TUI and the CLI's URL, `-H` and `-d` values.

| Placeholder | Replaced with |
| --- | --- |
| <code v-pre>{{name}}</code> | The value of `name` in `environment.json` |
| <code v-pre>{{$env.NAME}}</code> | The shell environment variable `NAME` |

Spaces inside the braces are allowed (<code v-pre>{{ base }}</code>). Unknown placeholders are left as they are, so a typo shows up in the URL instead of silently becoming empty.

### environment.json

A flat object of names and values. Non-string values are turned into strings.

```json
{
  "base": "https://staging.example.com/api",
  "tenant": "acme",
  "pageSize": 50
}
```

::: warning Collections are saved exactly as you type them
Redaction applies to what is shown and logged, not to collections: a token typed into a request is stored in its collection file as plain text. The file is readable by your user only, but collections are meant to be committed and shared, so a literal secret would end up in Git. When you save a request with a secret in a sensitive header, query parameter or JSON field, or a value that looks like a known token, the TUI saves it but warns you.
:::

::: tip Keeping secrets out of files
Put tokens in your shell, a `.env` loader or your CI secrets, and reference them with <code v-pre>{{$env.API_TOKEN}}</code>. The collection can then be committed safely:

```bash
export API_TOKEN=…
api-debugger
```
:::

## Environments

To run the same requests against dev, staging and production, add one file per environment:

```
.api-debugger/
├── environment.json        # shared values
└── environments/
    ├── dev.json            # { "base": "http://localhost:3000" }
    ├── staging.json        # { "base": "https://staging.example.com" }
    └── prod.json
```

The active environment's values are added to `environment.json` and win over it.

- **TUI:** <kbd>E</kbd> (<kbd>Shift</kbd>+<kbd>E</kbd>) switches to the next one, and `api-debugger --env staging` starts with it. The title bar shows which is active, in red when its name starts with `prod` or `live`.
- **CLI:** <code v-pre>api-debugger get "{{base}}/users" --env staging</code>, also for [`run`](./testing).

The TUI starts without an environment unless you pass `--env`. Values [saved from responses](./testing#use-a-response-in-the-next-request) are dropped when you switch, so a staging token doesn't go to production.

## Forms and file uploads

`form` sends a multipart form instead of a `body`, with fields written as in curl's `-F`:

```json
{
  "name": "Upload avatar",
  "method": "POST",
  "url": "{{base}}/avatar",
  "form": ["title=Me", "avatar=@./me.png", "raw=@data.bin;type=text/csv;filename=data.csv"]
}
```

- `name=value` is a text field, and `name=@path` uploads a file. Paths are relative to the folder you start `api-debugger` in.
- The file type is guessed from its extension unless you give `;type=`. `;filename=` changes the name that is sent.
- The TUI asks before it uploads a file, naming the file and the destination.
- History keeps file names, not their content, so a form can't be re-sent from there.

## Import from OpenAPI

```bash
api-debugger import openapi.yaml
```

Reads OpenAPI 3 and Swagger 2, as JSON or YAML. Every operation becomes a request with:

- its required parameters, using the documented example or a variable such as <code v-pre>{{id}}</code>
- a sample body built from the schema
- its first tag as the folder, and the description's authorization
- a [check](./testing#checks) for the documented success status

The server's address is saved as `base` in `environment.json`, or as `<name>_base` when `base` is already used for something else. Variables that still need a value are listed. References to other files are skipped.

## Import from Postman

Export the collection as *Collection v2.1* (v2.0 works too), then:

```bash
api-debugger import Shop.postman_collection.json
api-debugger import Staging.postman_environment.json
```

- Folders, requests, headers, bodies (raw, form, URL-encoded, GraphQL), path variables, and Bearer, Basic and API key authorization are taken over.
- A collection's variables are added to `environment.json` without changing what's there. A Postman environment becomes `environments/<name>.json`.
- Scripts are never run or imported. The common test `pm.response.to.have.status(200)` becomes a [check](./testing#checks).
- Anything left out is listed, and so are requests that hold secrets as plain text.

## HAR files {#har}

HAR is the format browsers save network traffic in. To turn what a web page sends into requests, open the developer tools, choose **Save all as HAR** in the Network tab, then:

```bash
api-debugger import recording.har
```

- Only API requests are imported, without scripts, images and other files. With several hosts, each gets a folder.
- Cookies are left out. Tokens, passwords and other values that look secret by name become variables, such as <code v-pre>{{token}}</code>, and the import lists the ones that need a value. Secrets under other names can't be recognized, so look through the requests before you commit them.

The other way round, browsers and other API clients can open what you sent:

```bash
api-debugger export history.har                 # the TUI's history
api-debugger export run.har --from log.json     # a log file written by -o
api-debugger run users-api -o run.har           # directly
```

Secrets are masked. A recording from a browser is **not** masked, so don't share it as it is.

## What to commit

| File | Commit? |
| --- | --- |
| `collections/*.json` | Yes. That's what they're for |
| `environment.json` | Only if it holds nothing private, such as base URLs |
| `environments/*.json` | The same: only without secrets. Use <code v-pre>{{$env.NAME}}</code> in the requests for those |
| `history.json` | Usually not. It's redacted, but it's personal and changes constantly |

```
.api-debugger/history.json
```
