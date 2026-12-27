/* Nostr Recap archive: reads NIP-23 long-form articles (kind 30023) from relays. */
(() => {
  "use strict";
  const CFG = window.RECAP_CONFIG;
  // Optional preview overrides: ?npub=npub1…&filter=Some%20Title
  const qs = new URLSearchParams(location.search);
  if (qs.get("npub")) CFG.npub = qs.get("npub");
  if (qs.has("filter")) CFG.titleFilter = qs.get("filter");
  const CACHE_KEY = "recap-archive-v1";
  const NAMES_KEY = "recap-names-v1";
  const EMBEDS_KEY = "recap-embeds-v1";
  const $ = (id) => document.getElementById(id);

  /* ---------- languages ---------- */
  const I18N = window.RECAP_I18N, LANG_KEY = "recap-lang";
  const known = (l) => (l && Object.hasOwn(I18N.langs, l) ? l : null);
  let lang = known(qs.get("lang")) || known(load(LANG_KEY)) || known((navigator.language || "").slice(0, 2).toLowerCase()) || "en";
  const locale = () => (lang === "en" ? undefined : lang);
  /* interface text in the chosen language; vars fill the {x} parts */
  const t = (key, vars = {}) => (I18N.ui[lang][key] || I18N.ui.en[key] || "").replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
  function applyLang() {
    document.documentElement.lang = lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n)));
    for (const attr of ["placeholder", "aria-label", "title"])
      document.querySelectorAll(`[data-i18n-${attr}]`).forEach((el) => el.setAttribute(attr, t(el.getAttribute(`data-i18n-${attr}`))));
    $("lang").value = lang; $("lang-code").textContent = lang.toUpperCase();
    $("hero-tagline").textContent = t("tagline") || CFG.siteTagline;
  }
  // Translated recaps: i18n/index.json lists them, i18n/<lang>/<d>.json maps each English line to its translation.
  let trIndex = null, showOriginal = false;
  const trCache = new Map(); // "lang:d" → translation, or null when it could not be loaded
  async function loadTrIndex() {
    if (trIndex || lang === "en") return;
    try { trIndex = await fetch("i18n/index.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)); } catch {}
  }
  const hasTr = (r) => lang !== "en" && !!trIndex && (trIndex[lang] || []).includes(r.d) && trCache.get(lang + ":" + r.d) !== null;
  const trOf = (r) => (lang !== "en" && trCache.get(lang + ":" + r.d)) || null;
  async function loadTr(r) {
    const key = lang + ":" + r.d;
    if (trCache.has(key)) return;
    let tr = null;
    try { tr = await fetch(`i18n/${lang}/${encodeURIComponent(r.d)}.json`, { cache: "no-cache" }).then((x) => (x.ok ? x.json() : null)); } catch {}
    trCache.set(key, tr && tr.lines ? tr : null);
  }
  /* Swap each line for its translation. Lines without one (links, names, later edits) stay as they are. */
  function translate(content, tr) {
    return content.split("\n").map((raw) => {
      const line = raw.trim();
      if (Object.hasOwn(tr.lines, line)) return tr.lines[line];
      const pic = line.match(/^!\[[^\]]*]\(\S*\/([0-9a-f]{12})[0-9a-f]*\.\w+\)$/), head = pic && I18N.banners[pic[1]];
      if (head && head[lang]) return `${line}\n\n## ${head[lang]}\n`;
      const out = (I18N.patterns[lang] || []).reduce((l, [re, to]) => l.replace(re, to), line);
      return raw.match(/^\s*/)[0] + out;
    }).join("\n");
  }

  /* ---------- bech32 (NIP-19) ---------- */
  const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  function polymod(values) {
    let chk = 1;
    for (const v of values) {
      const top = chk >> 25;
      chk = ((chk & 0x1ffffff) << 5) ^ v;
      for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
    }
    return chk;
  }
  const hrpExpand = (hrp) => [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  function convertBits(data, from, to, pad) {
    let acc = 0, bits = 0; const out = []; const maxv = (1 << to) - 1;
    for (const v of data) {
      acc = (acc << from) | v; bits += from;
      while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); }
    }
    if (pad && bits > 0) out.push((acc << (to - bits)) & maxv);
    return out;
  }
  function bech32Decode(str) {
    str = str.toLowerCase();
    const pos = str.lastIndexOf("1");
    const hrp = str.slice(0, pos);
    const data = [...str.slice(pos + 1)].map((c) => CHARSET.indexOf(c));
    if (data.includes(-1) || polymod(hrpExpand(hrp).concat(data)) !== 1) throw new Error("Invalid bech32: " + str);
    return { hrp, bytes: convertBits(data.slice(0, -6), 5, 8, false) };
  }
  function bech32Encode(hrp, bytes) {
    const data = convertBits(bytes, 8, 5, true);
    const values = hrpExpand(hrp).concat(data, [0, 0, 0, 0, 0, 0]);
    const mod = polymod(values) ^ 1;
    const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31);
    return hrp + "1" + data.concat(checksum).map((d) => CHARSET[d]).join("");
  }
  const toHex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
  const fromHex = (hex) => hex.match(/../g).map((h) => parseInt(h, 16));
  function naddrFor(ev) {
    const d = [...new TextEncoder().encode(tag(ev, "d") || "")];
    const tlv = [0, d.length, ...d];
    const relay = [...new TextEncoder().encode(CFG.relays[0])];
    tlv.push(1, relay.length, ...relay);
    tlv.push(2, 32, ...fromHex(ev.pubkey));
    tlv.push(3, 4, 0, 0, 0x75, 0x37); // kind 30023
    return bech32Encode("naddr", tlv);
  }
  function tlv(bytes) {
    const out = {};
    for (let i = 0; i + 1 < bytes.length;) {
      const t = bytes[i], l = bytes[i + 1];
      (out[t] = out[t] || []).push(bytes.slice(i + 2, i + 2 + l));
      i += 2 + l;
    }
    return out;
  }
  const utf8 = (bytes) => new TextDecoder().decode(new Uint8Array(bytes));
  /* note1 / nevent1 / naddr1 → a relay filter plus relay hints */
  function pointerFrom(bech) {
    const { hrp, bytes } = bech32Decode(bech);
    if (hrp === "note") return { filter: { ids: [toHex(bytes)] }, relays: [] };
    const t = tlv(bytes);
    const relays = (t[1] || []).map(utf8).filter((r) => r.startsWith("wss://"));
    if (hrp === "nevent") return { filter: { ids: [toHex(t[0][0])] }, relays };
    if (hrp === "naddr") {
      const kind = t[3][0].reduce((a, b) => a * 256 + b, 0);
      return { filter: { kinds: [kind], authors: [toHex(t[2][0])], "#d": [utf8(t[0][0])] }, relays };
    }
    return null;
  }
  /* pubkey hex from npub1… or nprofile1… */
  function pubkeyFrom(bech) {
    const { hrp, bytes } = bech32Decode(bech);
    if (hrp === "npub") return toHex(bytes);
    if (hrp === "nprofile") {
      for (let i = 0; i < bytes.length;) {
        const t = bytes[i], l = bytes[i + 1];
        if (t === 0) return toHex(bytes.slice(i + 2, i + 2 + l));
        i += 2 + l;
      }
    }
    return null;
  }

  /* ---------- relay fetching ---------- */
  function query(filter, { onEvent, timeout = 9000, relays = CFG.relays } = {}) {
    return Promise.all(relays.map((url) => new Promise((resolve) => {
      let ws; const sub = "r" + Math.random().toString(36).slice(2, 8);
      const done = () => { try { ws.close(); } catch {} resolve(); };
      const timer = setTimeout(done, timeout);
      try { ws = new WebSocket(url); } catch { clearTimeout(timer); return resolve(); }
      ws.onopen = () => ws.send(JSON.stringify(["REQ", sub, filter]));
      ws.onmessage = (m) => {
        let msg; try { msg = JSON.parse(m.data); } catch { return; }
        if (msg[0] === "EVENT" && msg[1] === sub) onEvent(msg[2]);
        if (msg[0] === "EOSE" || msg[0] === "CLOSED") { clearTimeout(timer); done(); }
      };
      ws.onerror = () => { clearTimeout(timer); done(); };
    })));
  }

  /* ---------- state ---------- */
  const tag = (ev, name) => (ev.tags.find((t) => t[0] === name) || [])[1];
  const byD = new Map();
  let names = load(NAMES_KEY) || {};
  let recaps = [];

  function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
  function save(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { return false; } }

  /* ---------- recaps posted as regular notes (kind 1) ---------- */
  const ORD = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth",
    "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"];
  const ordSuffix = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
  function nearestMonday(ts) {
    const d = new Date(ts * 1000);
    const back = (d.getUTCDay() + 6) % 7; // days since Monday
    const shift = back <= 3 ? -back : 7 - back;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + shift, 12) / 1000;
  }
  function noteRecap(ev) {
    const c = ev.content;
    if (c.length < 8000) return null;
    if (!/nostr recap|weekly recap/i.test(c) && !(/quote of the week/i.test(c) && /community highlights/i.test(c))) return null;
    const head = c.slice(0, 1500);
    const monthly = /monthly nostr recap/i.test(head.slice(0, 400));
    const ed = head.match(/\b(\d+)(?:st|nd|rd|th)\s+edition/i) || head.match(new RegExp(`\\b(${ORD.join("|")})\\s+edition`, "i"));
    const issue = !ed || monthly ? null : /\d/.test(ed[1]) ? Number(ed[1]) : ORD.indexOf(ed[1].toLowerCase()) + 1;
    const date = monthly ? ev.created_at : titleDate(head.slice(0, 600)) || nearestMonday(ev.created_at);
    const when = new Date(date * 1000);
    const month = when.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    const title = monthly ? `🗞️ The Latest on the Nostr: Monthly Nostr Recap (${month})`
      : `🗞️ The Latest on the Nostr: Weekly Nostr Recap (${ordSuffix(when.getUTCDate())} ${month})`;
    return { title, date, issue, monthly };
  }

  function accept(ev) {
    if (ev.kind === 1) {
      if (byD.has(ev.id) || !noteRecap(ev)) return false;
      byD.set(ev.id, ev);
      return true;
    }
    if (ev.kind !== 30023) return false;
    const title = tag(ev, "title") || "";
    if (CFG.titleFilter && !new RegExp(CFG.titleFilter, "i").test(title)) return false;
    const d = tag(ev, "d") || ev.id;
    const prev = byD.get(d);
    if (prev && prev.created_at >= ev.created_at) return false;
    byD.set(d, ev);
    return true;
  }
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const WEEK = 7 * 86400;
  /* "23rd November 2026" / "16 December 2024" in the title → unix seconds (UTC noon) */
  const MONTH_RE = "(january|february|march|april|may|june|july|august|september|october|november|december)";
  /* "23rd November 2026", "16 December 2024" or "January 27th, 2025" → unix seconds (UTC noon) */
  function titleDate(text) {
    let m = text.match(new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\s+(\\d{4})`, "i"));
    if (m) return Date.UTC(+m[3], MONTHS.indexOf(m[2].toLowerCase()), +m[1], 12) / 1000;
    m = text.match(new RegExp(`${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`, "i"));
    return m ? Date.UTC(+m[3], MONTHS.indexOf(m[1].toLowerCase()), +m[2], 12) / 1000 : null;
  }
  const dayKey = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
  function toItem(ev) {
    if (ev.kind === 1) {
      const n = noteRecap(ev);
      return { ev, d: ev.id, title: n.title, published: ev.created_at, date: n.date, issue: n.issue, monthly: n.monthly,
        summary: "", image: "", cover: firstImage(ev.content), lower: (n.title + "\n" + ev.content).toLowerCase() };
    }
    const title = (tag(ev, "title") || "Untitled").replace(/\s+/g, " ").trim();
    const published = Number(tag(ev, "published_at")) || ev.created_at;
    const ed = title.match(/(\d+)(?:st|nd|rd|th)\s+edition/i) || title.match(/#\s?(\d+)/);
    return { ev, d: tag(ev, "d") || ev.id, title, published, date: titleDate(title) || published,
      issue: ed ? Number(ed[1]) : null, monthly: false,
      summary: tag(ev, "summary") || "", image: tag(ev, "image") || "",
      cover: tag(ev, "image") || firstImage(ev.content), lower: (title + "\n" + ev.content).toLowerCase() };
  }
  const firstImage = (text) => (text.match(/https?:\/\/[^\s)<>"']+\.(?:png|jpe?g|gif|webp|avif)/i) || [""])[0];
  /* small thumbnail through the configured resizing proxy (falls back to the original on error) */
  const thumb = (url) => (CFG.imageProxy ? CFG.imageProxy.replace("{url}", encodeURIComponent(url)) : url);
  window.recapImgError = (img) => {
    if (img.dataset.orig && img.src !== img.dataset.orig) { img.src = img.dataset.orig; delete img.dataset.orig; }
    else img.remove(); // the logo tile underneath shows instead
  };
  function rebuild() {
    const seen = new Map(); // same title published twice → keep the newest
    for (const item of [...byD.values()].map(toItem)) {
      const key = item.title.toLowerCase();
      if (!seen.has(key) || seen.get(key).ev.created_at < item.ev.created_at) seen.set(key, item);
    }
    // If a week exists both as an article and as a note, keep the article.
    const articleDays = new Set([...seen.values()].filter((r) => r.ev.kind === 30023).map((r) => dayKey(r.date)));
    recaps = [...seen.values()].filter((r) => r.ev.kind !== 1 || !articleDays.has(dayKey(r.date)))
      .sort((a, b) => b.date - a.date || (a.monthly ? -1 : 1));
    // Recaps without an edition number: count weeks from the nearest numbered recap (within 8 weeks).
    const anchors = recaps.filter((r) => r.issue != null);
    for (const r of recaps) {
      if (r.issue != null || r.monthly || !anchors.length) continue;
      const a = anchors.reduce((x, y) => (Math.abs(y.date - r.date) < Math.abs(x.date - r.date) ? y : x));
      const weeks = Math.round((r.date - a.date) / WEEK);
      if (Math.abs(weeks) <= 8) r.issue = a.issue + weeks;
    }
  }

  /* ---------- rendering ---------- */
  const fmtDate = (s) => new Date(s * 1000).toLocaleDateString(locale(), { year: "numeric", month: "short", day: "numeric" });
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- search ---------- */
  // Lowercase, strip accents, unify quotes, and turn every non letter/digit into a space.
  const norm = (s) => " " + s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[’‘`´]/g, "'").replace(/'s\b/g, "s").replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
  // the original text, plus its translation once that has been opened
  const searchText = (r) => { const tr = trOf(r); return r.ev.content + (tr ? "\n" + Object.values(tr.lines).join("\n") : ""); };
  const indexCache = new Map(); // ev.id → { title, body, words }
  function searchIndex(r) {
    const tr = trOf(r), key = r.ev.id + (r.issue ?? "") + (tr ? lang : "");
    let ix = indexCache.get(key);
    if (ix) return ix;
    const d = new Date(r.date * 1000);
    const dateText = [d.getUTCDate(), MONTHS[d.getUTCMonth()], MONTHS[d.getUTCMonth()].slice(0, 3), d.getUTCFullYear()].join(" ");
    // names of people mentioned by npub, when we already know them
    const people = [];
    for (const m of r.ev.content.matchAll(NOSTR_RE)) {
      try { const pk = /^n(pub|profile)/.test(m[1]) && pubkeyFrom(m[1]); if (pk && names[pk]) people.push(names[pk]); } catch {}
    }
    const title = norm(`${r.title} ${dateText} ${r.issue != null ? `issue ${r.issue} edition ${r.issue}` : ""} ${r.monthly ? "monthly" : "weekly"}`);
    const body = norm(searchText(r).replace(NOSTR_RE, " ") + " " + people.join(" "));
    ix = { title, body, people: [...new Set(people)], words: [...new Set((title + body).split(" "))].filter((w) => w.length > 2) };
    indexCache.set(key, ix);
    return ix;
  }
  function editDistance(a, b, max) { // Damerau-Levenshtein with early exit
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]; let best = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
        best = Math.min(best, cur[j]);
      }
      if (best > max) return max + 1;
      prev2 = prev; prev = cur;
    }
    return prev[b.length];
  }
  const countOf = (hay, needle) => { let n = 0, i = 0; while ((i = hay.indexOf(needle, i)) > -1 && n < 50) { n++; i += needle.length; } return n; };
  /* Every query word must match (any order): as text, as a word start, or with a small typo. */
  function search(query) {
    const tokens = norm(query).trim().split(" ").filter(Boolean);
    if (!tokens.length) return null;
    const out = [], phrase = " " + tokens.join(" ") + " ";
    for (const r of recaps) {
      const ix = searchIndex(r);
      let score = 0; const terms = [];
      // the exact words in a row ("zap stream", "derek ross") rank far above scattered matches
      if (tokens.length > 1) score += (ix.title.includes(phrase) ? 150 : 0) + Math.min(countOf(ix.body, phrase) * 40, 300);
      for (const t of tokens) {
        if (/^\d+$/.test(t)) { // numbers: the issue number, or the whole number in the text (57 ≠ 1570)
          if (r.issue === Number(t)) { score += 1000; terms.push(t); continue; }
          const n = (ix.title.includes(" " + t + " ") ? 15 : 0) + Math.min(countOf(ix.body, " " + t + " "), 20);
          if (n) { score += n; terms.push(t); continue; }
          score = -1; break;
        }
        const inTitle = ix.title.includes(" " + t) ? 30 : ix.title.includes(t) ? 15 : 0;
        const hits = countOf(ix.body, " " + t) * 2 + countOf(ix.body, t);
        if (inTitle || hits) { score += inTitle + Math.min(hits, 40); terms.push(t); continue; }
        if (t.length < 4) { score = -1; break; }
        const max = t.length >= 8 ? 2 : 1; // allow typos and plural/singular differences
        const near = ix.words.find((w) => editDistance(t, w, max) <= max || (w.length > t.length && editDistance(t, w.slice(0, t.length), 1) <= 1 && t.length >= 5));
        if (!near) { score = -1; break; }
        score += 3; terms.push(near);
      }
      if (score >= 0) out.push({ r, score, terms, tokens });
    }
    return out.sort((a, b) => b.score - a.score || b.r.date - a.r.date);
  }
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function snippetFor(r, terms, tokens) {
    const text = searchText(r).replace(NOSTR_RE, "").replace(/!\[[^\]]*]\([^)]*\)|https?:\/\/\S+|[#*_>`=]+/g, " ").replace(/\s+/g, " ");
    const words = terms.filter((t) => !/^\d+$/.test(t));
    // prefer showing the whole phrase ("zap.stream"), then any single matched word
    const phraseRe = tokens.length > 1 ? new RegExp(tokens.map(escRe).join("[^\\p{L}\\p{N}]+"), "iu") : null;
    const m = (phraseRe && text.match(phraseRe)) || (words.length && text.match(new RegExp(words.map(escRe).join("|"), "i")));
    if (!m) { // matched only through someone's name (they're mentioned by npub) → say so
      const who = searchIndex(r).people.find((p) => tokens.some((t) => norm(p).includes(" " + t)));
      return who ? `${t("mentions")} <mark>@${esc(who)}</mark>` : "";
    }
    const s = Math.max(0, m.index - 50);
    const part = (s ? "…" : "") + text.slice(s, m.index + m[0].length + 100) + "…";
    const hl = [phraseRe && phraseRe.source, ...words.map(escRe)].filter(Boolean).join("|");
    return esc(part).replace(new RegExp(`(${hl})`, "giu"), "<mark>$1</mark>");
  }

  function renderList() {
    const query = $("search").value.trim();
    const results = search(query);
    const items = results ? results.map((x) => x.r) : recaps;
    const searching = !!results;
    $("hero").hidden = searching;
    $("list-heading").textContent = searching ? t("resultsFor", { q: query }) : t("all");
    $("count").textContent = !recaps.length ? "" : t(searching ? "countOf" : "count", { n: items.length, total: recaps.length });
    $("no-results").hidden = !(searching && !items.length && recaps.length);
    $("no-results").textContent = t("noMatch", { q: query });
    if (!searching) renderLatest();
    // Skip redrawing when nothing changed, so cover images that are loading aren't restarted.
    const sig = lang + "|" + query + "|" + items.map((r) => r.ev.id + (r.issue ?? "")).join(",");
    if (sig === renderList.sig) return;
    renderList.sig = sig;
    const hitFor = new Map(results ? results.map((x) => [x.r, x]) : []);
    $("list").innerHTML = items.map((r) => {
      const sn = searching ? snippetFor(r, hitFor.get(r).terms, hitFor.get(r).tokens) : "";
      const snippet = sn ? `<div class="snippet">${sn}</div>` : "";
      const badge = r.issue != null ? "#" + r.issue : r.monthly ? "M" : "•";
      const img = r.cover ? `<img src="${esc(thumb(r.cover))}" data-orig="${esc(r.cover)}" alt="" loading="lazy" decoding="async" onerror="recapImgError(this)">` : "";
      return `<li><a class="card" href="#/r/${encodeURIComponent(r.d)}" title="${esc(r.title)}">
        <div class="cover"><div class="cover-fallback"><img src="logo.svg" alt=""><span>${badge}</span></div>${img}</div>
        <div class="info">
          <span class="issue-no">${badge}</span>
          <div class="info-text">
            <h2 class="visually-hidden">${esc(r.title)}</h2>
            <div class="when">${fmtDate(r.date)}</div>
            ${snippet || `<div class="kind">${t(r.monthly ? "monthly" : "weekly")}</div>`}
          </div>
        </div>
      </a></li>`;
    }).join("");
  }

  /* ---------- latest recap feature (under the banner) ---------- */
  const fmtLong = (s) => new Date(s * 1000).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });
  function plainText(content) {
    return content.replace(NOSTR_RE, " ").replace(/!\[[^\]]*]\([^)]*\)/g, " ").replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
      .replace(/https?:\/\/\S+/g, " ").replace(/^[#>*\-=\s]+/gm, "").replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
  }
  function renderLatest() {
    const el = $("latest"), r = recaps[0];
    if (!r) { el.hidden = true; return; }
    const key = lang + r.ev.id + (r.issue ?? "") + (recaps[1] ? recaps[1].ev.id : "");
    el.hidden = false;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    const href = "#/r/" + encodeURIComponent(r.d), prev = recaps[1];
    const label = r.issue != null ? `#${r.issue}` : r.monthly ? t("monthlyEd") : "";
    const text = plainText(r.ev.content);
    // the usual one-line summary has a ready translation; any other summary is shown as written
    const usual = r.issue != null && /^the \d+\w\w edition of your weekly/i.test(r.summary) && t("edition", { n: r.issue });
    const excerpt = usual || r.summary || (text.length > 230 ? text.slice(0, 230).replace(/\s\S*$/, "") + "…" : text);
    const minutes = Math.max(1, Math.round(text.split(" ").length / 220));
    const img = r.cover ? `<img src="${esc(thumb(r.cover))}" data-orig="${esc(r.cover)}" alt="" decoding="async" onerror="recapImgError(this)">` : "";
    el.innerHTML = `
      <a class="latest-cover" href="${href}" tabindex="-1" aria-hidden="true">
        <div class="cover-fallback"><img src="logo.svg" alt=""><span>${esc(label)}</span></div>${img}
      </a>
      <div class="latest-body">
        <span class="eyebrow"><span class="pulse" aria-hidden="true"></span>${t("latest")}</span>
        <h2><a href="${href}">${t(r.monthly ? "monthly" : "weekly")} ${esc(label)}</a></h2>
        <p class="latest-meta">${fmtLong(r.date)} · ${t("minRead", { n: minutes })}</p>
        <p class="latest-excerpt">${esc(excerpt)}</p>
        <div class="latest-actions">
          <a class="btn primary" href="${href}">${t("readLatest")}</a>
          ${prev ? `<a class="btn ghost" href="#/r/${encodeURIComponent(prev.d)}">${t("previous")}${prev.issue != null ? " #" + prev.issue : ""}</a>` : ""}
        </div>
      </div>`;
  }

  const NOSTR_RE = /nostr:((?:npub|nprofile|note|nevent|naddr)1[02-9ac-hj-np-z]+)/g;
  function mentionLabel(bech) {
    try {
      const pk = pubkeyFrom(bech);
      if (pk && names[pk]) return "@" + names[pk];
    } catch {}
    return bech.startsWith("npub") || bech.startsWith("nprofile") ? "@" + bech.slice(0, 12) + "…" : bech.slice(0, 14) + "…";
  }
  function toHtml(content) {
    let md = content
      // a line that is only an image URL becomes an image
      .replace(/^(https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif))\s*$/gim, "![]($1)")
      // a line that is only a video URL becomes a video
      .replace(/^(https?:\/\/\S+\.(?:mp4|webm|mov))\s*$/gim, '<video src="$1" controls preload="metadata"></video>')
      // an embedded note/article on its own line, also as a numbered list item ("1. nostr:…"), becomes a quote card (filled in by loadEmbeds)
      .replace(/^[ \t]*(\d+\.[ \t]+)?nostr:((?:note|nevent|naddr)1[02-9ac-hj-np-z]+)[ \t]*$/gim,
        (_, num, b) => `${num || ""}<div class="embed" data-embed="${b}"><a href="${CFG.nostrLinkBase}${b}" target="_blank" rel="noopener">${t("loadingNote")}</a></div>${num ? "\n" : ""}`) // the empty line ends the HTML, so list lines below it still work
      .replace(NOSTR_RE, (_, b) => `<a class="mention" data-bech="${b}" href="${CFG.nostrLinkBase}${b}" target="_blank" rel="noopener">${esc(mentionLabel(b))}</a>`);
    const html = marked.parse(md, { gfm: true, breaks: true });
    return DOMPurify.sanitize(html, { ADD_TAGS: ["video"], ADD_ATTR: ["target", "controls", "preload", "data-bech", "data-embed"] });
  }

  /* Recaps posted as notes are plain text; turn their layout conventions into markdown. */
  function noteToMarkdown(text) {
    const RULE = "(?:=[ \\t]*){3,}"; // "=====" or "= = = ="
    return text
      .replace(/^[ \t]+/gm, "") // centered lines would otherwise become code blocks
      .replace(new RegExp(`^${RULE}\\n(.+)\\n${RULE}$`, "gm"), "\n## $1\n") // boxed section title → heading
      .replace(new RegExp(`^${RULE}$`, "gm"), "\n---\n"); // leftover rule lines → divider
  }

  function renderDetail(d) {
    const idx = recaps.findIndex((r) => r.d === d);
    const r = recaps[idx];
    $("list-view").hidden = true;
    $("detail-view").hidden = false;
    if (!r) {
      $("detail-title").textContent = t(ready ? "notFound" : "loading");
      $("detail-meta").textContent = "";
      $("detail-body").innerHTML = ""; $("toc").hidden = $("tr-note").hidden = $("detail-image").hidden = true;
      return;
    }
    const available = hasTr(r), tr = !showOriginal && available ? trOf(r) : null;
    if (available && !trOf(r)) { // fetch the translation, then draw again if this recap is still open
      const was = lang;
      loadTr(r).then(() => { if (lang === was && location.hash === "#/r/" + encodeURIComponent(d)) renderDetail(d); });
    }
    const waiting = available && !trOf(r) && !showOriginal;
    const title = (tr && tr.title) || r.title;
    document.title = title;
    $("detail-title").textContent = title;
    $("detail-title").lang = $("detail-body").lang = tr ? lang : "en";
    const note = $("tr-note");
    note.hidden = lang === "en" || waiting;
    note.innerHTML = available
      ? `${tr ? esc(t("autoTr")) + " " : ""}<button type="button" class="link-btn" id="tr-toggle">${esc(t(tr ? "showOriginal" : "showTr"))}</button>` : esc(t("notTr"));
    if (available) $("tr-toggle") && ($("tr-toggle").onclick = () => { showOriginal = !showOriginal; renderDetail(d); });
    $("detail-meta").textContent = (r.issue != null ? t("issue", { n: r.issue }) + " · " : "") + fmtDate(r.date);
    $("detail-image").hidden = !r.image;
    if (r.image) $("detail-image").src = r.image;
    $("open-nostr").href = CFG.nostrLinkBase + (r.ev.kind === 1 ? bech32Encode("note", fromHex(r.ev.id)) : naddrFor(r.ev));
    setPager($("prev-link"), recaps[idx + 1]);
    setPager($("next-link"), recaps[idx - 1]);

    const body = $("detail-body");
    if (waiting) { body.textContent = t("loading"); $("toc").hidden = true; return; }
    const content = tr ? translate(r.ev.content, tr) : r.ev.content;
    body.innerHTML = toHtml(r.ev.kind === 1 ? noteToMarkdown(content) : content);
    body.querySelectorAll("a[href^='http']").forEach((a) => { a.target = "_blank"; a.rel = "noopener"; });
    // Only real top-level headings make a useful contents list; item-level ### headings are skipped.
    const heads = [...body.querySelectorAll("h1, h2")];
    heads.forEach((h, i) => (h.id = "s" + i));
    $("toc").hidden = heads.length < 3 || heads.length > 25;
    $("toc").innerHTML = `<strong>${t("inIssue")}</strong><ul>` +
      heads.map((h) => `<li><a href="#/r/${encodeURIComponent(d)}" data-target="${h.id}">${esc(h.textContent)}</a></li>`).join("") + "</ul>";
    loadEmbeds(body).then(() => resolveNames(body));
  }

  /* ---------- embedded notes ---------- */
  const embedCache = load(EMBEDS_KEY) || {};
  function noteText(content, whole) {
    let text = esc(!whole && content.length > 600 ? content.slice(0, 600) + "…" : content);
    let img = "";
    text = text.replace(/https?:\/\/[^\s<]+/g, (u) => {
      if (/\.(png|jpe?g|gif|webp|avif)(\?\S*)?$/i.test(u)) { if (!img) img = `<img src="${u}" alt="" loading="lazy">`; return ""; }
      return `<a href="${u}" target="_blank" rel="noopener">${u.replace(/^https?:\/\//, "").slice(0, 48)}</a>`;
    });
    text = text.replace(NOSTR_RE, (_, b) =>
      /^(npub|nprofile)/.test(b) ? `<a class="mention" data-bech="${b}" href="${CFG.nostrLinkBase}${b}" target="_blank" rel="noopener">${esc(mentionLabel(b))}</a>` : "");
    return `<div class="embed-text">${text.trim().replace(/\n{2,}/g, "\n\n")}</div>${img}`;
  }
  /* translated: the text for this note in the reader's language, when the open recap has one */
  function fillEmbed(el, ev, original) {
    const open = !showOriginal && recaps.find((r) => location.hash === "#/r/" + encodeURIComponent(r.d)), tr = open && trOf(open);
    const translated = (tr && tr.notes && tr.notes[ev.id]) || null, text = original ? null : translated;
    const bech = el.dataset.embed;
    const npub = bech32Encode("npub", fromHex(ev.pubkey));
    const title = ev.kind === 30023 ? tag(ev, "title") : "";
    el.innerHTML = DOMPurify.sanitize(
      `<div class="embed-head"><a class="mention" data-bech="${npub}" href="${CFG.nostrLinkBase}${npub}" target="_blank" rel="noopener">${esc(mentionLabel(npub))}</a>
       <span class="muted">${fmtDate(ev.created_at)}</span></div>` +
      (title ? `<strong>${esc(title)}</strong><div class="embed-text">${esc(tag(ev, "summary") || "")}</div>` : `<div lang="${text ? lang : ""}">${noteText(text || ev.content, !!text)}</div>`) +
      `<a class="embed-open" href="${CFG.nostrLinkBase}${bech}" target="_blank" rel="noopener">${t("viewNostr")}</a>`,
      { ADD_ATTR: ["target", "data-bech"] });
    if (!translated) return;
    const p = document.createElement("p"), b = document.createElement("button");
    p.className = "embed-tr muted"; b.type = "button"; b.className = "link-btn"; b.textContent = t(text ? "noteOriginal" : "showTr");
    b.onclick = () => { fillEmbed(el, ev, !!text); el.querySelector(".embed-tr button").focus(); };
    p.append(text ? t("noteTr") + " " : "", b); el.append(p);
  }
  async function loadEmbeds(root) {
    const els = [...root.querySelectorAll("[data-embed]")];
    const missing = [];
    for (const el of els) {
      if (embedCache[el.dataset.embed]) fillEmbed(el, embedCache[el.dataset.embed]);
      else missing.push(el);
    }
    if (!missing.length) return;
    // One batched request for all notes by id; articles (naddr) need their own filter each.
    const byId = new Map(), addrs = [], hints = new Set();
    for (const el of missing) {
      let p; try { p = pointerFrom(el.dataset.embed); } catch {}
      if (!p) continue;
      p.relays.slice(0, 2).forEach((r) => hints.add(r.replace(/\/$/, "")));
      if (p.filter.ids) byId.set(p.filter.ids[0], [...(byId.get(p.filter.ids[0]) || []), el]); else addrs.push({ el, p });
    }
    const relays = [...new Set([...CFG.relays, ...(CFG.noteRelays || []), ...hints])].slice(0, 12);
    const found = new Map();
    const jobs = [];
    if (byId.size) jobs.push(query({ ids: [...byId.keys()] }, { relays, timeout: 7000, onEvent: (ev) => {
      (byId.get(ev.id) || []).forEach((el) => found.set(el, ev)); // the same note can appear twice
    } }));
    for (const { el, p } of addrs) jobs.push(query(p.filter, { relays, timeout: 7000, onEvent: (ev) => {
      if (!found.has(el) || ev.created_at > found.get(el).created_at) found.set(el, ev);
    } }));
    await Promise.all(jobs);
    for (const el of missing) {
      const ev = found.get(el);
      if (ev) { embedCache[el.dataset.embed] = ev; fillEmbed(el, ev); }
      else el.querySelector("a").textContent = t("viewNote");
    }
    save(EMBEDS_KEY, embedCache);
  }
  function setPager(a, r) {
    a.classList.toggle("disabled", !r);
    if (r) a.href = "#/r/" + encodeURIComponent(r.d);
  }

  /* fetch kind-0 profiles for mentions we don't have names for yet */
  async function resolveNames(root) {
    const pks = new Set();
    root.querySelectorAll(".mention[data-bech]").forEach((a) => {
      try { const pk = pubkeyFrom(a.dataset.bech); if (pk && !names[pk]) pks.add(pk); } catch {}
    });
    if (!pks.size) return;
    const newest = {};
    const relays = [...new Set([...CFG.relays, ...(CFG.profileRelays || [])])];
    await query({ kinds: [0], authors: [...pks] }, { relays, timeout: 6000, onEvent: (ev) => {
      if (newest[ev.pubkey] && newest[ev.pubkey] >= ev.created_at) return;
      try {
        const p = JSON.parse(ev.content);
        const n = p.display_name || p.displayName || p.name;
        if (n) { names[ev.pubkey] = n.trim(); newest[ev.pubkey] = ev.created_at; }
      } catch {}
    } });
    save(NAMES_KEY, names);
    root.querySelectorAll(".mention[data-bech]").forEach((a) => (a.textContent = mentionLabel(a.dataset.bech)));
  }

  /* ---------- zaps (NIP-57) ---------- */
  let zapTarget = null; // { author, lud16, name } from the author's Nostr profile
  const ZAP_AMOUNTS = [21, 100, 500, 1000, 5000, 21000];
  const fmtSats = (n) => (n >= 1000 ? (n / 1000).toLocaleString() + "k" : String(n));
  function loadScript(src) {
    return new Promise((ok, fail) => {
      if (document.querySelector(`script[src="${src}"]`)) return ok();
      const s = document.createElement("script");
      s.src = src; s.onload = ok; s.onerror = () => fail(new Error("Could not load " + src));
      document.head.appendChild(s);
    });
  }
  const NOSTR_TOOLS = "https://unpkg.com/nostr-tools@2.7.2/lib/nostr.bundle.js";
  const QR_LIB = "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js";

  /* keep a subscription open (query() closes at end of stored events) */
  function subscribe(filter, relays, onEvent) {
    const sockets = relays.map((url) => {
      let ws; try { ws = new WebSocket(url); } catch { return null; }
      const sub = "z" + Math.random().toString(36).slice(2, 8);
      ws.onopen = () => ws.send(JSON.stringify(["REQ", sub, filter]));
      ws.onmessage = (m) => { try { const d = JSON.parse(m.data); if (d[0] === "EVENT" && d[1] === sub) onEvent(d[2]); } catch {} };
      return ws;
    });
    return () => sockets.forEach((ws) => { try { ws && ws.close(); } catch {} });
  }

  let zapCleanup = null;
  function currentRecap() {
    const m = location.hash.match(/^#\/r\/(.+)$/);
    return (m && recaps.find((r) => r.d === decodeURIComponent(m[1]))) || recaps[0];
  }
  function openZap() {
    if (!zapTarget) return;
    const r = currentRecap();
    const what = r ? `${t(r.monthly ? "monthly" : "weekly")}${r.issue != null ? " #" + r.issue : ""}` : t("recapFallback");
    const hasExt = !!window.nostr;
    $("zap-body").innerHTML = `
      <h2 id="zap-title">⚡ ${esc(t("zapTitle", { what }))}</h2>
      <p class="muted zap-sub">${esc(t("zapSub", { name: zapTarget.name }))}</p>
      <div class="zap-amounts" role="radiogroup" aria-label="${t("amountLabel")}">
        ${ZAP_AMOUNTS.map((a) => `<button type="button" role="radio" class="chip${a === 1000 ? " on" : ""}" data-sats="${a}" aria-checked="${a === 1000}">⚡ ${fmtSats(a)}</button>`).join("")}
      </div>
      <label class="zap-field">${t("custom")}
        <input id="zap-amount" type="number" min="1" max="1000000" step="1" inputmode="numeric" value="1000">
      </label>
      <label class="zap-field"><span>${t("comment")} <span class="muted">${t("optional")}</span></span>
        <textarea id="zap-comment" maxlength="250" rows="2" placeholder="${t("commentPh")}"></textarea>
      </label>
      ${hasExt
        ? `<label class="zap-check"><input type="checkbox" id="zap-as-me" checked> ${t("asMe")}</label>`
        : `<p class="muted zap-note">${t("anon")}</p>`}
      <p class="zap-error" id="zap-error" role="alert" hidden></p>
      <button type="button" class="btn primary zap-go" id="zap-go">${t("zapGo", { n: "1k" })}</button>`;
    const amount = $("zap-amount"), go = $("zap-go");
    const sync = () => {
      const n = Math.floor(Number(amount.value));
      go.textContent = n > 0 ? t("zapGo", { n: fmtSats(n) }) : t("enterAmount");
      go.disabled = !(n > 0);
      $("zap-body").querySelectorAll(".chip").forEach((c) => {
        const on = Number(c.dataset.sats) === n; c.classList.toggle("on", on); c.setAttribute("aria-checked", on);
      });
    };
    $("zap-body").querySelectorAll(".chip").forEach((c) => (c.onclick = () => { amount.value = c.dataset.sats; sync(); }));
    amount.oninput = sync;
    go.onclick = () => requestInvoice(r, Math.floor(Number(amount.value)), $("zap-comment").value.trim(), hasExt && $("zap-as-me").checked);
    $("zap-dialog").showModal();
  }
  function zapError(msg) {
    const e = $("zap-error");
    if (e) { e.textContent = msg; e.hidden = false; }
    const go = $("zap-go");
    if (go) { go.disabled = false; go.textContent = t("tryAgain"); }
  }

  async function requestInvoice(r, sats, comment, asMe) {
    const go = $("zap-go");
    go.disabled = true; go.textContent = t("preparing"); $("zap-error").hidden = true;
    try {
      // 1. the author's LNURL-pay endpoint, from their lightning address
      const [user, domain] = zapTarget.lud16.split("@");
      const lnurlp = `https://${domain}/.well-known/lnurlp/${encodeURIComponent(user)}`;
      const info = await fetch(lnurlp).then((res) => res.json());
      if (info.status === "ERROR" || !info.callback) throw new Error(info.reason || t("errAddress"));
      const msats = sats * 1000;
      if (msats < info.minSendable || msats > info.maxSendable)
        throw new Error(t("errRange", { min: Math.ceil(info.minSendable / 1000), max: Math.floor(info.maxSendable / 1000).toLocaleString(locale()) }));

      // 2. a signed zap request (kind 9734) so the payment is published as a Nostr zap
      const relays = [...new Set([...CFG.relays, ...(CFG.profileRelays || [])])].slice(0, 8);
      const lnurl = bech32Encode("lnurl", [...new TextEncoder().encode(lnurlp)]);
      let zapRequest = null;
      if (info.allowsNostr && info.nostrPubkey) {
        const tags = [["relays", ...relays], ["amount", String(msats)], ["lnurl", lnurl], ["p", zapTarget.author]];
        if (r) {
          tags.push(["e", r.ev.id]);
          if (r.ev.kind === 30023) tags.push(["a", `30023:${r.ev.pubkey}:${tag(r.ev, "d")}`]);
        }
        const unsigned = { kind: 9734, created_at: Math.floor(Date.now() / 1000), tags, content: comment };
        if (asMe) zapRequest = await window.nostr.signEvent(unsigned);
        else {
          await loadScript(NOSTR_TOOLS);
          zapRequest = window.NostrTools.finalizeEvent(unsigned, window.NostrTools.generateSecretKey());
        }
      }

      // 3. ask the wallet for an invoice
      const url = new URL(info.callback);
      url.searchParams.set("amount", msats);
      if (zapRequest) { url.searchParams.set("nostr", JSON.stringify(zapRequest)); url.searchParams.set("lnurl", lnurl); }
      else if (comment && info.commentAllowed) url.searchParams.set("comment", comment.slice(0, info.commentAllowed));
      const inv = await fetch(url).then((res) => res.json());
      if (inv.status === "ERROR" || !/^ln/i.test(inv.pr || "")) throw new Error(inv.reason || t("errInvoice"));
      await showInvoice(inv.pr, sats, relays, !!zapRequest);
    } catch (err) {
      zapError(err && err.message ? err.message : t("errAny"));
    }
  }

  async function showInvoice(pr, sats, relays, isZap) {
    await loadScript(QR_LIB).catch(() => {});
    let qrSvg = "";
    if (window.qrcode) { const q = window.qrcode(0, "M"); q.addData(pr.toUpperCase(), "Alphanumeric"); q.make(); qrSvg = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
    $("zap-body").innerHTML = `
      <h2 id="zap-title">⚡ ${t("pay", { n: fmtSats(sats) })}</h2>
      <p class="muted zap-sub">${t("scan")}</p>
      <a class="zap-qr" href="lightning:${esc(pr)}" aria-label="${t("openInvoice")}">${qrSvg}</a>
      <div class="zap-pay">
        ${window.webln ? `<button type="button" class="btn primary" id="zap-webln">${t("payBrowser")}</button>` : ""}
        <a class="btn ${window.webln ? "ghost" : "primary"}" href="lightning:${esc(pr)}">${t("openWallet")}</a>
        <button type="button" class="btn ghost" id="zap-copy">${t("copyInvoice")}</button>
      </div>
      <p class="zap-wait" id="zap-wait"><span class="pulse" aria-hidden="true"></span>${t("waiting")}</p>`;
    $("zap-copy").onclick = async () => {
      try { await navigator.clipboard.writeText(pr); $("zap-copy").textContent = t("copied"); }
      catch { prompt(t("copyPrompt"), pr); }
    };
    let finished = false;
    const done = () => {
      if (finished || !$("zap-dialog").open) return;
      finished = true;
      if (zapCleanup) { zapCleanup(); zapCleanup = null; }
      $("zap-body").innerHTML = `
        <div class="zap-done">
          <div class="zap-bolt" aria-hidden="true">⚡</div>
          <h2 id="zap-title">${t("sent")}</h2>
          <p>${t("thanks", { n: fmtSats(sats) })}</p>
          <button type="button" class="btn primary" id="zap-finish">${t("close")}</button>
        </div>`;
      $("zap-finish").onclick = () => $("zap-dialog").close();
    };
    if (window.webln) $("zap-webln").onclick = async () => {
      const btn = $("zap-webln");
      btn.disabled = true; btn.textContent = t("confirm");
      try {
        await window.webln.enable();
        const res = await window.webln.sendPayment(pr);
        if (res && res.preimage !== undefined) done(); // paid; no need to wait for the receipt
      } catch (e) {
        btn.disabled = false; btn.textContent = t("payBrowser");
        $("zap-wait").textContent = t("walletErr", { e: e && e.message ? e.message : t("notSent") });
      }
    };
    // 4. the wallet publishes a zap receipt (kind 9735) carrying this invoice once it's paid
    if (zapCleanup) zapCleanup();
    if (!isZap) { $("zap-wait").textContent = t("noReceipt"); return; }
    const want = pr.toLowerCase();
    zapCleanup = subscribe({ kinds: [9735], "#p": [zapTarget.author], since: Math.floor(Date.now() / 1000) - 120 }, relays, (ev) => {
      if (String(tag(ev, "bolt11") || "").toLowerCase() === want) done();
    });
  }

  /* ---------- footer ---------- */
  const AUTHOR_KEY = "recap-author-v1";
  function setupFooter(author) {
    const npub = bech32Encode("npub", fromHex(author));
    const profileUrl = CFG.nostrLinkBase + npub;
    $("foot-author").href = $("foot-follow").href = profileUrl;
    const drawLinks = () => {
      const links = [{ label: t("profile"), url: profileUrl }, ...(CFG.footerLinks || [])];
      $("foot-links").innerHTML = links.filter((l) => /^https?:\/\//.test(l.url))
      .map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} <span aria-hidden="true">↗</span></a>`).join("");
    };
    drawLinks(); $("lang").addEventListener("change", drawLinks);
    $("foot-search").onclick = (e) => { e.preventDefault(); window.scrollTo(0, 0); $("search").focus(); };
    $("foot-all").onclick = () => { $("search").value = ""; renderList(); };
    $("foot-top").onclick = (e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: "smooth" }); };
    $("foot-zap").onclick = (e) => { if (zapTarget && window.HTMLDialogElement) { e.preventDefault(); openZap(); } };
    $("zap-close").onclick = () => $("zap-dialog").close();
    $("zap-dialog").addEventListener("close", () => { if (zapCleanup) { zapCleanup(); zapCleanup = null; } });
    // close only on a tap that starts and ends on the dark backdrop, never on the window's own edge
    const outside = (e) => {
      const b = $("zap-dialog").getBoundingClientRect();
      return e.target === $("zap-dialog") && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom);
    };
    let downOutside = false;
    $("zap-dialog").addEventListener("pointerdown", (e) => { downOutside = outside(e); });
    $("zap-dialog").addEventListener("click", (e) => { if (downOutside && outside(e)) $("zap-dialog").close(); downOutside = false; });
    $("detail-zap-btn").onclick = () => openZap();

    const show = (p) => {
      if (!p) return;
      const name = (p.display_name || p.displayName || p.name || "").trim();
      if (name) $("foot-name").textContent = name;
      $("foot-nip05").textContent = p.nip05 ? "✓ " + String(p.nip05).replace(/^_@/, "") : "";
      if (/^https:\/\/\S+$/.test(p.picture || "")) $("foot-avatar").src = p.picture;
      const ln = p.lud16 || "";
      if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(ln)) {
        zapTarget = { author, lud16: ln, name: name || "the author" };
        $("foot-zap").href = "lightning:" + ln; // plain-payment fallback if scripts fail
        $("foot-zap").title = "Zap " + ln;
        $("foot-zap").hidden = false;
        $("detail-zap").hidden = !window.HTMLDialogElement;
      }
    };
    show(load(AUTHOR_KEY));
    let newest = 0, profile = null;
    query({ kinds: [0], authors: [author] }, {
      relays: [...new Set([...CFG.relays, ...(CFG.profileRelays || [])])], timeout: 7000,
      onEvent: (ev) => { if (ev.pubkey !== author || ev.created_at <= newest) return; try { profile = JSON.parse(ev.content); newest = ev.created_at; } catch {} },
    }).then(() => { if (profile) { show(profile); save(AUTHOR_KEY, profile); } });
  }
  function updateFooterLatest() {
    const latest = recaps[0], oldest = recaps[recaps.length - 1];
    if (latest) $("foot-latest").href = "#/r/" + encodeURIComponent(latest.d);
    const from = oldest ? new Date(oldest.date * 1000).getUTCFullYear() : null, to = new Date().getFullYear();
    $("foot-copy").textContent = `© ${from && from < to ? from + "–" : ""}${to} ${$("foot-name").textContent}`;
  }

  /* ---------- routing ---------- */
  let shownId = null, ready = false; // ready: the relays have answered
  function route(navigated) {
    updateFooterLatest();
    const m = location.hash.match(/^#\/r\/(.+)$/);
    if (m) {
      const d = decodeURIComponent(m[1]);
      const r = recaps.find((x) => x.d === d);
      if (navigated) showOriginal = false;
      if (navigated || !r || r.ev.id !== shownId) { renderDetail(d); shownId = r ? r.ev.id : null; }
      if (navigated) window.scrollTo(0, 0);
    }
    else {
      document.title = CFG.siteTitle;
      $("detail-view").hidden = true; $("list-view").hidden = false;
      renderList();
    }
  }

  /* ---------- boot ---------- */
  let status = [""]; // [text key, is an error, values], kept so it can be redrawn in another language
  function setStatus(key, error, vars) { status = [key, error, vars]; $("status").textContent = key ? t(key, vars) : ""; $("status").classList.toggle("error", !!error); }

  async function boot() {
    $("site-title").textContent = $("hero-title").textContent = CFG.siteTitle;
    $("lang").innerHTML = Object.entries(I18N.langs).map(([k, name]) => `<option value="${k}" lang="${k}">${name}</option>`).join("");
    applyLang();
    $("lang").addEventListener("change", async () => {
      lang = $("lang").value; save(LANG_KEY, lang); showOriginal = false;
      const u = new URL(location.href); // keep the language in the address, so a copied link opens in it
      if (lang === "en") u.searchParams.delete("lang"); else u.searchParams.set("lang", lang);
      history.replaceState(null, "", u);
      applyLang(); setStatus(...status);
      await loadTrIndex();
      shownId = null; route();
    });

    const saved = load("theme");
    if (saved) document.documentElement.dataset.theme = saved;
    $("theme-toggle").onclick = () => {
      const dark = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() === "#131116";
      const next = dark ? "light" : "dark";
      document.documentElement.dataset.theme = next; save("theme", next);
    };
    document.querySelector(".brand").addEventListener("click", () => { $("search").value = ""; renderList(); });
    // Search lives in the top bar: typing from a recap page jumps back to the results.
    let typing;
    $("search").addEventListener("input", () => {
      clearTimeout(typing);
      typing = setTimeout(() => {
        if (location.hash.startsWith("#/r/")) location.hash = "#/";
        else { renderList(); window.scrollTo(0, 0); }
      }, 140);
    });
    $("search").addEventListener("keydown", (e) => {
      if (e.key === "Escape") { $("search").value = ""; renderList(); $("search").blur(); }
      if (e.key === "Enter") { $("search").blur(); }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && !/input|textarea/i.test(document.activeElement.tagName)) { e.preventDefault(); $("search").focus(); }
    });
    $("toc").addEventListener("click", (e) => {
      const t = e.target.closest("[data-target]");
      if (t) { e.preventDefault(); document.getElementById(t.dataset.target).scrollIntoView({ behavior: "smooth" }); }
    });
    window.addEventListener("hashchange", () => route(true));

    let author;
    try { author = pubkeyFrom(CFG.npub.trim()); } catch {}
    if (!author) { setStatus("noNpub", true); route(); return; }
    setupFooter(author);
    await loadTrIndex();

    (load(CACHE_KEY) || []).forEach(accept);
    rebuild(); route();
    setStatus(recaps.length ? "checking" : "loadingRecaps");

    let pending = false;
    const onEvent = (ev) => {
      if (ev.pubkey !== author || !accept(ev)) return;
      // A timer, not requestAnimationFrame: rAF is paused in background tabs, which would leave the list empty.
      if (!pending) { pending = true; setTimeout(() => { pending = false; rebuild(); route(); }, 150); }
    };
    const jobs = [query({ kinds: [30023], authors: [author], limit: 2000 }, { onEvent })];
    // Early recaps were regular notes. They never change, so fetch them once (month by month) and cache them.
    const nr = CFG.noteRecaps;
    const notesKey = nr && `recap-notes-done:${author}:${nr.since}:${nr.until}`;
    const fetchNotes = nr && !load(notesKey);
    if (fetchNotes) {
      jobs.push((async () => {
        const start = Date.parse(nr.since) / 1000, end = Date.parse(nr.until) / 1000, MONTH = 31 * 86400;
        const windows = [];
        for (let since = start; since < end; since += MONTH) windows.push(since);
        for (let i = 0; i < windows.length; i += 3) { // three months at a time
          await Promise.all(windows.slice(i, i + 3).map((since) =>
            query({ kinds: [1], authors: [author], since, until: Math.min(since + MONTH, end), limit: 5000 }, { onEvent, timeout: 12000 })));
        }
      })());
    }
    await Promise.all(jobs);
    ready = true;
    rebuild(); route();
    if (save(CACHE_KEY, [...byD.values()]) && fetchNotes) save(notesKey, true);
    setStatus(recaps.length ? "" : "noArticles", !recaps.length, { f: CFG.titleFilter });
  }
  boot();
})();
