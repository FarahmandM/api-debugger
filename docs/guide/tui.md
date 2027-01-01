# Interactive TUI

Run `api-debugger` with no command to open the full-screen interface:

```bash
api-debugger
```

```bash
api-debugger --dir path/to/data      # use another data directory
api-debugger --no-redact             # start with secrets visible
```

![The TUI](/tui-response.svg)

The screen has four parts:

- **Title bar:** the data directory, and whether secrets are masked.
- **Collections** (left): your collections, each holding saved requests, followed by **History**, every request sent from the TUI.
- **Inspector** (right): the selected request and its last response, in three tabs.
- **Status line and key bar:** messages and the function keys, Norton/Midnight Commander style.

The active pane has a double cyan border. **Tab** switches panes.

## Keys

| Key | Action |
| --- | --- |
| <kbd>Tab</kbd> | Switch between Collections and Inspector |
| <kbd>↑</kbd> <kbd>↓</kbd> or <kbd>j</kbd> <kbd>k</kbd> | Move the cursor (left pane) or scroll (right pane) |
| <kbd>PgUp</kbd> <kbd>PgDn</kbd> <kbd>Home</kbd> <kbd>End</kbd> | Jump |
| <kbd>Enter</kbd> or <kbd>→</kbd> | Expand or collapse a folder, open a request, or cycle Inspector tabs |
| <kbd>←</kbd> | Collapse, jump to the parent folder, or go back to the tree |
| <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>F</kbd> | [Search](#search) the pane you're in |
| <kbd>F1</kbd> <kbd>?</kbd> | Help |
| <kbd>F2</kbd> <kbd>s</kbd> | Send the selected request, or re-send a history entry |
| <kbd>F3</kbd> <kbd>v</kbd> | Cycle Inspector tabs: Request → Response → Headers (→ Diff) |
| <kbd>m</kbd> | Mark the response, to [compare others with it](#compare) |
| <kbd>F4</kbd> <kbd>e</kbd> | Edit the request (on a history entry: save it to a collection) |
| <kbd>F5</kbd> <kbd>c</kbd> | [Copy the request as a cURL command](#curl) |
| <kbd>F6</kbd> <kbd>i</kbd> | [Import a cURL command](#curl) |
| <kbd>F7</kbd> <kbd>n</kbd> | New request |
| <kbd>F8</kbd> <kbd>d</kbd> <kbd>Del</kbd> | Delete the request, collection or history entry |
| <kbd>F9</kbd> <kbd>r</kbd> | Show or mask secrets |
| <kbd>E</kbd> | Switch [environment](./collections#environments) |
| <kbd>K</kbd> | Clear the [cookies](./collections#cookies) that responses set, and OAuth tokens |
| <kbd>q</kbd> <kbd>Q</kbd> <kbd>F10</kbd> <kbd>Ctrl</kbd>+<kbd>C</kbd> | Quit. Many terminals, such as Ptyxis and GNOME Terminal, open their own menu with <kbd>F10</kbd>: use <kbd>q</kbd> there |

::: tip No function keys?
Some terminals, laptops and tmux setups capture F-keys. The digits work instead, like in Midnight Commander: <kbd>1</kbd> is Help, <kbd>2</kbd> is Send, through to <kbd>0</kbd> for Quit. So do the letter shortcuts in the table.
:::

## The Inspector

| Tab | Shows |
| --- | --- |
| **Request** | The saved headers and body, with <code v-pre>{{variables}}</code> as written |
| **Response** | Status, duration, time, and the body (pretty-printed JSON or text) |
| **Headers** | The response headers, then the headers that were actually sent (after variables were filled in) |

![Response headers with a masked cookie](/tui-headers.svg)

A counter such as `1-24/80` appears next to the tabs when the content is longer than the pane. Focus the Inspector with **Tab** and scroll with the arrows or <kbd>PgUp</kbd>/<kbd>PgDn</kbd>.

<kbd>Esc</kbd> cancels a request while it is being sent.

## Compare responses {#compare}

1. Select a request you've sent, or a history entry, and press <kbd>m</kbd> to mark its response.
2. Send it again, or select another one.
3. Press <kbd>F3</kbd> until the **Diff** tab shows. It lists what was added (`+`), removed (`-`) and changed (`~`) in the status, headers and body.

<kbd>m</kbd> in the Diff tab removes the mark. Masked values can't be compared: press <kbd>F9</kbd> to include them for responses you've received since you started (history is always stored masked).

## Search

<kbd>/</kbd> (or <kbd>Ctrl</kbd>+<kbd>F</kbd>) searches the active pane as you type. Case doesn't matter. <kbd>Enter</kbd> keeps the search and <kbd>Esc</kbd> clears it.

- **Collections:** shows only the requests and history entries that match. It looks at the collection name, request name, method, URL and, in history, the status. With several words, all of them must match: `post users` or `500 orders`.
- **Inspector:** marks the text in the current tab and jumps to the first match. <kbd>n</kbd> and <kbd>N</kbd> go to the next and previous match (<kbd>F7</kbd> still creates a request). The search stays on when you switch tabs or select another request.

While masking is on, masked values can't be found.

## Copy and import cURL {#curl}

**F5** copies the selected request (or history entry) as a `curl` command for bash, zsh and similar shells:

```bash
curl 'https://api.example.com/users' \
  -H 'authorization: Bearer '"$API_TOKEN" \
  -H 'content-type: application/json' \
  --data-raw '{"name":"Ada"}'
```

- <code v-pre>{{variables}}</code> from `environment.json` are filled in. <code v-pre>{{$env.NAME}}</code> becomes `"$NAME"`, so the command works in your shell without containing the value.
- While masking is on, other secrets are copied as `[REDACTED]`, so the command is safe to share. Press <kbd>F9</kbd> first to include them.
- It uses your system's clipboard program (`pbcopy`, `clip`, `wl-copy`, `xclip` or `xsel`). Over SSH, or without one, it asks the terminal to copy (OSC 52), which not every terminal supports.

**F6** opens a box to paste a `curl` command into, such as one from API documentation or your browser's *Copy as cURL* (bash or cmd). <kbd>F2</kbd> then opens it in the editor, where you check it before saving. Nothing is run or sent, and no file is read.

- Shell variables like `$TOKEN` become <code v-pre>{{$env.TOKEN}}</code>.
- Anything that can't be taken over, such as `-k`, a proxy or a body from a file (`-d @file`), is named in the status line. Forms with file uploads (`-F`) work; `-T` is refused.

## Editing requests

**F4** opens the editor for the selected request, and **F7** opens it for a new one.

![The request editor](/tui-editor.svg)

| Field | Notes |
| --- | --- |
| Collection | Type an existing collection's name to move the request, or a new name to create a collection |
| Folder | Optional [folder](./collections#folders), e.g. `Users/Admin` |
| Name | Shown in the tree |
| Method | Type it, or press <kbd>←</kbd>/<kbd>→</kbd> to cycle through `GET POST PUT PATCH DELETE HEAD OPTIONS` |
| URL | `http://` is added when there is no scheme. <code v-pre>{{variables}}</code> are filled in when sending |
| Headers | One `Name: value` per line |
| Body | Any text, usually JSON. Not sent with `GET` or `HEAD` |
| Auth | [Authorization](./collections#authorization), e.g. <code v-pre>bearer {{token}}</code> |
| Form | [Form fields and file uploads](./collections#forms-and-file-uploads), one per line, instead of a body |
| Checks | [What the response must be like](./testing#checks), one per line |
| Save | [Response values to keep as variables](./testing#use-a-response-in-the-next-request), e.g. `token = json.access_token` |
| Retry | [Send it again until it passes](./testing#wait-and-retry), e.g. `10 every 2s` |

In the editor:

| Key | Action |
| --- | --- |
| <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> | Next / previous field |
| <kbd>↑</kbd> <kbd>↓</kbd> | Previous / next field (in Headers and Body: previous / next line) |
| <kbd>Enter</kbd> | Next field (in Headers and Body: new line) |
| <kbd>Home</kbd> <kbd>End</kbd>, <kbd>Ctrl</kbd>+<kbd>A</kbd> <kbd>Ctrl</kbd>+<kbd>E</kbd> | Start / end of the line |
| <kbd>Ctrl</kbd>+<kbd>U</kbd> / <kbd>Ctrl</kbd>+<kbd>K</kbd> / <kbd>Ctrl</kbd>+<kbd>W</kbd> | Delete to start of line / to end of line / the previous word |
| <kbd>F2</kbd> or <kbd>Ctrl</kbd>+<kbd>S</kbd> | Save |
| <kbd>Esc</kbd> | Cancel |

Pasting works too.

## History

Every request sent from the TUI is added to **History**, newest first, and saved to `history.json` in the data directory. The last 200 are kept.

- **F2** on a history entry sends it again.
- **F4** turns it into a saved request.
- **F8** removes one entry. On the *History* heading, it clears them all.

::: warning History is stored redacted
Secrets are masked before history is written to disk, even while <kbd>F9</kbd> shows them on screen. Bodies over 256 KB are replaced with a placeholder. The file is readable by your user only. An entry whose URL, headers or body contains `[REDACTED]` can't be re-sent as it is, since the server would receive the placeholder. The same goes for an entry whose body was trimmed (`[BODY TOO LARGE - …]`) or cut off (`[TOO DEEP]`). Press **F4** to save it to a collection, put the real value back (preferably as <code v-pre>{{$env.NAME}}</code>), and send it from there.
:::

## Environment variables

Before sending a request that uses <code v-pre>{{$env.NAME}}</code>, the TUI asks, for example *Send environment variable API_TOKEN to https://api.example.com? [y/N]*. This protects you from collections you didn't write, such as ones in a cloned repository, quietly sending your secrets elsewhere. Press <kbd>y</kbd> to send. The answer is remembered until you quit, for that request, origin and values; a change to any of them asks again.

Values [saved](./testing#use-a-response-in-the-next-request) from the response to such a request, like a session token, are treated the same way: they go back to the host they came from, and you're asked before another host gets them.

Text pasted into the main screen or a question does nothing, so it can't send, delete or approve something by accident. Pasting works in the editor, the search and the import field.

Such a request doesn't follow a redirect to another origin (you see the 3xx response and a note instead), and the values are masked on screen and in history wherever they appear.

In every question, only <kbd>y</kbd> means yes. <kbd>Enter</kbd>, <kbd>n</kbd> and <kbd>Esc</kbd> mean no.

## Secrets on screen

**F9** switches masking on and off for the session, and the title bar shows the current state. Masking only changes what you see: requests always go out with the real values. While masking is on, every view masks secrets: the Inspector tabs, the history list, and the status bar (including *Sending …* and error messages). The exception is the editor (**F4**): it shows a saved request exactly as it is stored, so you can edit it. Placeholders appear as <code v-pre>{{$env.NAME}}</code>, never their values, but a token typed directly into a collection is visible there. That's one more reason to keep tokens in environment variables. See [Secret redaction](./redaction) for the rules.
