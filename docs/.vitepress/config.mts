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
    [
      'meta',
      { name: 'google-site-verification', content: 'A7p57RfD_fv7WxtIzXDNrVZqx4IFtjZ4H8OsLIpuEdI' },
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
            { text: 'Run & test', link: '/guide/testing' },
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
        {
          text: 'About',
          items: [{ text: 'License & disclaimer', link: '/legal' }],
        },
      ],
    },

    socialLinks: [
      { icon: 'github', link: 'https://github.com/FarahmandM/api-debugger' },
      {
        // Inline so the site loads no third-party icons (the built-in npm icon
        // is fetched from api.iconify.design).
        icon: {
          svg: '<svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>npm</title><path d="M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z"/></svg>',
        },
        link: 'https://www.npmjs.com/package/api-debugger',
        ariaLabel: 'npm',
      },
    ],

    editLink: {
      pattern: 'https://github.com/FarahmandM/api-debugger/edit/master/docs/:path',
      text: 'Edit this page on GitHub',
    },

    search: { provider: 'local' },

    footer: {
      message: `Released under the <a href="${base}legal#license">MIT License</a>. Provided "as is", without warranty. · <a href="${base}legal#disclaimer">Disclaimer</a> · <a href="${base}legal#privacy">Privacy</a>`,
      copyright: 'Copyright © 2018-present Farahmand Moslemi',
    },
  },
});
