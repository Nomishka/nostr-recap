# Nostr Recap archive site

A static website that lists every Nostr Recap. It reads your NIP-23 long-form
articles straight from Nostr relays in the visitor's browser, so a new recap
shows up on the site as soon as you publish it on Nostr. Nothing to rebuild.

## Setup

1. `config.js` holds your npub, the title pattern (`weekly.*recap`) and the relays.
2. Most recaps live on `relay.ditto.pub`, `nostr.oxtr.dev` and `relay.nostr.net`.
   If you start publishing to new relays, add them to `relays`.
3. Issue numbers come from "Nth Edition" in the title. Titles without it are
   numbered by counting weeks from the nearest numbered recap.
4. Recaps before Aug 2025 were posted as regular notes. `noteRecaps` sets the date
   range scanned for them; a note counts as a recap if it is long (8,000+ characters)
   and mentions the weekly recap or has the Quote of the Week / Community Highlights
   sections. They are fetched once and then cached in the visitor's browser.

## Preview locally

```bash
python3 -m http.server 8737 --directory site
```

Then open http://localhost:8737

You can preview any account without editing the config:
`http://localhost:8737/?npub=npub1…&filter=Nostr%20Recap`

## Publish

Upload everything in this folder to any
static host: GitHub Pages, Netlify, Cloudflare Pages, or your own server.

## Languages

- `i18n.js` holds the interface texts (English, French, German), the wording that repeats
  in every recap, and the headings shown under the section banners.
- `i18n/<lang>/<d-tag>.json` holds one translated recap: each English line and its translation.
  `i18n/index.json` lists the recaps that are translated. Other recaps are shown in English.
- `?lang=fr` or `?lang=de` in the address opens the site in that language.

## Features

- List of all recaps, newest issue first, with the issue number pulled from the title
- Full-text search across every recap, with highlighted matches
- Article page with a table of contents, older/newer buttons, and an "Open on Nostr" link
- `nostr:npub…` mentions shown as names and linked to njump.me
- Image and video links on their own line are shown inline
- Light and dark mode, works on phones
- Remembers loaded recaps in the browser, so return visits open instantly
