(() => {
  const status = document.createElement("p");
  status.className = "product-download-toast";
  status.setAttribute("role", "status");
  status.hidden = true;
  document.body.append(status);

  let dismissTimer;
  function countDownload(link) {
    const config = window.DONUT_SUPABASE_CONFIG;
    const product = document.body.dataset.analyticsProduct;
    const label = link.querySelector("strong")?.textContent.trim();
    const platform = { Windows: "windows", macOS: "macos", Android: "android",
      "Browser extension": "browser-extension", "Chrome extension": "browser-extension" }[label];
    if (!product || !platform) return;
    const parsedUrl = new URL(link.href);
    const version = (parsedUrl.pathname.match(/(?:^|[\/-])v?(\d+\.\d+(?:\.\d+){0,2})(?=[\/.]|$)/)?.[1]
      || parsedUrl.searchParams.get("v")?.match(/^(\d+\.\d+(?:\.\d+){0,2})$/)?.[1]
      || "");
    void window.DonutAccount?.trackApp?.(product, platform, "download_click", version);
    if (!config?.publishableKey) return;
    void fetch(config.url + "/rest/v1/rpc/record_donut_analytics", {
      method: "POST", keepalive: true,
      headers: { apikey: config.publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify({ p_kind: "download_click", p_product: product, p_platform: platform,
        p_version: version, p_event_id: crypto.randomUUID() })
    }).catch(() => {});
  }

  document.addEventListener("click", (event) => {
    const download = event.target.closest("a.product-download-row, a.download-choice");
    if (!download || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    countDownload(download);
    clearTimeout(dismissTimer);
    status.hidden = false;
    status.textContent = "Your Donut Studio download is starting\u2026";
    dismissTimer = setTimeout(() => {
      status.textContent = "";
      status.hidden = true;
    }, 3200);
  });
})();
