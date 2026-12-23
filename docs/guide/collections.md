# Collections & variables

Everything the TUI saves lives in one data directory, `.api-debugger/` in the current folder by default. Use `--dir` to choose another.

```
.api-debugger/
├── collections/
│   ├── auth.json
│   └── users-api.json   # one file per collection
├── environment.json     # variables for {{name}} placeholders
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
- A file that can't be read is skipped instead of stopping the TUI from starting.

### Creating and moving requests

In the TUI, **F7** creates a request in the collection under the cursor. In the editor, typing a different collection name moves the request there, and a name that doesn't exist yet creates the collection. **F8** on a collection heading deletes the collection and its file, after asking.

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

### Switching environments

Keep one data directory per environment, sharing the collections with a symlink:

```bash
api-debugger --dir .api-debugger            # local
api-debugger --dir .api-debugger-staging    # staging
```

## What to commit

| File | Commit? |
| --- | --- |
| `collections/*.json` | Yes. That's what they're for |
| `environment.json` | Only if it holds nothing private, such as base URLs |
| `history.json` | Usually not. It's redacted, but it's personal and changes constantly |

```
.api-debugger/history.json
```
