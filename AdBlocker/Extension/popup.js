const $ = (id) => document.getElementById(id);
const fmt = (n) => (n || 0).toLocaleString();
const TOGGLES = ["enabled", "ads", "trackers", "youtube", "cosmetic",
  "cookies", "antiadblock", "social", "params", "fingerprint"];

function isNewerVersion(candidate, current) {
  if (!/^\d+(\.\d+){1,3}$/.test(candidate)) return false;
  const next = candidate.split(".").map(Number);
  const running = current.split(".").map(Number);
  for (let i = 0; i < Math.max(next.length, running.length); i++) {
    if ((next[i] || 0) !== (running[i] || 0)) return (next[i] || 0) > (running[i] || 0);
  }
  return false;
}

async function init() {
  const s = await chrome.storage.local.get({
    enabled: true, ads: true, trackers: true, youtube: true, cosmetic: true,
    cookies: true, antiadblock: true, social: false, params: true, fingerprint: false,
    whitelist: [], pauseUntil: 0, total: 0, todayKey: "", today: 0, update: null
  });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = "";
  try {
    const u = new URL(tab.url);
    if (/^https?:$/.test(u.protocol)) host = u.hostname.replace(/^www\./, "");
  } catch (e) {}

  let pauseUntil = s.pauseUntil || 0;

  function paint() {
    const on = $("enabled").checked;
    const paused = pauseUntil > Date.now();
    $("card").classList.toggle("off", !on);
    $("status").textContent = !on ? "Off" : paused ? "Paused" : "Protection on";
    $("pauseIdle").hidden = paused;
    $("pauseOn").hidden = !paused;
    if (paused) {
      $("pauseUntil").textContent = new Date(pauseUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
  }

  for (const key of TOGGLES) {
    $(key).checked = !!s[key];
    $(key).addEventListener("change", () => {
      chrome.storage.local.set({ [key]: $(key).checked });
      paint();
    });
  }

  // Pause for a while
  document.querySelectorAll("[data-min]").forEach((b) =>
    b.addEventListener("click", () => {
      pauseUntil = Date.now() + Number(b.dataset.min) * 60000;
      chrome.storage.local.set({ pauseUntil });
      paint();
    })
  );
  $("resume").addEventListener("click", () => {
    pauseUntil = 0;
    chrome.storage.local.set({ pauseUntil: 0 });
    paint();
  });
  paint();

  // Per-site switch (checked = blocking on this site)
  if (host) {
    $("host").textContent = host;
    $("site").checked = !s.whitelist.includes(host);
    $("site").addEventListener("change", async () => {
      const cur = (await chrome.storage.local.get({ whitelist: [] })).whitelist;
      const next = $("site").checked ? cur.filter((d) => d !== host) : [...new Set([...cur, host])];
      chrome.storage.local.set({ whitelist: next });
    });
  } else {
    $("host").textContent = "This page";
    $("siteNote").textContent = "Not available here";
    $("site").disabled = true;
    $("pick").disabled = true;
  }

  // Element picker and settings
  $("pick").addEventListener("click", async () => {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["picker.js"] });
      window.close();
    } catch (e) {
      $("pick").textContent = "Can't pick here";
    }
  });
  $("open").addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  let bundleUpdateAvailable = false;
  try {
    const bundleVersionResponse = await fetch(chrome.runtime.getURL("bundle-version.txt"), { cache: "no-store" });
    if (bundleVersionResponse.ok) {
      const bundleVersion = (await bundleVersionResponse.text()).trim();
      const currentVersion = chrome.runtime.getManifest().version;
      if (isNewerVersion(bundleVersion, currentVersion)) {
        bundleUpdateAvailable = true;
        $("update").hidden = true;
        $("reloadExtension").hidden = false;
        $("reloadVersion").textContent = "Version " + bundleVersion + " is ready from the app install folder.";
        $("reloadExtension").addEventListener("click", () => chrome.runtime.reload());
      }
    }
  } catch (error) {
    console.warn("Could not check for an app-bundled extension update.", error);
  }

  // In-app update banner
  const update = s.update;
  if (!bundleUpdateAvailable && update && update.version) {
    $("update").hidden = false;
    $("updateTitle").textContent = "Update available · v" + update.version;
    $("updateNotes").textContent = update.store
      ? "Restart to apply the browser update."
      : "Download the ZIP, replace the files in your existing extension folder, then click Reload in your browser’s extension settings.";
    if (update.store) {
      $("updateBtn").textContent = "Restart";
      $("update").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.reload(); });
    } else if (update.download) {
      $("update").href = update.download;
    } else {
      $("update").hidden = true;
    }
  }

  // Stats
  const todayKey = new Date().toLocaleDateString("en-CA");
  $("total").textContent = fmt(s.total);
  $("today").textContent = fmt(s.todayKey === todayKey ? s.today : 0);

  try {
    const info = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab.id });
    $("pageCount").textContent = fmt(info.rulesMatchedInfo.length);
  } catch (e) {
    $("pageCount").textContent = "–";
  }

  chrome.storage.onChanged.addListener((ch) => {
    if (ch.total) $("total").textContent = fmt(ch.total.newValue);
    if (ch.today) $("today").textContent = fmt(ch.today.newValue);
  });
}

init();
