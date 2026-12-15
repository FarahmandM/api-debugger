import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitepress';

// Shown in the nav; read from the package so it follows every release.
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

// The deploy workflow sets DOCS_BASE from GitHub Pages: `/api-debugger/` on
// farahmandm.github.io, `/` once a custom domain (api-debugger.js.org) is set.
const base = process.env.DOCS_BASE || '/';

export default defineConfig({
  base,
  lang: 'en-US',
  title: 'API Debugger',
  description:
    'Debug HTTP APIs from the terminal: a Norton Commander-style TUI, a curl-like CLI and Express/Fastify/Axios middleware, with automatic secret redaction.',
  cleanUrls: true,
  sitemap: { hostname: 'https://api-debugger.js.org' },
  lastUpdated: true,
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}logo.svg` }],
    ['meta', { name: 'theme-color', content: '#0f766e' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'API Debugger' }],
    [
      'meta',
      {
        property: 'og:description',
        content: 'The Midnight Commander of API debugging: TUI, CLI and middleware with automatic secret redaction.',
      },
    ],
  ],

  themeConfig: {
    logo: '/logo.svg',

    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '/guide/' },
      { text: 'Middleware', link: '/middleware/', activeMatch: '/middleware/' },
      { text: 'API', link: '/reference/api', activeMatch: '/reference/' },
      {
        text: `v${version}`,
        items: [
          { text: 'Release notes', link: 'https://github.com/FarahmandM/api-debugger/releases' },
          { text: 'npm', link: 'https://www.npmjs.com/package/api-debugger' },
        ],
      },
    ],

    sidebar: {
      '/guide/': [
        {
          text: 'Introduction',
          items: [
            { text: 'What is API Debugger?', link: '/guide/what-is-it' },
            { text: 'Getting started', link: '/guide/getting-started' },
          ],
        },
        {
          text: 'Using it',
          items: [
            { text: 'Interactive TUI', link: '/guide/tui' },
            { text: 'Command line', link: '/guide/cli' },
            { text: 'Collections & variables', link: '/guide/collections' },
            { text: 'Secret redaction', link: '/guide/redaction' },
          ],
        },
      ],
      '/middleware/': [
        {
          text: 'Middleware',
          items: [
            { text: 'Overview & options', link: '/middleware/' },
            { text: 'Express', link: '/middleware/express' },
            { text: 'Fastify', link: '/middleware/fastify' },
            { text: 'Axios', link: '/middleware/axios' },
          ],
        },
      ],
      '/reference/': [
        {
          text: 'Reference',
          items: [
            { text: 'Library API', link: '/reference/api' },
            { text: 'Log format', link: '/reference/log-format' },
          ],
        },
      ],
    },

    socialLinks: [
      { icon: 'github', link: 'https://github.com/FarahmandM/api-debugger' },
      { icon: 'npm', link: 'https://www.npmjs.com/package/api-debugger' },
    ],

    editLink: {
      pattern: 'https://github.com/FarahmandM/api-debugger/edit/master/docs/:path',
      text: 'Edit this page on GitHub',
    },

    search: { provider: 'local' },

    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright © 2018-present Farahmand Moslemi',
    },
  },
});
