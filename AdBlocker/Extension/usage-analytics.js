(() => {
  const checkbox = document.querySelector("#share-usage-statistics");
  const endpoint = "https://qigzqfntaokxnsfcejiy.supabase.co/rest/v1/rpc/record_donut_analytics";
  const defaults = { usageInstallId: "", usageLastDay: "" };
  let pending = false;
  let nextAttempt = 0;

  async function report() {
    if (pending || Date.now() < nextAttempt || chrome.extension.inIncognitoContext) return;
    pending = true;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || tab.incognito) return;
      const state = await chrome.storage.local.get(defaults);
      const day = new Date().toISOString().slice(0, 10);
      if (!state.usageInstallId || state.usageLastDay === day) return;
      nextAttempt = Date.now() + 120_000;
      const response = await fetch(endpoint, {
        method: "POST", keepalive: true, redirect: "error",
        headers: { apikey: "sb_publishable_e4pO853gqnhrfzYp19XCNQ_h6DLr3a0", "Content-Type": "application/json" },
        body: JSON.stringify({ p_kind: "active", p_product: "ad-blocker", p_platform: "browser-extension",
          p_version: chrome.runtime.getManifest().version, p_event_id: state.usageInstallId })
      });
      const current = await chrome.storage.local.get(defaults);
      if (response.ok && current.usageInstallId === state.usageInstallId) {
        await chrome.storage.local.set({ usageLastDay: day });
      }
    } catch {} finally { pending = false; }
  }

  void chrome.storage.local.get(defaults).then((state) => {
    checkbox.checked = Boolean(state.usageInstallId);
    if (checkbox.checked) void report();
  });
  checkbox.addEventListener("change", async () => {
    checkbox.disabled = true;
    try {
      if (checkbox.checked) {
        await chrome.storage.local.set({ usageInstallId: crypto.randomUUID(), usageLastDay: "" });
        void report();
      } else {
        await chrome.storage.local.remove(Object.keys(defaults));
      }
    } finally { checkbox.disabled = false; }
  });
})();
