# Security policy

## Supported versions

Security fixes go into the latest major version (currently 3.x). Please upgrade before reporting.

## Reporting a vulnerability

Please report security problems **privately** through [GitHub's security advisories](https://github.com/FarahmandM/api-debugger/security/advisories/new), not in a public issue.

Useful things to include:

- what you found, and what an attacker could do with it
- steps or a small example to reproduce it
- the version of api-debugger and Node.js

Examples of what counts: a secret that isn't masked, a way to make the middleware crash or slow down the app it runs in, or data from a server or client that can control your terminal.

## How API Debugger protects your data

See [Secret redaction → Storage and security](https://api-debugger.js.org/guide/redaction#storage-and-security).
