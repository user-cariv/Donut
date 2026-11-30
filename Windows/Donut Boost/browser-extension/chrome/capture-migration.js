async function retireAutomaticCapture() {
  const records = await chrome.storage.local.get(null);
  const keys = Object.keys(records).filter(key => /^browser-download-\d+$/.test(key));
  await chrome.storage.local.remove("captureSettings");
  if (chrome.downloads) {
    let incomplete = false;
    for (const key of keys) {
      try {
        const id = Number(key.slice("browser-download-".length));
        const [download] = await chrome.downloads.search({ id });
        if (download?.state === "in_progress" && download.paused)
          await chrome.downloads.resume(id);
        await chrome.storage.local.remove(key);
      } catch (error) {
        incomplete = true;
        console.warn("Could not restore a previously captured download:", error.message);
      }
    }
    if (!incomplete) await chrome.permissions.remove({ permissions: ["downloads"] });
  }
}
