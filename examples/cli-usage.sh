#!/bin/bash

api-debugger get https://api.github.com/users/octocat

api-debugger get https://api.github.com/repos/octocat/Hello-World \
  -H "Accept: application/vnd.github.v3+json" \
  -v

api-debugger post https://api.example.com/login \
  -H "content-type: application/json" \
  -H "x-api-key: secret-key" \
  -d '{"email":"user@example.com","password":"secret123"}' \
  -v \
  -o request-log.json

api-debugger post https://api.example.com/login \
  -H "content-type: application/json" \
  -d '{"email":"user@example.com","password":"secret123"}' \
  --no-redact