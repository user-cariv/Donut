const $ = (id) => document.getElementById(id);
const fmt = (n) => (n || 0).toLocaleString();

const SYNC_TOGGLES = ["enabled", "ads", "trackers", "youtube", "cosmetic", "cookies",
  "antiadblock", "social", "params", "fingerprint", "lists"];

// ---------- Tabs ----------
document.querySelectorAll("nav button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === b.dataset.tab));
    try { history.replaceState(null, "", "#" + b.dataset.tab); } catch (e) {}
  })
);
{
  const want = location.hash.slice(1);
  const btn = document.querySelector(`nav button[data-tab="${want}"]`);
  if (btn) btn.click();
}

function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

// ---------- Dashboard ----------
function formatData(n) {
  const mb = (n * 50) / 1024;
  return mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : Math.round(mb) + " MB";
}
function formatTime(n) {
  const s = Math.round(n * 0.06);
  if (s < 60) return s + " s";
  const m = Math.round(s / 60);
  return m < 60 ? m + " min" : (m / 60).toFixed(1) + " h";
}

function renderDash(s) {
  const key = new Date().toLocaleDateString("en-CA");
  $("sToday").textContent = fmt(s.todayKey === key ? s.today : 0);
  $("sTotal").textContent = fmt(s.total);
  $("sData").textContent = formatData(s.total);
  $("sTime").textContent = formatTime(s.total);

  const chart = $("chart");
  clear(chart);
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push({ key: d.toLocaleDateString("en-CA"), label: d.toLocaleDateString([], { weekday: "short" }).slice(0, 2) });
  }
  const max = Math.max(1, ...days.map((d) => s.history[d.key] || 0));
  for (const d of days) {
    const v = s.history[d.key] || 0;
    const col = document.createElement("div");
    col.className = "col";
    col.title = `${d.key}: ${fmt(v)} blocked`;
    const em = document.createElement("em");
    em.textContent = v ? (v >= 1000 ? (v / 1000).toFixed(1) + "k" : v) : "";
    const bar = document.createElement("i");
    bar.style.height = Math.max(2, (v / max) * 100) + "%";
    const lab = document.createElement("span");
    lab.textContent = d.label;
    col.append(em, bar, lab);
    chart.appendChild(col);
  }

  const top = $("top");
  clear(top);
  const entries = Object.entries(s.topDomains || {}).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (!entries.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "Nothing recorded yet. Browse a few pages and check back.";
    top.appendChild(li);
  }
  const topMax = entries.length ? entries[0][1] : 1;
  for (const [host, n] of entries) {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = host;
    const sp = document.createElement("span");
    sp.textContent = fmt(n);
    const bar = document.createElement("div");
    bar.className = "bar";
    const i = document.createElement("i");
    i.style.width = (n / topMax) * 100 + "%";
    bar.appendChild(i);
    li.append(b, sp, bar);
    top.appendChild(li);
  }
}

// ---------- Filter lists ----------
function renderLists(s) {
  $("easylist").checked = !!s.lists.easylist;
  $("easyprivacy").checked = !!s.lists.easyprivacy;
  const info = s.listsInfo;
  $("lNet").textContent = info ? fmt(info.net) : "0";
  $("lCos").textContent = info ? fmt(info.cosmetic) : "0";
  $("lWhen").textContent = info && info.updated ? new Date(info.updated).toLocaleString() : "Never";
  $("lMsg").textContent = info && info.errors && info.errors.length ? "Couldn't download: " + info.errors.join(", ") : "";
}

for (const id of ["easylist", "easyprivacy"]) {
  $(id).addEventListener("change", async () => {
    const s = await chrome.storage.local.get({ lists: {} });
    chrome.storage.local.set({ lists: { ...s.lists, [id]: $(id).checked } });
    $("lMsg").textContent = "Updating…";
  });
}
$("lUpdate").addEventListener("click", () => {
  $("lUpdate").disabled = true;
  $("lMsg").textContent = "Downloading…";
  chrome.runtime.sendMessage({ type: "updateLists" }, () => {
    $("lUpdate").disabled = false;
    $("lMsg").textContent = "Done";
  });
});

