(() => {
  const config = window.DONUT_SUPABASE_CONFIG;
  const status = document.querySelector("#analytics-status");
  const form = document.querySelector("#analytics-login");
  const results = document.querySelector("#analytics-results");
  const rows = document.querySelector("#analytics-rows");
  const releaseRows = document.querySelector("#release-download-rows");
  const releaseStatus = document.querySelector("#release-download-status");
  if (!config?.publishableKey || !window.supabase) {
    status.textContent = "The sign-in service is unavailable.";
    return;
  }
  const client = window.supabase.createClient(config.url, config.publishableKey, {
    auth: { storageKey: "donut-auth", detectSessionInUrl: false }
  });
  const productNames = { convert: "Donut Converts", island: "Donut Island",
    boost: "Donut Boosts", "ad-blocker": "Donut AdBlocker" };
  const platformNames = { windows: "Windows", macos: "macOS", android: "Android",
    "browser-extension": "Browser extension" };
  const numbers = new Intl.NumberFormat();
  let loadId = 0;

  function assetCategory(name, isConvertRepo) {
    const raw = name.toLowerCase();
    const normalized = raw.replace(/[^a-z0-9]/g, "");
    const product = normalized.includes("donutisland") ? "island"
      : normalized.includes("donutboost") ? "boost"
      : /donut(?:ad)?blocker/.test(normalized) ? "ad-blocker"
      : normalized.includes("donutconvert") || isConvertRepo || normalized.includes("installdonutmacos") ? "convert"
      : null;
    if (!product) return null;
    const platform = /\.(exe|msi)$/.test(raw) ? "windows"
      : /\.(dmg|pkg)$/.test(raw) ? "macos"
      : /\.apk$/.test(raw) ? "android"
      : /\.zip$/.test(raw) && /chrome|extension/.test(raw) ? "browser-extension"
      : null;
    return platform ? [product, platform] : null;
  }

  async function releaseDownloads(id) {
    try {
      const totals = new Map();
      for (const repo of ["Donut-Studio", "Donut-Convert"]) {
        const query = "https://api.github.com/repos/user-cariv/" + repo + "/releases?per_page=100&page=";
        for (let page = 1; ; page++) {
          if (id !== loadId) return;
          const response = await fetch(query + page);
          if (!response.ok) throw new Error("GitHub counts unavailable");
          for (const release of await response.json()) {
            for (const asset of release.assets) {
              const category = assetCategory(asset.name, repo === "Donut-Convert");
              if (!category) continue;
              const key = category.join("/");
              totals.set(key, (totals.get(key) ?? 0) + asset.download_count);
            }
          }
          if (!response.headers.get("Link")?.includes('rel="next"')) break;
        }
      }
      if (id !== loadId) return;
      for (const [key, total] of [...totals].sort(([a], [b]) => a.localeCompare(b))) {
        const [product, platform] = key.split("/");
        const tr = document.createElement("tr");
        for (const value of [productNames[product], platformNames[platform], numbers.format(total)]) {
          tr.insertCell().textContent = value;
        }
        releaseRows.append(tr);
      }
      releaseStatus.textContent = "These counts include recognized files hosted on GitHub Releases, including updates.";
    } catch {
      if (id === loadId) releaseStatus.textContent = "GitHub’s download totals are unavailable right now.";
    }
  }

  async function refresh() {
    const id = ++loadId;
    results.hidden = true;
    rows.replaceChildren();
    releaseRows.replaceChildren();
    const { data: { session } } = await client.auth.getSession();
    if (id !== loadId) return;
    form.hidden = !!session;
    if (!session) {
      status.textContent = "Sign in with an approved Donut Studio account.";
      return;
    }
    status.textContent = "Loading analytics…";
    const { data, error } = await client.rpc("read_donut_analytics");
    if (id !== loadId) return;
    if (error) {
      status.textContent = error.code === "42501"
        ? "This Donut Studio account does not have analytics access."
        : "Analytics data is unavailable. Please try again later.";
      results.hidden = false;
      return;
    }
    for (const row of data) {
      const tr = document.createElement("tr");
      for (const value of [productNames[row.product], platformNames[row.platform], row.version || "Unknown",
        numbers.format(row.downloads_30d), numbers.format(row.active_7d), numbers.format(row.active_30d)]) {
        tr.insertCell().textContent = value;
      }
      rows.append(tr);
    }
    status.textContent = data.length ? "" : "No events reported yet.";
    results.hidden = false;
    releaseStatus.textContent = "Loading GitHub release downloads…";
    void releaseDownloads(id);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const inputs = new FormData(form);
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      const { error } = await client.auth.signInWithPassword({
        email: String(inputs.get("email")).trim(), password: String(inputs.get("password"))
      });
      form.elements.password.value = "";
      if (error) status.textContent = "Sign-in failed. Check your email and password.";
      else await refresh();
    } finally { button.disabled = false; }
  });
  document.querySelector("#analytics-refresh").addEventListener("click", refresh);
  document.querySelector("#analytics-logout").addEventListener("click", async () => {
    await client.auth.signOut({ scope: "local" });
    await refresh();
  });
  client.auth.onAuthStateChange(() => setTimeout(refresh, 0));
})();
