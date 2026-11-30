importScripts("handoff.js", "capture-migration.js");

const MENU_SEND = "donutboost-send";
const MENU_TITLE = "Send to Donut Boost";
let captureMigration;

function restoreOldBrowserDownloads() {
  captureMigration ??= retireAutomaticCapture()
    .catch(error => console.warn("Could not restore previously captured downloads:", error.message))
    .finally(() => { captureMigration = undefined; });
}

chrome.runtime.onInstalled.addListener(() => {
  restoreOldBrowserDownloads();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SEND,
      title: MENU_TITLE,
      contexts: ["link", "image", "video", "audio", "page"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    });
  });
});
chrome.runtime.onStartup.addListener(restoreOldBrowserDownloads);

function isYouTubeVideo(value) {
  if (!/^https?:\/\//i.test(value ?? "")) return false;
  let url;
  try { url = new URL(value); }
  catch { return false; }
  if (url.hostname === "youtu.be") return /^\/[\w-]{11}\/?$/.test(url.pathname);
  return ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)
    && (url.pathname === "/watch" && /^[\w-]{11}$/.test(url.searchParams.get("v") ?? "")
      || /^\/(shorts|live|embed)\/[\w-]{11}\/?$/.test(url.pathname));
}

function contextDownloadUrl(info) {
  if (isYouTubeVideo(info.linkUrl)) return info.linkUrl;
  if (info.mediaType === "video") {
    const videoPage = [info.frameUrl, info.pageUrl].find(isYouTubeVideo);
    if (videoPage) return videoPage;
  }
  if (info.mediaType) {
    if (/^https?:\/\//i.test(info.srcUrl ?? "")) return info.srcUrl;
    return info.linkUrl;
  }
  return info.linkUrl ?? info.pageUrl;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_SEND || !Number.isInteger(tab?.id) || tab.id < 0) return;
  const tabId = tab.id;
  try {
    const value = contextDownloadUrl(info);
    if (!value && info.mediaType)
      throw new Error("This media has no direct download link. Use the site's download option.");
    await sendToDonutBoost(value, tabId);
    await Promise.allSettled([
      chrome.action.setBadgeText({ tabId, text: "" }),
      chrome.action.setTitle({ tabId, title: MENU_TITLE }),
    ]);
  } catch (error) {
    await Promise.allSettled([
      chrome.action.setBadgeText({ tabId, text: "!" }),
      chrome.action.setTitle({ tabId, title: error.message }),
    ]);
  }
});
