async function retireAutomaticCapture() {
  const records = await chrome.storage.local.get(null);
  const keys = Object.keys(records).filter(key => /^browser-download-\d+$/.test(key));
  if (chrome.downloads) {
    for (const key of keys) {
      const id = Number(key.slice("browser-download-".length));
      const [download] = await chrome.downloads.search({ id });
      if (download?.state === "in_progress" && download.paused)
        await chrome.downloads.resume(id);
      await chrome.storage.local.remove(key);
    }
    await chrome.permissions.remove({ permissions: ["downloads"] });
  }
  await chrome.storage.local.remove("captureSettings");
}
