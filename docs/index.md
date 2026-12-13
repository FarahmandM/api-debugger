---
layout: home

hero:
  name: API Debugger
  text: The Midnight Commander of API debugging
  tagline: A keyboard-driven TUI, a curl-like CLI and drop-in middleware for Express, Fastify and Axios, with secrets masked automatically.
  image:
    src: /logo.svg
    alt: API Debugger
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: What is it?
      link: /guide/what-is-it
    - theme: alt
      text: GitHub
      link: https://github.com/FarahmandM/api-debugger

features:
  - icon: 🎨
    title: Norton Commander-style TUI
    details: Two panes, F-keys and no mouse. Browse collections, send requests and read responses without leaving the terminal.
    link: /guide/tui
  - icon: 🔒
    title: Automatic redaction
    details: Passwords, tokens, API keys and cookies are masked in headers, bodies and URLs before they reach your screen or disk.
    link: /guide/redaction
  - icon: ⚡
    title: Hybrid CLI
    details: Fire one-off requests like curl, pipe raw bodies into jq, and fail CI jobs on HTTP errors.
    link: /guide/cli
  - icon: 🔌
    title: Framework middleware
    details: One line to log every request your Express or Fastify server handles, or every call your Axios client makes.
    link: /middleware/
  - icon: 📦
    title: Local-first
    details: No cloud, no accounts, no tracking. Collections are plain JSON files you can commit next to your code.
    link: /guide/collections
  - icon: 🧩
    title: Variables
    details: "{{base}} from environment.json and {{$env.API_TOKEN}} from your shell, so secrets never land in a file."
    link: /guide/collections#variables
---

<div class="home-shot">
  <img src="/tui-response.svg" alt="API Debugger TUI showing a collection tree and a 201 response with a masked token" width="856" />
</div>

<style>
.home-shot {
  max-width: 900px;
  margin: 48px auto 0;
  padding: 0 24px;
}
.home-shot img {
  width: 100%;
  border-radius: 10px;
  box-shadow: 0 12px 40px rgba(15, 23, 42, 0.35);
}
</style>
