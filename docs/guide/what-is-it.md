# What is API Debugger?

API Debugger is a set of tools for seeing exactly what goes over the wire when you work with HTTP APIs, with secrets kept out of view. One npm package gives you three ways to use it:

| | Use it when you want to… |
| --- | --- |
| **[Interactive TUI](./tui)** | Explore an API: keep requests in collections, send them, read responses side by side. |
| **[Command line](./cli)** | Check one endpoint quickly, script a call, or fail a CI job on an HTTP error. |
| **[Middleware](/middleware/)** | Log the traffic your own Express or Fastify server handles, or the calls your Axios client makes. |

All three share the same core: the same request runner, the same [log format](/reference/log-format) and the same [redaction rules](./redaction).

![The TUI with a collection tree on the left and a response on the right](/tui-response.svg)

## Why another API client?

- **It lives in the terminal.** It works over SSH, inside containers and on CI machines, with nothing to install but Node.js.
- **Secrets are masked by default.** Screen-sharing a debugging session or pasting a log into an issue won't leak a token. You can [show them](./redaction#turning-it-off) when you need to.
- **Your data stays yours.** Collections are [plain JSON files](./collections) in your project. Review them in pull requests, commit them, or generate them with a script.
- **The same tool runs in production.** The [middleware](/middleware/) gives you the same readable, redacted logs from a running server.

## Requirements

- Node.js **22.12** or newer
- Any terminal with colour support for the TUI. Function keys are optional: digits work too.
