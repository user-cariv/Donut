// Donut Blocker - in-app updates.
//
// How updates reach users:
//  1. Chrome Web Store / Edge Add-ons install: the browser updates the extension
//     automatically. We also ask it to check on a schedule (requestUpdateCheck).
//  2. Direct-download install: we poll UPDATE_URL (a small JSON file you host)
//     and show an "Update available" banner in the popup with a download link.
//
// Host a file at UPDATE_URL like this, and bump "version" whenever you ship:
//   {
//     "version": "1.0.1",
//     "notes": "Better YouTube ad blocking",
//     "download": "https://example.com/donut-blocker.zip"
//   }

const RELEASE_ROOT = "https://user-cariv.github.io/Donut-Studio/ad-blocker/extension/";
const UPDATE_URL = RELEASE_ROOT + "update.json";
const CHECK_EVERY_MINUTES = 360; // 6 hours

function newer(a, b) {
  const x = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const y = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

async function checkForUpdate() {
  const current = chrome.runtime.getManifest().version;
  let installType;
  try {
    installType = (await chrome.management.getSelf()).installType;
  } catch {}

  // Store installs: let the browser fetch and apply updates itself.
  if (installType && installType !== "development") {
    try {
      const { status, version } = await chrome.runtime.requestUpdateCheck();
      if (status === "update_available" && version && newer(version, current)) {
        await chrome.storage.local.set({ update: { version, store: true } });
      } else if (status === "no_update") {
        await chrome.storage.local.remove("update");
      }
    } catch {}
    return;
  }

  // Direct installs: compare against the hosted update.json.
  try {
    const res = await fetch(UPDATE_URL, { cache: "no-store", redirect: "error" });
    if (!res.ok) return;
    const info = await res.json();
    const download = String(info.download || "");
    if (/^\d+(\.\d+){1,3}$/.test(info.version) && newer(info.version, current) &&
      download.startsWith(RELEASE_ROOT) && /^donut-adblocker-[\d.]+\.zip$/.test(download.slice(RELEASE_ROOT.length))) {
      await chrome.storage.local.set({
        update: {
          version: info.version,
          notes: info.notes || "",
          download,
          store: false
        }
      });
    } else {
      await chrome.storage.local.remove("update");
    }
  } catch (e) {}
}

function scheduleUpdates() {
  chrome.alarms.create("donut-update-check", {
    delayInMinutes: 1,
    periodInMinutes: CHECK_EVERY_MINUTES
  });
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "donut-update-check") checkForUpdate();
});

chrome.runtime.onUpdateAvailable.addListener(({ version }) => {
  chrome.storage.local.set({ update: { version, store: true } });
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.remove("update");
  scheduleUpdates();
  await checkForUpdate();
});
chrome.runtime.onStartup.addListener(scheduleUpdates);
