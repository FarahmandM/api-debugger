# API Debugger

> 🚀 The Midnight Commander of API debugging. A Norton Commander-style TUI and CLI for inspecting HTTP requests, with automatic secret redaction.

[![npm version](https://badge.fury.io/js/api-debugger.svg)](https://badge.fury.io/js/api-debugger)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0-blue.svg)](https://www.typescriptlang.org/)

## Features

- 🎨 **Norton Commander-style TUI** – A beautiful, keyboard-driven Terminal User Interface built with Ink and React Flexbox layouts.
- 🔒 **Automatic Redaction** – Instantly masks sensitive data (passwords, tokens, API keys, cookies) in headers and bodies before they hit your screen.
- ⚡ **Hybrid CLI** – Launch the interactive TUI for complex workflows, or run quick one-off requests like `curl`.
- 🕐 **Detailed Timings** – Track duration and performance metrics for every request.
- 🔌 **Framework Middleware** – Drop-in plugins for Express, Fastify, and Axios.
- 📦 **Local-First** – No cloud, no accounts, no tracking. Collections are saved as plain JSON/YAML files on your disk.
- 🎯 **Offline & Air-gapped** – Works perfectly in containers, SSH sessions, and CI environments.

## Installation

```bash
npm install -g api-debugger

# or use directly via npx
npx api-debugger
```

## Usage

### 1. Interactive TUI (Norton Commander Style)
Simply run the command without arguments to launch the full-screen Terminal UI.

```bash
api-debugger
```

Use `Tab` to switch between the Collection Tree (left pane) and the Inspector (right pane). Use `F-keys` to send requests, edit payloads, and save collections.

### 2. One-off CLI Commands
Need to quickly debug a failing endpoint from your terminal? Use the subcommands.

```bash
# Simple GET
api-debugger get https://api.github.com/users/octocat

# POST with headers and body
api-debugger post https://api.example.com/login \
  -H "content-type: application/json" \
  -H "x-api-key: secret-key" \
  -d '{"email":"user@example.com","password":"secret123"}'
```

## Middleware Integration

Use `api-debugger` as a library in your Node.js servers to intercept and log traffic safely.

### Express
```typescript
import express from 'express';
import { expressDebugger } from 'api-debugger/middleware/express';

const app = express();
app.use(express.json());

app.use(expressDebugger({
  verbose: true,
  logErrorsOnly: false,
  excludePaths: ['/health']
}));

app.listen(3000);
```

### Fastify
```typescript
import fastify from 'fastify';
import { fastifyDebugger } from 'api-debugger/middleware/fastify';

const app = fastify();
app.register(fastifyDebugger, {
  verbose: true,
  logRequestBody: true
});
```

### Axios
```typescript
import axios from 'axios';
import { createDebugAxios } from 'api-debugger/middleware/axios';

const api = createDebugAxios(axios.create(), { verbose: true });
```

## Architecture

`api-debugger` is built with strict separation of concerns:

- **`src/core/`** – Pure TypeScript logic. The HTTP fetcher, redactor, and types. No UI dependencies.
- **`src/tui/`** – The interactive Terminal UI built with **Ink** (React for CLI) and **Zustand** for state management.
- **`src/middleware/`** – Framework-specific adapters that hook into Express, Fastify, and Axios.

## Local-First Storage

Unlike cloud-based API clients, your collections and environments are stored as plain text files in your project directory (similar to Bruno or Insomnia). This means you can commit your API test suites directly to Git.

## License

MIT © Farahmand Moslemi