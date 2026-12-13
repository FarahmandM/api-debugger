#!/bin/bash
# One-off requests with api-debugger. Secrets are masked in the output unless --no-redact is given.

# Simple GET
api-debugger get https://api.github.com/users/octocat

# Show headers and bodies
api-debugger get https://api.github.com/repos/octocat/Hello-World \
  -H "Accept: application/vnd.github.v3+json" \
  -v

# POST JSON (content-type is set automatically) and append the exchange to a log file
api-debugger post https://httpbin.org/post \
  -H "x-api-key: secret-key" \
  -d '{"email":"user@example.com","password":"secret123"}' \
  -v \
  -o request-log.json

# Read the body from a file or from stdin
api-debugger put https://httpbin.org/put -d @payload.json
echo '{"name":"from stdin"}' | api-debugger patch https://httpbin.org/patch -d @-

# Pipe only the response body into jq
api-debugger get https://api.github.com/users/octocat --raw | jq .login

# Fail in scripts/CI when the status is >= 400 (exit code 22)
api-debugger get https://httpbin.org/status/404 --fail || echo "request failed"

# Any method, with a timeout
api-debugger request PURGE https://example.com/cache -t 5000

# Show secrets (careful!)
api-debugger post https://httpbin.org/post \
  -d '{"email":"user@example.com","password":"secret123"}' \
  -v --no-redact

# Open the interactive TUI on the bundled example collection
api-debugger --dir examples/.api-debugger
