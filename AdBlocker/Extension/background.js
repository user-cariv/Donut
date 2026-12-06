// Donut Blocker - background service worker (Manifest V3)

importScripts("updater.js", "lists.js");

const DEFAULTS = {
  enabled: true,
  ads: true,
  trackers: true,
  youtube: true,
  cosmetic: true,
  cookies: true,
  antiadblock: true,
  social: false,
  params: true,
  fingerprint: false,
  lists: { easylist: false, easyprivacy: false },
  whitelist: [],
  customDomains: "",
  hidden: {},
  pauseUntil: 0,
  total: 0,
  todayKey: "",
  today: 0,
  history: {},
  topDomains: {}
};

const dnr = chrome.declarativeNetRequest;
const RULE_ALLOW = [1, 999];
const RULE_CUSTOM = [1000, 9999];
const RULE_LISTS = [10000, 40000];

const APPLY_KEYS = [
  "enabled", "ads", "trackers", "social", "params", "fingerprint", "antiadblock",
  "whitelist", "customDomains", "pauseUntil", "listRules"
];

async function getSettings() {
  const s = await chrome.storage.local.get(DEFAULTS);
  s.lists = { ...DEFAULTS.lists, ...(s.lists || {}) };
  return s;
}

// ---------- Applying settings to Chrome ----------

let queue = Promise.resolve();
function apply() {
  queue = queue.then(doApply).catch((e) => console.error("apply failed", e));
  return queue;
}

async function replaceRange(range, rules) {
  const existing = await dnr.getDynamicRules();
  const remove = existing.filter((r) => r.id >= range[0] && r.id <= range[1]).map((r) => r.id);
  if (remove.length) await dnr.updateDynamicRules({ removeRuleIds: remove });
  return addSafely(rules);
}

// A single bad rule makes Chrome reject the whole batch, so split until the bad ones drop out.
async function addSafely(rules) {
  if (!rules.length) return 0;
  try {
    await dnr.updateDynamicRules({ addRules: rules });
    return rules.length;
  } catch (e) {
    if (rules.length === 1) return 0;
    const mid = rules.length >> 1;
    return (await addSafely(rules.slice(0, mid))) + (await addSafely(rules.slice(mid)));
  }
}