// ---------- Allowed sites ----------
function renderSites(s) {
  const ul = $("siteList");
  clear(ul);
  if (!s.whitelist.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "No allowed sites.";
    ul.appendChild(li);
  }
  for (const d of s.whitelist) {
    const li = document.createElement("li");
    const code = document.createElement("span");
    code.textContent = d;
    const x = document.createElement("button");
    x.textContent = "×";
    x.title = "Remove";
    x.addEventListener("click", async () => {
      const cur = (await chrome.storage.local.get({ whitelist: [] })).whitelist;
      chrome.storage.local.set({ whitelist: cur.filter((v) => v !== d) });
    });
    li.append(code, x);
    ul.appendChild(li);
  }
}
$("siteAdd").addEventListener("click", async () => {
  let v = $("siteInput").value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  if (!v || !v.includes(".")) return;
  const cur = (await chrome.storage.local.get({ whitelist: [] })).whitelist;
  if (!cur.includes(v)) chrome.storage.local.set({ whitelist: [...cur, v] });
  $("siteInput").value = "";
});
$("siteInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("siteAdd").click(); });

// ---------- Custom rules ----------
let customLoaded = false;
$("customSave").addEventListener("click", async () => {
  await chrome.storage.local.set({ customDomains: $("customText").value });
  $("customMsg").textContent = "Saved";
  setTimeout(() => ($("customMsg").textContent = ""), 2000);
});

// ---------- Hidden elements ----------
function renderHidden(s) {
  const ul = $("hiddenList");
  clear(ul);
  const hosts = Object.keys(s.hidden || {}).filter((h) => s.hidden[h].length);
  if (!hosts.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "You haven't hidden any elements yet.";
    ul.appendChild(li);
  }
  for (const h of hosts) {
    const head = document.createElement("li");
    const g = document.createElement("span");
    g.className = "grp";
    g.textContent = h;
    head.appendChild(g);
    ul.appendChild(head);
    for (const sel of s.hidden[h]) {
      const li = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = sel;
      code.title = sel;
      const x = document.createElement("button");
      x.textContent = "×";
      x.title = "Show this element again";
      x.addEventListener("click", async () => {
        const cur = (await chrome.storage.local.get({ hidden: {} })).hidden;
        cur[h] = (cur[h] || []).filter((v) => v !== sel);
        if (!cur[h].length) delete cur[h];
        chrome.storage.local.set({ hidden: cur });
      });
      li.append(code, x);
      ul.appendChild(li);
    }
  }
}

// ---------- Sync ----------
function syncMsg(t) { $("syncMsg").textContent = t; }
$("syncUp").addEventListener("click", async () => {
  try {
    const s = await chrome.storage.local.get([...SYNC_TOGGLES, "whitelist", "customDomains", "hidden"]);
    const toggles = {};
    for (const k of SYNC_TOGGLES) if (k in s) toggles[k] = s[k];
    await chrome.storage.sync.set({
      donut_toggles: toggles,
      donut_whitelist: s.whitelist || [],
      donut_custom: s.customDomains || "",
      donut_hidden: s.hidden || {}
    });
    syncMsg("Saved to your account.");
  } catch (e) {
    syncMsg("Couldn't sync (too much data or not signed in).");
  }
});
$("syncDown").addEventListener("click", async () => {
  try {
    const r = await chrome.storage.sync.get(["donut_toggles", "donut_whitelist", "donut_custom", "donut_hidden"]);
    if (!r.donut_toggles) { syncMsg("Nothing saved yet."); return; }
    // Synced data is untrusted: keep only well-formed values.
    const okSel = (x) => typeof x === "string" && x.length < 400 && !/[{}\r\n]|\/\*|\*\//.test(x);
    const hidden = {};
    for (const [h, list] of Object.entries(r.donut_hidden || {})) {
      if (typeof h === "string" && Array.isArray(list)) hidden[h] = list.filter(okSel);
    }
    const toggles = {};
    for (const k of SYNC_TOGGLES) if (k in r.donut_toggles) toggles[k] = r.donut_toggles[k];
    await chrome.storage.local.set({
      ...toggles,
      whitelist: (r.donut_whitelist || []).filter((d) => typeof d === "string" && /^[a-z0-9.-]+$/i.test(d)),
      customDomains: typeof r.donut_custom === "string" ? r.donut_custom : "",
      hidden
    });
    customLoaded = false;
    syncMsg("Restored.");
  } catch (e) {
    syncMsg("Couldn't restore.");
  }
});

// ---------- About ----------
$("aVer").textContent = "v" + chrome.runtime.getManifest().version;

// ---------- Load and refresh ----------
async function load() {
  const s = await chrome.storage.local.get({
    total: 0, todayKey: "", today: 0, history: {}, topDomains: {},
    lists: {}, listsInfo: null, whitelist: [], customDomains: "", hidden: {}, update: null
  });
  s.lists = s.lists || {};
  renderDash(s);
  renderLists(s);
  renderSites(s);
  renderHidden(s);
  if (!customLoaded) { $("customText").value = s.customDomains; customLoaded = true; }
  $("aUpd").textContent = s.update ? "v" + s.update.version + " available" : "Up to date";
}

chrome.storage.onChanged.addListener(load);
load();
