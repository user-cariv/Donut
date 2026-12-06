// Donut Blocker - community filter lists (EasyList / EasyPrivacy).
// Downloads the lists, converts the safe subset to Chrome declarativeNetRequest rules
// and cosmetic (hide) selectors, and stores them. background.js turns them into rules.

const LIST_URLS = {
  easylist: "https://easylist.to/easylist/easylist.txt",
  easyprivacy: "https://easylist.to/easylist/easyprivacy.txt"
};

const TYPE_MAP = {
  script: "script",
  image: "image",
  stylesheet: "stylesheet",
  object: "object",
  xmlhttprequest: "xmlhttprequest",
  subdocument: "sub_frame",
  ping: "ping",
  media: "media",
  font: "font",
  other: "other",
  websocket: "websocket"
};

const MAX_NET = 20000;   // Chrome allows 30,000 dynamic rules; keep headroom
const MAX_COSM = 4000;

const BAD_SELECTOR = /:-abp-|:has-text|:xpath|:matches-|:remove|\+js\(|:style|:upward|:nth-ancestor|:min-text|:watch-attr/;

function parseList(text, out) {
  for (let line of text.split("\n")) {
    line = line.trim();
    if (!line || line[0] === "!" || line[0] === "[" || line.startsWith("@@")) continue;

    // Cosmetic (element hiding) rules
    const ci = line.indexOf("##");
    if (ci !== -1) {
      if (line.includes("#@#")) continue;
      const hosts = line.slice(0, ci);
      const sel = line.slice(ci + 2);
      if (!sel || sel.length > 200 || BAD_SELECTOR.test(sel)) continue;
      if (/[{}]|\/\*|\*\//.test(sel)) continue;          // never let a list inject its own CSS
      if (!hosts) {
        if (out.generic.length < MAX_COSM) out.generic.push(sel);
      } else if (!hosts.includes("~") && out.hostCount < MAX_COSM) {
        for (const h of hosts.split(",")) (out.hosts[h] = out.hosts[h] || []).push(sel);
        out.hostCount++;
      }
      continue;
    }
    if (line.includes("#?#") || line.includes("#$#") || line.includes("#%#") || line.includes("#@")) continue;

    // Network rules: only the safe, common "||domain^..." form
    if (!line.startsWith("||")) continue;
    let pattern = line;
    let opts = "";
    const di = line.lastIndexOf("$");
    if (di !== -1) {
      pattern = line.slice(0, di);
      opts = line.slice(di + 1);
    }
    if (pattern.length < 6 || /[^\x21-\x7e]/.test(pattern)) continue;

    const types = [];
    let third = false;
    let ok = true;
    if (opts) {
      for (const o of opts.split(",")) {
        if (o === "third-party" || o === "3p") third = true;
        else if (TYPE_MAP[o]) types.push(TYPE_MAP[o]);
        else { ok = false; break; }
      }
    }
    if (!ok) continue;

    if (out.net.length < MAX_NET) {
      const key = pattern + "|" + types.join() + "|" + third;
      if (!out.seen.has(key)) {
        out.seen.add(key);
        out.net.push({ p: pattern, t: types, tp: third });
      }
    }
  }
}

async function updateLists() {
  const s = await chrome.storage.local.get({ lists: {} });
  const out = { net: [], generic: [], hosts: {}, hostCount: 0, seen: new Set() };
  const errors = [];
  let loaded = 0;
  let wanted = 0;

  for (const [key, url] of Object.entries(LIST_URLS)) {
    if (!s.lists[key]) continue;
    wanted++;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      parseList(await res.text(), out);
      loaded++;
    } catch (e) {
      errors.push(key);
    }
  }

  if (wanted === 0) {
    await chrome.storage.local.set({
      listRules: [],
      listCosmetic: { generic: [], hosts: {} },
      listsInfo: { updated: Date.now(), net: 0, cosmetic: 0, errors: [] }
    });
    return;
  }
  if (loaded === 0) {
    // Nothing downloaded: keep whatever we had, just report the error.
    const old = await chrome.storage.local.get({ listsInfo: {} });
    await chrome.storage.local.set({ listsInfo: { ...old.listsInfo, errors, failedAt: Date.now() } });
    return;
  }
  await chrome.storage.local.set({
    listRules: out.net,
    listCosmetic: { generic: out.generic, hosts: out.hosts },
    listsInfo: {
      updated: Date.now(),
      net: out.net.length,
      cosmetic: out.generic.length + out.hostCount,
      errors
    }
  });
}