function parseCustom(text) {
  const rules = [];
  let id = RULE_CUSTOM[0];
  for (let line of String(text || "").split("\n")) {
    line = line.trim();
    if (!line || line[0] === "#" || line[0] === "!") continue;
    let filter = line;
    if (!/[\/*^|]/.test(filter)) filter = "||" + filter.replace(/^https?:\/\//, "") + "^";
    rules.push({ id: id++, priority: 1, action: { type: "block" }, condition: { urlFilter: filter } });
    if (id > RULE_CUSTOM[1]) break;
  }
  return rules;
}

function buildListRules(listRules) {
  const out = [];
  let id = RULE_LISTS[0];
  for (const r of listRules) {
    const condition = { urlFilter: r.p };
    if (r.t && r.t.length) condition.resourceTypes = r.t;
    if (r.tp) condition.domainType = "thirdParty";
    out.push({ id: id++, priority: 1, action: { type: "block" }, condition });
    if (id > RULE_LISTS[1]) break;
  }
  return out;
}

async function syncScripts(s, on) {
  try {
    const defs = [
      ["donut-fp", "fingerprint.js", on && s.fingerprint],
      ["donut-aab", "antiadblock.js", on && s.antiadblock]
    ];
    const reg = await chrome.scripting.getRegisteredContentScripts();
    const have = new Set(reg.map((r) => r.id));
    for (const [id, file, want] of defs) {
      if (want && !have.has(id)) {
        await chrome.scripting.registerContentScripts([{
          id, js: [file], matches: ["<all_urls>"], runAt: "document_start",
          allFrames: true, world: "MAIN", persistAcrossSessions: true
        }]);
      } else if (!want && have.has(id)) {
        await chrome.scripting.unregisterContentScripts({ ids: [id] });
      }
    }
  } catch (e) {
    console.error("script sync failed", e);
  }
}

async function doApply() {
  const s = await getSettings();
  const paused = s.pauseUntil > Date.now();
  const on = s.enabled && !paused;

  const enable = [];
  const disable = [];
  const set = (id, v) => (v ? enable : disable).push(id);
  set("ads", on && s.ads);
  set("trackers", on && s.trackers);
  set("social", on && s.social);
  set("params", on && s.params);
  await dnr.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });

  const allow = (s.whitelist || []).slice(0, 900).map((domain, i) => ({
    id: i + 1,
    priority: 2,
    action: { type: "allowAllRequests" },
    condition: { requestDomains: [domain], resourceTypes: ["main_frame", "sub_frame"] }
  }));
  await replaceRange(RULE_ALLOW, allow);
  await replaceRange(RULE_CUSTOM, on ? parseCustom(s.customDomains) : []);

  let listRules = [];
  if (on && (s.lists.easylist || s.lists.easyprivacy)) {
    const stored = await chrome.storage.local.get({ listRules: [] });
    listRules = buildListRules(stored.listRules);
  }
  await replaceRange(RULE_LISTS, listRules);

  await syncScripts(s, on);
  chrome.action.setTitle({
    title: !s.enabled ? "Donut Blocker (off)" : paused ? "Donut Blocker (paused)" : "Donut Blocker"
  });
}

function refreshLists() {
  return updateLists().catch((e) => console.error("list update failed", e)).then(apply);
}

function schedulePause(until) {
  chrome.alarms.clear("donut-resume");
  if (until > Date.now()) chrome.alarms.create("donut-resume", { when: until });
}

function scheduleLists() {
  chrome.alarms.create("donut-lists", { delayInMinutes: 5, periodInMinutes: 1440 });
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "donut-resume") apply();
  if (a.name === "donut-lists") refreshLists();
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  if (ch.pauseUntil) schedulePause(ch.pauseUntil.newValue || 0);
  if (ch.lists) { refreshLists(); return; }
  if (APPLY_KEYS.some((k) => k in ch)) apply();
});

chrome.runtime.onMessage.addListener((m, sender, send) => {
  // Only our own pages (popup, settings) may ask for this; page scripts must not.
  if (!sender || sender.id !== chrome.runtime.id || sender.tab) return;
  if (m && m.type === "updateLists") {
    refreshLists()
      .then(() => chrome.storage.local.get({ listsInfo: null }))
      .then((r) => send(r.listsInfo));
    return true;
  }
});

// ---------- Install / startup ----------

function buildMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "donut-pick", title: "Hide this element with Donut Blocker", contexts: ["all"] });
    chrome.contextMenus.create({ id: "donut-allow", title: "Pause Donut Blocker on this site", contexts: ["page"] });
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(null);
  await chrome.storage.local.set({ ...DEFAULTS, ...current });
  await dnr.setExtensionActionOptions({ displayActionCountAsBadgeText: true });
  chrome.action.setBadgeBackgroundColor({ color: "#ff9f0a" });
  buildMenus();
  scheduleLists();
  const s = await getSettings();
  schedulePause(s.pauseUntil);
  await apply();
});

chrome.runtime.onStartup.addListener(async () => {
  chrome.action.setBadgeBackgroundColor({ color: "#ff9f0a" });
  scheduleLists();
  const s = await getSettings();
  schedulePause(s.pauseUntil);
  apply();
});

// ---------- Context menu and keyboard shortcuts ----------

async function startPicker(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["picker.js"] });
  } catch (e) {}
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab) return;
  if (info.menuItemId === "donut-pick") startPicker(tab.id);
  if (info.menuItemId === "donut-allow") {
    try {
      const host = new URL(tab.url).hostname.replace(/^www\./, "");
      const s = await chrome.storage.local.get({ whitelist: [] });
      if (!s.whitelist.includes(host)) await chrome.storage.local.set({ whitelist: [...s.whitelist, host] });
    } catch (e) {}
  }
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd === "toggle-protection") {
    const s = await chrome.storage.local.get({ enabled: true });
    chrome.storage.local.set({ enabled: !s.enabled });
  }
  if (cmd === "pick-element") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) startPicker(tab.id);
  }
});

// ---------- Statistics ----------
// onRuleMatchedDebug only fires for extensions loaded unpacked.

let pending = 0;
let pendingDomains = {};
let timer = null;

if (dnr.onRuleMatchedDebug) {
  dnr.onRuleMatchedDebug.addListener((info) => {
    pending++;
    try {
      const host = new URL(info.request.url).hostname.replace(/^www\./, "");
      pendingDomains[host] = (pendingDomains[host] || 0) + 1;
    } catch (e) {}
    if (!timer) timer = setTimeout(flush, 1500);
  });
}

async function flush() {
  timer = null;
  const n = pending;
  const domains = pendingDomains;
  pending = 0;
  pendingDomains = {};
  if (!n) return;

  const s = await chrome.storage.local.get({ total: 0, todayKey: "", today: 0, history: {}, topDomains: {} });
  const key = new Date().toLocaleDateString("en-CA");

  const history = { ...s.history, [key]: (s.history[key] || 0) + n };
  const days = Object.keys(history).sort();
  while (days.length > 45) delete history[days.shift()];

  const top = { ...s.topDomains };
  for (const [h, c] of Object.entries(domains)) top[h] = (top[h] || 0) + c;
  let topDomains = top;
  const entries = Object.entries(top);
  if (entries.length > 300) {
    entries.sort((a, b) => b[1] - a[1]);
    topDomains = Object.fromEntries(entries.slice(0, 300));
  }

  await chrome.storage.local.set({
    total: s.total + n,
    todayKey: key,
    today: (s.todayKey === key ? s.today : 0) + n,
    history,
    topDomains
  });
}
