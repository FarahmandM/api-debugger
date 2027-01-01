---
title: License & disclaimer
pageClass: legal-page
outline: [2, 3]
---

# License & disclaimer

## License

API Debugger, including this documentation, is free and open-source software released under the **MIT License**:

<<< ../LICENSE{text}

In plain words: you may use, copy, change and distribute it, including in commercial projects, as long as you keep the copyright and license notice. The authoritative text is the one above and in the [`LICENSE`](https://github.com/FarahmandM/api-debugger/blob/master/LICENSE) file. This summary doesn't change it.

## Disclaimer

API Debugger is provided **"as is", without warranty of any kind**, and the authors and contributors are **not liable** for any damage arising from its use, as set out in the license above. In particular:

- **Redaction is best effort, not a guarantee.** It masks values by field and header *name* (see [Secret redaction](/guide/redaction#limits)). Secrets in free text, URL paths, unusual field names or custom encodings may not be caught. Don't rely on it as your only protection: review logs and exports before sharing them, and keep sensitive output out of version control.
- **You are responsible for the requests you send.** The CLI and TUI send exactly what you tell them to. Only test APIs and systems you own or are authorized to use, and respect their terms of service and rate limits.
- **You are responsible for the data you log.** The middleware can capture request and response bodies. Using it in production, and the personal data it may record, is your decision and your responsibility, including compliance with privacy laws and policies that apply to you (such as the GDPR).
- **Third-party software and services** (Node.js, Express, Fastify, Axios, npm, GitHub and any API you call) are governed by their own licenses and terms. API Debugger is not affiliated with, endorsed by or sponsored by any of them. Product names, logos and trademarks mentioned in this documentation belong to their respective owners and are used only to describe compatibility. "Norton Commander" and "Midnight Commander" are mentioned only to describe the style of the interface.
- **Documentation may be incomplete or out of date.** It's written in good faith for the current version. When in doubt, the source code is the reference.

## Privacy

**The tool** collects nothing about you. It has no telemetry, analytics or "phone home": it only contacts the URLs you request, and everything it saves (collections, environment, history) stays in your data directory, by default `~/.api-debugger/`, or `.api-debugger/` in a project that has one.

**This website** sets no cookies and uses no analytics, trackers, ads or third-party scripts, fonts or images. Its search runs entirely in your browser. The site is hosted on [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages#data-collection) and served through [JS.ORG](https://js.org) on Cloudflare's network. Like any web host, those services may process technical data such as your IP address to deliver and secure the site, under their own privacy policies.

## Security

Found a security problem, such as a secret that isn't masked? Please report it privately through [GitHub's security advisories](https://github.com/FarahmandM/api-debugger/security/advisories/new) rather than in a public issue.

## Contact

Questions or problems: [open an issue on GitHub](https://github.com/FarahmandM/api-debugger/issues).
