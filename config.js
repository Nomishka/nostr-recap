// Nostr Recap archive settings. This is the only file you need to edit.
window.RECAP_CONFIG = {
  // Your npub (the account that publishes the Nostr Recap as long-form articles).
  npub: "npub19hs0lg9vyd0lghayeju5fnflx0melawjrl8etuqln9gkhd4mwtxq2t5jcn",

  // Only articles whose title matches this pattern are shown (a case-insensitive
  // regular expression). Set to "" to show every long-form article from the npub.
  titleFilter: "weekly.*recap",

  // Relays to read from. Articles found on any of them are merged.
  // relay.ditto.pub holds nearly all recaps; the others fill gaps.
  relays: [
    "wss://relay.ditto.pub",
    "wss://nostr.oxtr.dev",
    "wss://relay.nostr.net",
    "wss://relay.primal.net",
    "wss://offchain.pub",
    "wss://relay.fountain.fm",
    "wss://nos.lol",
  ],

  // Before Aug 2025 the recaps were posted as regular notes, not articles.
  // Notes from this date range are scanned for full recaps (long notes about the weekly recap).
  // Remove this setting to show articles only.
  noteRecaps: { since: "2024-12-01", until: "2025-09-01" },

  // Extra relays used only to look up people's names for @mentions.
  profileRelays: [
    "wss://purplepag.es",
    "wss://user.kindpag.es",
  ],

  // Extra relays used only to load notes shown as cards that the relays above don't have.
  noteRelays: ["wss://nostr.wine"],

  // Cover thumbnails in the grid are resized by this free image service so the page stays fast.
  // {url} is replaced by the original image address. Set to "" to load the full-size originals.
  imageProxy: "https://wsrv.nl/?url={url}&w=720&h=480&fit=cover&output=webp&q=78",

  // Where nostr:npub… / nostr:nevent… links in the recaps point to.
  nostrLinkBase: "https://njump.me/",

  // Footer "Follow" links. Your Nostr profile is added automatically at the top.
  // Your picture, name, verified address and zap (lightning) address come from your Nostr profile.
  footerLinks: [
    { label: "Substack", url: "https://nomishka.substack.com" },
    { label: "Nostree", url: "https://nostree.me/npub19hs0lg9vyd0lghayeju5fnflx0melawjrl8etuqln9gkhd4mwtxq2t5jcn" },
    { label: "Source on GitHub", url: "https://github.com/Nomishka/nostr-recap" },
  ],

  siteTitle: "Nostr Recap",
  siteTagline: "Every weekly recap of what happened on Nostr, in one place.",
};
