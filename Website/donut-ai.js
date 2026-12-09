(() => {
  if (!document.body || document.getElementById("donut-ai-root")) return;

  const CHANNEL_NAME = "donut-studio-ai";
  try { localStorage.removeItem("donut-studio-ai-state-v1"); } catch {}
  const YOUTUBE_URL = "https://www.youtube.com/@Meet_Donut";
  const SUPPORT_EMAIL = "meetdonutsupport@gmail.com";
  const GITHUB_URL = "https://github.com/user-cariv/Donut-Studio";
  const WEBSITE_URL = "https://user-cariv.github.io/Donut-Studio/";
  const channel = "BroadcastChannel" in window ? new BroadcastChannel(CHANNEL_NAME) : null;

  const PAGE_META = {
    home: { id: "home", label: "Donut Studio", suggestions: ["All apps overview", "YouTube channel", "Support email", "Boosts pricing"] },
    convert: { id: "convert", label: "Donut Converts", suggestions: ["Supported formats", "Download Converts", "How Shift drop works", "Is it 100% local?"] },
    island: { id: "island", label: "Donut Island", suggestions: ["Supported MacBooks", "Windows setup", "Download Island", "Phone Link & Calendar"] },
    boost: { id: "boost", label: "Donut Boosts", suggestions: ["Pricing & passes", "24h free trial", "iPhone hotspot setup", "Email for code"] },
    "ad-blocker": { id: "ad-blocker", label: "Donut AdBlocker", suggestions: ["What it blocks", "Install extension", "Windows & Mac download", "Support email"] },
    attendance: { id: "attendance", label: "Donut Attendance", suggestions: ["Timetable AI", "Install on phone / iPad", "How sync works", "Where files are stored"] },
    account: { id: "account", label: "Account Settings", suggestions: ["Change username", "Change email / password", "Attendance cloud sync", "Support email"] },
    analytics: { id: "analytics", label: "Analytics", suggestions: ["All apps overview", "GitHub repo", "Support email", "YouTube channel"] }
  };

  function currentPage() {
    if (document.body.classList.contains("attendance-page")) return PAGE_META.attendance;
    if (document.body.hasAttribute("data-account-settings")) return PAGE_META.account;
    const product = document.body.dataset.analyticsProduct;
    if (product && PAGE_META[product]) return PAGE_META[product];
    const parts = location.pathname.split("/").filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const seg = parts[i].toLowerCase().replace(/\.html$/, "");
      if (seg === "index") continue;
      if (PAGE_META[seg]) return PAGE_META[seg];
      if (seg === "account-settings") return PAGE_META.account;
    }
    return PAGE_META.home;
  }

  function usesCleanRoutes() {
    return Boolean(document.querySelector('script[data-clean-path]'));
  }

  function pageHref(cleanPath, htmlFallback) {
    if (/^(?:mailto:|https?:)/i.test(cleanPath)) return cleanPath;
    if (usesCleanRoutes()) {
      try {
        return new URL(cleanPath, document.baseURI).href;
      } catch {
        return cleanPath;
      }
    }
    return htmlFallback;
  }

  function svgEl(tag, attrs, children = []) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    for (const child of children) el.appendChild(child);
    return el;
  }

  function sparkleIcon() {
    return svgEl("svg", { viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": "true" }, [
      svgEl("path", { d: "M12 2.5 14.35 8.65 20.5 11l-6.15 2.35L12 19.5l-2.35-6.15L3.5 11l6.15-2.35L12 2.5Zm6.75 12.75.95 2.45 2.45.95-2.45.95-.95 2.45-.95-2.45-2.45-.95 2.45-.95.95-2.45Z" })
    ]);
  }

  function refreshIcon() {
    return svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, [
      svgEl("path", { d: "M3 12a9 9 0 0 1 15.36-6.36L21 8" }),
      svgEl("path", { d: "M21 3v5h-5" }),
      svgEl("path", { d: "M21 12a9 9 0 0 1-15.36 6.36L3 16" }),
      svgEl("path", { d: "M3 21v-5h5" })
    ]);
  }

  function closeIcon() {
    return svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.2", "stroke-linecap": "round", "aria-hidden": "true" }, [
      svgEl("path", { d: "M6 6l12 12M18 6 6 18" })
    ]);
  }

  function sendIcon() {
    return svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.3", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, [
      svgEl("path", { d: "M12 19V5" }),
      svgEl("path", { d: "m6 11 6-6 6 6" })
    ]);
  }

  function attachmentIcon() {
    return svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, [
      svgEl("path", { d: "M21 11.5 12.5 20a5 5 0 0 1-7.1-7.1l9.2-9.2a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-2.8-2.8l8.1-8.1" })
    ]);
  }

  function welcomeActions() {
    return [
      { label: "Explore Apps", route: "./#apps", fallback: "index.html#apps" },
      { label: "YouTube Channel", external: YOUTUBE_URL },
      { label: "Email Support", external: `mailto:${SUPPORT_EMAIL}` }
    ];
  }

  function defaultState() {
    const page = currentPage();
    return {
      open: false,
      draft: "",
      lastTopic: null,
      updatedAt: Date.now(),
      messages: [
        {
          id: "welcome",
          role: "assistant",
          pageLabel: page.label,
          text: "Hi! I’m Donut AI — synced across every Donut Studio page. Ask me for our apps, downloads, setup steps, YouTube channel, support email, or anything about Donut Studio.",
          actions: welcomeActions()
        }
      ]
    };
  }

  function normalizeState(parsed, fallbackOpen = false) {
    if (!parsed || !Array.isArray(parsed.messages) || !parsed.messages.length) {
      const fresh = defaultState();
      fresh.open = fallbackOpen;
      return fresh;
    }
    return {
      open: typeof parsed.open === "boolean" ? parsed.open : fallbackOpen,
      draft: typeof parsed.draft === "string" ? parsed.draft : "",
      lastTopic: typeof parsed.lastTopic === "string" ? parsed.lastTopic : null,
      updatedAt: Number(parsed.updatedAt) || Date.now(),
      messages: parsed.messages.slice(-40)
    };
  }

  let activeUserId = null;
  let aiChannel = null;
  let aiSaveTimer = null;
  let aiDirty = false;
  let aiSyncStatus = "guest";

  function teardownRealtimeAI() {
    if (aiChannel) {
      const client = window.DonutAccount?.getClient?.();
      if (client) {
        try { client.removeChannel(aiChannel); } catch {}
      }
    }
    aiChannel = null;
  }

  async function flushRemoteAI() {
    clearTimeout(aiSaveTimer);
    aiSaveTimer = null;
    const client = window.DonutAccount?.getClient?.();
    const userId = window.DonutAccount?.getUserId?.();
    if (!client || !userId || userId !== activeUserId || !aiDirty) return;
    aiDirty = false;
    const payload = {
      draft: state.draft || "",
      lastTopic: state.lastTopic || null,
      updatedAt: state.updatedAt || Date.now(),
      messages: state.messages.slice(-40)
    };
    aiSyncStatus = "syncing";
    renderAccountSyncLabel();
    try {
      const { error } = await client
        .from("donut_ai_state")
        .upsert({ user_id: userId, state: payload, updated_at: new Date(payload.updatedAt).toISOString() });
      if (userId !== activeUserId) return;
      aiSyncStatus = error ? "error" : "synced";
    } catch {
      if (userId !== activeUserId) return;
      aiSyncStatus = "error";
      aiDirty = true;
    }
    renderAccountSyncLabel();
  }

  async function pullRemoteAI(userId) {
    const client = window.DonutAccount?.getClient?.();
    if (!client || !userId || userId !== activeUserId) return;
    try {
      const { data, error } = await client
        .from("donut_ai_state")
        .select("state, updated_at")
        .eq("user_id", userId)
        .maybeSingle();
      if (error || userId !== activeUserId) return;
      if (data?.state) {
        const incoming = normalizeState({ ...data.state, open: state.open }, state.open);
        if (incoming.updatedAt >= state.updatedAt || state.messages.length <= 1) {
          state = incoming;
          renderAll();
        }
      }
      aiSyncStatus = "synced";
      renderAccountSyncLabel();
    } catch {
      if (userId === activeUserId) {
        aiSyncStatus = "error";
        renderAccountSyncLabel();
      }
    }
  }

  function setupRealtimeAI(userId) {
    teardownRealtimeAI();
    const client = window.DonutAccount?.getClient?.();
    if (!client?.channel || !userId) return;
    try {
      aiChannel = client
        .channel(`donut-ai-state-${userId}`)
        .on("postgres_changes", {
          event: "*",
          schema: "public",
          table: "donut_ai_state",
          filter: `user_id=eq.${userId}`
        }, (payload) => {
          if (activeUserId !== userId) return;
          if (payload.eventType === "DELETE") {
            state = defaultState();
            renderAll();
            return;
          }
          const remote = payload.new?.state;
          if (remote) {
            const incoming = normalizeState({ ...remote, open: state.open }, state.open);
            if (incoming.updatedAt > state.updatedAt) {
              state = incoming;
              renderAll();
            }
          }
        })
        .subscribe();
    } catch {
      aiChannel = null;
    }
  }

  function syncAccountAI() {
    const nextUserId = window.DonutAccount?.getUserId?.() || null;
    if (nextUserId === activeUserId) {
      renderAccountSyncLabel();
      return;
    }
    clearTimeout(aiSaveTimer);
    aiSaveTimer = null;
    aiDirty = false;
    teardownRealtimeAI();
    activeUserId = nextUserId;
    if (!nextUserId) {
      aiSyncStatus = "guest";
      const keepOpen = state.open;
      state = defaultState();
      state.open = keepOpen;
      renderAll();
      return;
    }
    aiSyncStatus = "syncing";
    renderAccountSyncLabel();
    setupRealtimeAI(nextUserId);
    void pullRemoteAI(nextUserId);
  }

  function writeState(nextState, { broadcast = true, remote = true, delay = 0 } = {}) {
    nextState.updatedAt = Date.now();
    if (broadcast && channel) {
      try {
        channel.postMessage({ type: "sync", userId: activeUserId, state: nextState });
      } catch {
        // Ignore clone failures.
      }
    }
    if (remote && activeUserId) {
      aiDirty = true;
      clearTimeout(aiSaveTimer);
      aiSaveTimer = setTimeout(() => { void flushRemoteAI(); }, delay);
    }
  }

  function productReply(topic) {
    switch (topic) {
      case "convert":
        return {
          topic: "convert",
          text: "Donut Converts is a 100% local file converter for Windows 11 (x64 EXE) and macOS 27+ (DMG).\n- Supports PNG, JPG, PDF, WEBP, TIFF, and HEIC.\n- Hold Shift, drag a file from Explorer or Finder, and drop onto your target format.\n- Works offline and saves beside your original file without ever overwriting it.",
          actions: [
            { label: "Open Donut Converts", route: "convert/", fallback: "convert.html" },
            { label: "Download Converts", route: "convert/#download", fallback: "convert.html#download" }
          ]
        };
      case "island":
        return {
          topic: "island",
          text: "Donut Island is a free notch & desktop hub for glanceable notifications, media controls, and calendar events.\n- macOS: MacBook Pro 14\"/16\" (2021+) & MacBook Air M2+ with a notch on macOS 27+ (PKG installer).\n- Windows 11 (x64): Runs in the system tray, forwards Phone Link notifications, requires .NET 8 Desktop Runtime & Developer Mode.",
          actions: [
            { label: "Open Donut Island", route: "island/", fallback: "island.html" },
            { label: "Download Island", route: "island/#download", fallback: "island.html#download" }
          ]
        };
      case "boost":
        return {
          topic: "boost",
          text: "Donut Boosts merges home Wi-Fi with USB-tethered Android or iPhone data to speed up supported direct downloads (Windows 11 + Chrome Extension).\n- First launch includes an automatic 24-hour free trial (no payment or code needed).\n- Paid passes: Quickboost 1 Day (₹10), Week Pass 7 Days (₹50), Monthly Pass (₹100), or Lifetime (₹300). Email meetdonutsupport@gmail.com to get an activation code.",
          actions: [
            { label: "View Boosts & Pricing", route: "boost/#pricing", fallback: "boost.html#pricing" },
            { label: "Download Boosts", route: "boost/#download", fallback: "boost.html#download" },
            { label: "Request Pass via Email", external: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Donut Boost pass request")}` }
          ]
        };
      case "ad-blocker":
        return {
          topic: "ad-blocker",
          text: "Donut AdBlocker blocks banner ads, pop-ups, and trackers locally for cleaner browsing.\n- Available as a free Windows 11 installer, macOS 27+ preview PKG, and Chromium browser extension ZIP (Chrome, Edge, Brave).",
          actions: [
            { label: "Open Donut AdBlocker", route: "ad-blocker/", fallback: "ad-blocker.html" },
            { label: "Download AdBlocker", route: "ad-blocker/#download", fallback: "ad-blocker.html#download" }
          ]
        };
      case "attendance":
        return {
          topic: "attendance",
          text: "Donut Attendance tracks your subjects, lecture schedules, and attendance percentage goals right in the browser.\n- Timetable AI imports subjects & timings from a JPG, PNG, or PDF.\n- Android, iPhone & iPad: Tap Install on Today's page (or Share -> Add to Home Screen) to run it full screen as an app.\n- Sign into a Donut Studio account so subjects, attendance, links, and attached subject files sync live across laptop & mobile.",
          actions: [
            { label: "Open Donut Attendance", route: "attendance/", fallback: "attendance.html" },
            { label: "Account Settings", route: "account-settings/", fallback: "account-settings.html" }
          ]
        };
      default:
        return null;
    }
  }

  function buildReply(query, page, lastTopic) {
    const raw = String(query || "").trim();
    const q = raw.toLowerCase();
    const words = q.replace(/[^\w\s@.-]/g, " ").trim();

    // 1. Direct link & contact requests (YouTube, Email, GitHub, Website URL)
    if (/\b(yt|youtube|ytube|channel|subscribe|videos?)\b/.test(words)) {
      return {
        topic: "social",
        text: `Here is the official Donut Studio YouTube channel:\n${YOUTUBE_URL}\n\nHandle: @Meet_Donut`,
        actions: [
          { label: "Open YouTube (@Meet_Donut)", external: YOUTUBE_URL },
          { label: "Copy YouTube Link", copy: YOUTUBE_URL, copiedLabel: "Copied link" }
        ]
      };
    }

    if (/\b(e-?mail|gmail|mail|email\s*id|contact\s*email|support\s*email|reach\s*out|contact\s*you|message\s*support)\b/.test(words) || (/\bcontact\b/.test(words) && !/\badblocker|convert|island|boost|attendance\b/.test(words))) {
      return {
        topic: "support",
        text: `You can email Donut Studio Support directly at:\n${SUPPORT_EMAIL}\n\nDonut Studio typically replies within 24 hours (for help, bug reports, or Donut Boosts activation codes).`,
        actions: [
          { label: `Email ${SUPPORT_EMAIL}`, external: `mailto:${SUPPORT_EMAIL}` },
          { label: "Copy Email", copy: SUPPORT_EMAIL, copiedLabel: "Copied email" },
          { label: "Support Section", route: "./#support", fallback: "index.html#support" }
        ]
      };
    }

    if (/\b(github|repo|repository|source\s*code|open\s*source|issues?)\b/.test(words)) {
      return {
        topic: "github",
        text: `The official Donut Studio GitHub repository is:\n${GITHUB_URL}\n\nNote: The macOS version of Donut Converts is hosted in the companion repository user-cariv/Donut-Convert.`,
        actions: [
          { label: "Open GitHub Repo", external: GITHUB_URL },
          { label: "Copy Repo Link", copy: GITHUB_URL, copiedLabel: "Copied URL" }
        ]
      };
    }

    if (/\b(website\s*link|site\s*link|site\s*url|website\s*url|home\s*link|share\s*link)\b/.test(words) || /^link$/.test(words)) {
      return {
        topic: "website",
        text: `Official Donut Studio website URL:\n${WEBSITE_URL}\n\nQuick pages: /convert/, /island/, /boost/, /ad-blocker/, /attendance/`,
        actions: [
          { label: "Copy Website Link", copy: WEBSITE_URL, copiedLabel: "Copied link" },
          { label: "Home Page", route: "./", fallback: "index.html" }
        ]
      };
    }

    // 2. Greetings & polite conversational responses
    if (/^(hi+|hey+|hello+|hlo|yo|hola|namaste|good\s+(morning|afternoon|evening)|sup)\b[!. ]*$/.test(q) || /\bhow\s*(are|r)\s*(you|u)\b/.test(words)) {
      return {
        topic: lastTopic,
        text: `I'm doing great, thanks for asking! You're on ${page.label}. How can I help today — apps, downloads, troubleshooting, YouTube (@Meet_Donut), or support email?`,
        actions: welcomeActions()
      };
    }

    if (/\bwhat\s+can\s+(you|u)\s+do\b/.test(words) || /^menu$|^options$/.test(words)) {
      return {
        topic: lastTopic,
        text: "I can help with anything on Donut Studio:\n- Compare & recommend apps (Converts, Island, Boosts, AdBlocker, Attendance)\n- Give direct downloads, pricing/passes, and setup steps\n- Troubleshoot issues (iPhone hotspot, Windows tray notifications, Timetable AI, PWA install)\n- Share links like YouTube (@Meet_Donut), support email (meetdonutsupport@gmail.com), and GitHub",
        actions: welcomeActions()
      };
    }

    if (/^(thanks|thank\s*you|thx|ty|appreciated|awesome|great|nice|cool|ok+|okay|bye|goodbye)[!. ]*$/.test(q)) {
      return {
        topic: lastTopic,
        text: "You're welcome! I'm always docked here at the bottom-right if you need links, download help, or anything else across Donut Studio.",
        actions: []
      };
    }

    if (/\b(who\s*(are|r)\s*you|what\s*(are|is)\s*donut\s*ai|who\s*made|who\s*built|who\s*created|creator|founder|developer|ariv|about\s*donut\s*studio)\b/.test(words)) {
      return {
        topic: "about",
        text: "I'm Donut AI, your built-in assistant for Donut Studio — designed and built by Ariv R Choudhary (\"Small apps. Big relief.\").\n- I stay synced as you switch between Donut Converts, Donut Island, Donut Boosts, Donut AdBlocker, and Donut Attendance.",
        actions: [
          { label: "About Donut Studio", route: "./#about", fallback: "index.html#about" },
          { label: "YouTube Channel", external: YOUTUBE_URL }
        ]
      };
    }

    // 3. Pricing, cost, free vs paid, Boost activation passes
    if (/\b(price|pricing|cost|paid|free|trial|pass|passes|quickboost|week\s*pass|monthly|lifetime|rupee|inr|usd|buy|purchase|activation|code)\b/.test(words) && !/\bqr\s*code|source\s*code|subject\s*code\b/.test(words)) {
      return {
        topic: "boost",
        text: "App pricing across Donut Studio:\n- Free forever: Donut Converts, Donut Island, Donut AdBlocker, and Donut Attendance.\n- Donut Boosts: Includes a free 24-hour trial on first launch (no card or code needed). Optional passes: 1 Day (₹10), 7 Days (₹50), 1 Month (₹100), or Lifetime (₹300) — just email meetdonutsupport@gmail.com to get a single-device activation code.",
        actions: [
          { label: "View Boosts Pricing", route: "boost/#pricing", fallback: "boost.html#pricing" },
          { label: "Email for Code", external: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Donut Boost pass request")}` }
        ]
      };
    }

    // 4. Multi-app overview / recommendations
    if (/\b(compare|all\s*apps|other\s*apps|overview|lineup|collection|list\s*(of\s*)?apps|which\s*app|recommend|student)\b/.test(words) && !/\bsupported\s*apps\b/.test(words)) {
      return {
        topic: "home",
        text: "Here is the Donut Studio lineup:\n- Donut Converts: Local file converter (JPG, PNG, PDF, WEBP, TIFF, HEIC) for Windows & macOS\n- Donut Island: Compact Dynamic Island notifications, media & calendar (Windows & notched MacBooks)\n- Donut Boosts: Combine Wi-Fi + USB-tethered phone speeds for faster downloads\n- Donut AdBlocker: Block banner ads, pop-ups, and trackers locally\n- Donut Attendance: Student attendance goal tracker with Timetable AI & cloud sync",
        actions: [
          { label: "Donut Converts", route: "convert/", fallback: "convert.html" },
          { label: "Donut Island", route: "island/", fallback: "island.html" },
          { label: "Donut Boosts", route: "boost/", fallback: "boost.html" },
          { label: "Attendance", route: "attendance/", fallback: "attendance.html" }
        ]
      };
    }

    // 5. Attendance detail intents (Timetable AI, PWA install, files, sync)
    if (/\b(timetable|ocr|schedule|pdf.*class|import\s*timetable|attendance|absent|present|bunk|skip|percentage)\b/.test(words)) {
      if (/\b(import|ai|timetable|ocr|pdf|scan|jpg|png)\b/.test(words)) {
        return {
          topic: "attendance",
          text: "Donut Attendance reads PDF, JPG, PNG, WebP and CSV timetables in your browser. If the importer struggles, use the paperclip in Donut AI on the Attendance page to retry.\n- The chat adds clearly detected new subjects with days and times. It asks you to review uncertain results, lab batches and changes to existing subjects.",
          actions: [{ label: "Open Attendance", route: "attendance/", fallback: "attendance.html" }]
        };
      }
      if (/\b(install|app|home\s*screen|fullscreen|full\s*screen|ios|iphone|ipad|android|mobile)\b/.test(words)) {
        return {
          topic: "attendance",
          text: "You can install Donut Attendance as a full-screen app on phone or tablet:\n- Android Chrome: Tap Install on the banner on Today's page (or ⋮ -> Install app / Add to Home screen).\n- iPhone & iPad Safari: Tap Install on Today's page for steps, or tap Share -> Add to Home Screen.",
          actions: [{ label: "Open Attendance", route: "attendance/", fallback: "attendance.html" }]
        };
      }
      return productReply("attendance");
    }

    if (/\b(install|home\s*screen|full\s*screen|ipad|iphone|android)\b/.test(words) && (page.id === "attendance" || lastTopic === "attendance")) {
      return {
        topic: "attendance",
        text: "On mobile browsers (Android, iPhone, iPad), open Donut Attendance and tap the Install button on Today's page (or use browser menu / Safari Share -> Add to Home Screen) to launch it in full-screen standalone mode.",
        actions: [{ label: "Open Attendance", route: "attendance/", fallback: "attendance.html" }]
      };
    }

    // 6. Specific Product intents
    if (/\b(convert|converts|heic|tiff|webp|shift.*drag|radial|format|pdf\s*to\s*(jpg|png)|jpg\s*to\s*pdf)\b/.test(words)) {
      return productReply("convert");
    }

    if (/\b(island|notch|macbook|m2|m3|m4|phone\s*link|calendar|developer\s*mode|tray\s*notifications?)\b/.test(words)) {
      return productReply("island");
    }

    if (/\b(boost|boosts|tether|hotspot|wi-?fi|merge|speed|slow\s*(internet|download)|game\s*launcher|steam|apple\s*devices|itunes|byte\s*range)\b/.test(words)) {
      if (/\b(iphone|hotspot|tether|usb|android|apple\s*devices|itunes)\b/.test(words)) {
        return {
          topic: "boost",
          text: "Connecting phones to Donut Boosts on Windows:\n- Android: Plug in via USB cable and enable USB tethering in phone Settings.\n- iPhone: Plug in via USB, turn on Personal Hotspot, tap Trust This Computer, and make sure Apple Devices or iTunes is installed on Windows.",
          actions: [
            { label: "How Boosts Works", route: "boost/#how-it-works", fallback: "boost.html#how-it-works" },
            { label: "Download Boosts", route: "boost/#download", fallback: "boost.html#download" }
          ]
        };
      }
      return productReply("boost");
    }

    if (/\b(adblock|ad\s*blocker|blocker|adblocker|ads|pop-?ups?|trackers?|banner\s*ads|hosts|extension|incognito|brave|edge)\b/.test(words)) {
      if (/\b(extension|chrome|edge|brave|incognito|load\s*unpacked|install)\b/.test(words) && (/\b(blocker|adblock|ads|ad)\b/.test(words) || page.id === "ad-blocker" || lastTopic === "ad-blocker")) {
        return {
          topic: "ad-blocker",
          text: "Installing the Donut AdBlocker browser extension:\n- Windows app users: Open Donut Blocker -> Open Chrome Extensions (or load unpacked from C:\\Program Files\\Donut Blocker\\Extension\\browser-extension).\n- Standalone ZIP: Download the Browser extension ZIP, extract it, enable Developer Mode at chrome://extensions, and choose Load unpacked.",
          actions: [{ label: "AdBlocker Download & Guide", route: "ad-blocker/#download", fallback: "ad-blocker.html#download" }]
        };
      }
      return productReply("ad-blocker");
    }

    // 7. Account, profile, username, password, cross-device attendance sync
    if (/\b(account|sync|login|log\s*in|sign\s*in|sign\s*up|logout|log\s*out|password|reset|username|full\s*name|attached\s*files?)\b/.test(words)) {
      return {
        topic: "account",
        text: "Your Donut Studio account works across every page:\n- Account Settings lets you update your username, full name, email address, or sign out.\n- In Donut Attendance, signing in syncs your subjects, lecture times, and attendance automatically between laptop and mobile (attached subject files stay stored privately on each device).\n- Even this Donut AI conversation stays synced as you browse across Donut Studio pages.",
        actions: [
          { label: "Open Account Settings", route: "account-settings/", fallback: "account-settings.html" },
          { label: "Open Attendance", route: "attendance/", fallback: "attendance.html" }
        ]
      };
    }

    // 8. Platform compatibility (Mac vs Windows vs Mobile)
    if (/\b(mac|macos|windows|win11|linux|mobile|supported|compatib|requirements|os)\b/.test(words)) {
      return {
        topic: "platforms",
        text: "Platform support across Donut Studio:\n- Windows 11 (x64): Donut Converts, Donut Island, Donut Boosts, Donut AdBlocker.\n- macOS 27+: Donut Converts, Donut Island (notch MacBooks: Pro 2021+ & Air M2+), Donut AdBlocker (macOS 13+).\n- Web / Android / iPhone / iPad: Donut Attendance (installable full screen) & Chromium browser extensions.",
        actions: [{ label: "Browse All Apps", route: "./#apps", fallback: "index.html#apps" }]
      };
    }

    // 9. Context-aware "download / install / setup / uninstall / safe / privacy / offline"
    if (/\b(download|get|install|setup|how\s*to\s*use|how\s*it\s*works)\b/.test(words)) {
      const target = ["convert", "island", "boost", "ad-blocker", "attendance"].includes(page.id) ? page.id : lastTopic;
      if (target && productReply(target)) return productReply(target);
      return {
        topic: "home",
        text: "Which Donut Studio app would you like to download or set up?\n- Donut Converts (Windows & macOS)\n- Donut Island (Windows & macOS)\n- Donut Boosts (Windows + Chrome Extension)\n- Donut AdBlocker (Windows, macOS & Extension)\n- Donut Attendance (Web app for desktop, mobile & iPad)",
        actions: [{ label: "See All Downloads", route: "./#apps", fallback: "index.html#apps" }]
      };
    }

    if (/\b(safe|security|virus|malware|smartscreen|privacy|private|offline|data|trust|local)\b/.test(words)) {
      return {
        topic: "privacy",
        text: "Donut Studio apps are built privacy-first & local-first:\n- Donut Converts processes all files offline on your computer without uploading anything.\n- Donut AdBlocker runs rules locally in your browser/hosts file.\n- Windows updaters (Donut Island, Donut AdBlocker, Donut Boosts) verify SHA-256 checksums before applying updates.\n- Need peace of mind or want to report a warning? Email meetdonutsupport@gmail.com.",
        actions: [
          { label: "About Donut Studio", route: "./#about", fallback: "index.html#about" },
          { label: "Open GitHub Repo", external: GITHUB_URL }
        ]
      };
    }

    if (/\b(uninstall|remove|delete\s*app)\b/.test(words)) {
      return {
        topic: "uninstall",
        text: "To uninstall any Donut Windows app cleanly, go to Windows Settings -> Apps (or Control Panel -> Programs and Features). That removes the app and its registered startup/data entries. For browser extensions, open chrome://extensions and click Remove.",
        actions: [{ label: "Need Help? Email Support", external: `mailto:${SUPPORT_EMAIL}` }]
      };
    }

    if (/\b(help|support|bug|error|broken|not\s*working|issue|problem|fix)\b/.test(words)) {
      return {
        topic: "support",
        text: `Happy to help! Tell me which app or problem you're seeing (for example: Donut Island on Windows, Boost iPhone tethering, Converts file format, or Attendance sync), or email Donut Studio Support at ${SUPPORT_EMAIL}.`,
        actions: [
          { label: `Email ${SUPPORT_EMAIL}`, external: `mailto:${SUPPORT_EMAIL}` },
          { label: "Copy Email", copy: SUPPORT_EMAIL, copiedLabel: "Copied email" },
          { label: "Support Section", route: "./#support", fallback: "index.html#support" }
        ]
      };
    }

    return {
      topic: null,
      text: "I can help with the Donut Studio website and its apps. Ask about a product, download, account, or setup.",
      actions: welcomeActions()
    };
  }

  // Stick-on-scroll styling enhancement for .hub-nav
  const hubNav = document.querySelector(".hub-nav");
  if (hubNav) {
    const syncHeaderScroll = () => {
      hubNav.classList.toggle("is-scrolled", window.scrollY > 24);
    };
    window.addEventListener("scroll", syncHeaderScroll, { passive: true });
    syncHeaderScroll();
  }

  let state = defaultState();
  let isTyping = false;

  const root = document.createElement("aside");
  root.id = "donut-ai-root";
  root.className = "donut-ai-root donut-ai-instant";
  root.setAttribute("aria-label", "Donut AI assistant");

  // Launcher Pill
  const launcher = document.createElement("button");
  launcher.type = "button";
  launcher.id = "donut-ai-launcher";
  launcher.className = "donut-ai-launcher";
  launcher.setAttribute("aria-haspopup", "dialog");
  launcher.setAttribute("aria-controls", "donut-ai-panel");

  const launcherOrb = document.createElement("span");
  launcherOrb.className = "donut-ai-orb";
  launcherOrb.appendChild(sparkleIcon());

  const launcherText = document.createElement("span");
  launcherText.className = "donut-ai-launcher-text";
  const launcherTitle = document.createElement("span");
  launcherTitle.className = "donut-ai-launcher-title";
  launcherTitle.textContent = "Donut AI";
  const launcherSub = document.createElement("span");
  launcherSub.className = "donut-ai-launcher-sub";
  const syncDot = document.createElement("span");
  syncDot.className = "donut-ai-sync-dot";
  const syncLabel = document.createElement("span");
  syncLabel.textContent = "Synced";
  launcherSub.append(syncDot, syncLabel);
  launcherText.append(launcherTitle, launcherSub);

  const countBadge = document.createElement("span");
  countBadge.className = "donut-ai-count";
  countBadge.hidden = true;

  launcher.append(launcherOrb, launcherText, countBadge);

  // Expanded Chat Panel (div avoids page-level section{} padding leaks)
  const panel = document.createElement("div");
  panel.id = "donut-ai-panel";
  panel.className = "donut-ai-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Donut AI chat");

  const head = document.createElement("div");
  head.className = "donut-ai-head";

  const headBrand = document.createElement("div");
  headBrand.className = "donut-ai-head-brand";
  const headOrb = document.createElement("span");
  headOrb.className = "donut-ai-orb";
  headOrb.appendChild(sparkleIcon());

  const headMeta = document.createElement("div");
  headMeta.className = "donut-ai-head-meta";
  const headTitleRow = document.createElement("h2");
  headTitleRow.className = "donut-ai-head-title";
  const titleText = document.createElement("span");
  titleText.textContent = "Donut AI";
  const pageBadge = document.createElement("span");
  pageBadge.className = "donut-ai-page-badge";
  pageBadge.textContent = currentPage().label;
  headTitleRow.append(titleText, pageBadge);

  const headStatus = document.createElement("p");
  headStatus.className = "donut-ai-head-status";
  const headSyncDot = document.createElement("span");
  headSyncDot.className = "donut-ai-sync-dot";
  const headStatusText = document.createElement("span");
  headStatusText.textContent = "Synced across all pages";
  headStatus.append(headSyncDot, headStatusText);
  headMeta.append(headTitleRow, headStatus);
  headBrand.append(headOrb, headMeta);

  const headActions = document.createElement("div");
  headActions.className = "donut-ai-head-actions";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "donut-ai-icon-btn";
  clearBtn.setAttribute("aria-label", "Start new conversation");
  clearBtn.title = "New conversation";
  clearBtn.appendChild(refreshIcon());

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "donut-ai-icon-btn donut-ai-close";
  closeBtn.setAttribute("aria-label", "Minimize Donut AI");
  closeBtn.title = "Minimize";
  closeBtn.appendChild(closeIcon());

  headActions.append(clearBtn, closeBtn);
  head.append(headBrand, headActions);

  const msgList = document.createElement("div");
  msgList.className = "donut-ai-messages";
  msgList.setAttribute("aria-live", "polite");

  const chipsRow = document.createElement("div");
  chipsRow.className = "donut-ai-chips";
  chipsRow.setAttribute("aria-label", "Suggested questions");

  const composer = document.createElement("form");
  composer.className = "donut-ai-composer";

  const inputWrap = document.createElement("div");
  inputWrap.className = "donut-ai-input-wrap";

  const input = document.createElement("textarea");
  input.className = "donut-ai-input";
  input.rows = 1;
  input.placeholder = "Ask Donut AI anything…";
  input.setAttribute("aria-label", "Ask Donut AI");

  const sendBtn = document.createElement("button");
  sendBtn.type = "submit";
  sendBtn.className = "donut-ai-send";
  sendBtn.setAttribute("aria-label", "Send message");
  sendBtn.appendChild(sendIcon());

  const timetable = currentPage().id === "attendance" ? window.DonutAttendanceTimetable : null;
  let timetableRequest = null;
  let timetableReply = null;
  let timetableFile;
  let timetableButton;
  if (timetable) {
    timetableFile = document.createElement("input");
    timetableFile.type = "file";
    timetableFile.multiple = true;
    timetableFile.accept = ".pdf,.jpg,.jpeg,.png,.webp,.csv,application/pdf,image/jpeg,image/png,image/webp,text/csv";
    timetableFile.hidden = true;
    timetableButton = document.createElement("button");
    timetableButton.type = "button";
    timetableButton.className = "donut-ai-icon-btn donut-ai-attach";
    timetableButton.title = "Upload timetable";
    timetableButton.setAttribute("aria-label", "Upload timetable");
    timetableButton.appendChild(attachmentIcon());
    timetableButton.addEventListener("click", () => openTimetable());
    timetableFile.addEventListener("change", () => {
      const files = Array.from(timetableFile.files);
      timetableFile.value = "";
      if (files.length) openTimetable(files);
    });
    inputWrap.append(timetableFile, timetableButton);
  }
  inputWrap.append(input, sendBtn);

  const foot = document.createElement("div");
  foot.className = "donut-ai-foot";
  const footLeft = document.createElement("span");
  footLeft.textContent = "Synced across all Donut Studio pages";
  const footRight = document.createElement("span");
  footRight.textContent = "Esc to minimize";
  foot.append(footLeft, footRight);

  composer.append(inputWrap, foot);
  panel.append(head, msgList, chipsRow, composer);
  root.append(launcher, panel);
  document.body.appendChild(root);

  function renderTextBlock(container, text) {
    const blocks = String(text || "").split("\n");
    let currentList = null;
    for (const line of blocks) {
      const trimmed = line.trim();
      if (!trimmed) {
        currentList = null;
        continue;
      }
      if (trimmed.startsWith("- ")) {
        if (!currentList) {
          currentList = document.createElement("ul");
          container.appendChild(currentList);
        }
        const li = document.createElement("li");
        li.textContent = trimmed.slice(2);
        currentList.appendChild(li);
      } else {
        currentList = null;
        const p = document.createElement("p");
        p.textContent = trimmed;
        container.appendChild(p);
      }
    }
  }

  function resolvedAccountLabel() {
    const user = window.DonutAccount?.getUser?.();
    if (user?.name || user?.email) return user.name || user.email;
    const trigger = document.querySelector('.account-trigger[data-signed-in="true"], [data-account-link][data-signed-in="true"]');
    const labelEl = trigger?.querySelector("[data-account-label]") || trigger;
    const txt = labelEl?.textContent?.trim();
    if (txt && txt !== "Account") return txt;
    return "";
  }

  function renderAccountSyncLabel() {
    const acct = resolvedAccountLabel();
    if (!acct) {
      headStatusText.textContent = "Sign in to save & sync";
      syncLabel.textContent = "Live";
      footLeft.textContent = "Sign in to save chat to your account";
      return;
    }
    const suffix = aiSyncStatus === "syncing" ? " · Syncing…" : aiSyncStatus === "error" ? " · Retry pending" : "";
    headStatusText.textContent = `Synced · ${acct}${suffix}`;
    syncLabel.textContent = aiSyncStatus === "syncing" ? "Syncing" : "Synced";
    footLeft.textContent = "Saved in your Donut account";
  }

  function renderChips() {
    chipsRow.innerHTML = "";
    const page = currentPage();
    for (const suggestion of page.suggestions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "donut-ai-chip";
      btn.textContent = suggestion;
      btn.addEventListener("click", () => submitPrompt(suggestion));
      chipsRow.appendChild(btn);
    }
  }

  function createActionEl(act) {
    if (act.copy) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "donut-ai-action";
      btn.textContent = act.label;
      let timer;
      btn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(act.copy);
          btn.textContent = `${act.copiedLabel || "Copied"} ✓`;
        } catch {
          btn.textContent = act.copy;
        }
        clearTimeout(timer);
        timer = setTimeout(() => { btn.textContent = act.label; }, 1800);
      });
      return btn;
    }

    const link = document.createElement("a");
    link.className = "donut-ai-action";
    if (act.external) {
      link.href = act.external;
      if (/^https?:/i.test(act.external)) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
    } else if (act.route && act.fallback) {
      link.href = pageHref(act.route, act.fallback);
    } else {
      link.href = act.href || pageHref("./", "index.html");
    }
    link.textContent = `${act.label} →`;
    return link;
  }

  function renderMessages() {
    msgList.innerHTML = "";
    for (const item of state.messages) {
      const msg = document.createElement("div");
      msg.className = `donut-ai-msg ${item.role === "user" ? "is-user" : "is-assistant"}`;

      const bubble = document.createElement("div");
      bubble.className = "donut-ai-bubble";
      renderTextBlock(bubble, item.text);
      msg.appendChild(bubble);

      if (Array.isArray(item.actions) && item.actions.length) {
        const actions = document.createElement("div");
        actions.className = "donut-ai-actions";
        for (const act of item.actions) {
          actions.appendChild(createActionEl(act));
        }
        msg.appendChild(actions);
      }

      if (item.role === "user" && item.pageLabel) {
        const tag = document.createElement("span");
        tag.className = "donut-ai-meta-tag";
        tag.textContent = `Asked on ${item.pageLabel}`;
        msg.appendChild(tag);
      }

      msgList.appendChild(msg);
    }

    if (isTyping) {
      const typingWrap = document.createElement("div");
      typingWrap.className = "donut-ai-msg is-assistant";
      const bubble = document.createElement("div");
      bubble.className = "donut-ai-bubble";
      const dots = document.createElement("div");
      dots.className = "donut-ai-typing";
      dots.setAttribute("aria-label", "Donut AI is thinking");
      dots.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
      bubble.appendChild(dots);
      typingWrap.appendChild(bubble);
      msgList.appendChild(typingWrap);
    }

    if (timetableReply) {
      const msg = document.createElement("div");
      msg.className = "donut-ai-msg is-assistant";
      const bubble = document.createElement("div");
      bubble.className = "donut-ai-bubble";
      renderTextBlock(bubble, timetableReply.message);
      msg.appendChild(bubble);
      if (timetableReply.action || timetableReply.link) {
        const actions = document.createElement("div");
        actions.className = "donut-ai-actions";
        if (timetableReply.action) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "donut-ai-action";
          button.textContent = timetableReply.action.label;
          button.addEventListener("click", timetableReply.action.run);
          actions.appendChild(button);
        }
        if (timetableReply.link) actions.appendChild(createActionEl(timetableReply.link));
        msg.appendChild(actions);
      }
      msgList.appendChild(msg);
    }
    msgList.scrollTop = msgList.scrollHeight;
  }

  function renderVisibility() {
    const open = Boolean(state.open);
    root.classList.toggle("is-open", open);
    launcher.setAttribute("aria-expanded", String(open));
    launcher.setAttribute("aria-hidden", String(open));
    launcher.tabIndex = open ? -1 : 0;
    panel.setAttribute("aria-hidden", String(!open));
    panel.inert = !open;
    const userMessages = state.messages.filter((m) => m.role === "user").length;
    countBadge.textContent = String(userMessages);
    countBadge.hidden = open || userMessages === 0;
  }

  function autoResizeInput() {
    sendBtn.disabled = !input.value.trim();
    if (!state.open || !input.value) {
      input.style.height = "";
      input.style.overflowY = "hidden";
      return;
    }
    input.style.height = "auto";
    const nextHeight = Math.max(34, Math.min(input.scrollHeight, 92));
    input.style.height = `${nextHeight}px`;
    input.style.overflowY = input.scrollHeight > 92 ? "auto" : "hidden";
  }

  function renderAll() {
    pageBadge.textContent = currentPage().label;
    renderAccountSyncLabel();
    renderVisibility();
    renderMessages();
    renderChips();
    if (document.activeElement !== input) {
      input.value = state.draft || "";
    }
    autoResizeInput();
  }

  function setOpen(open, restoreFocus = true) {
    state.open = open;
    writeState(state, { remote: false });
    renderVisibility();
    if (open) {
      autoResizeInput();
      requestAnimationFrame(() => {
        msgList.scrollTop = msgList.scrollHeight;
      });
      setTimeout(() => {
        if (state.open && restoreFocus) input.focus({ preventScroll: true });
      }, 220);
    } else {
      setTimeout(() => {
        if (!state.open && restoreFocus) launcher.focus({ preventScroll: true });
      }, 200);
    }
  }

  async function openTimetable(files) {
    if (!timetable || timetableRequest) return;
    if (!state.open) setOpen(true, false);
    if (!timetable.canImport()) {
      const signedIn = Boolean(window.DonutAccount?.getUser?.());
      timetableReply = signedIn
        ? { message: "Attendance is still loading. Try uploading again in a moment." }
        : { message: "Sign in to add the timetable to your Attendance account.", action: { label: "Sign in", run() {
          setOpen(false, false);
          window.DonutAccount?.open("signin");
        } } };
      renderMessages();
      return;
    }
    if (!files) {
      timetableFile.click();
      return;
    }
    const request = new AbortController();
    timetableRequest = request;
    timetableButton.disabled = true;
    timetableReply = { message: "Reading your timetable…", action: { label: "Cancel", run() {
      request.abort();
      timetableRequest = null;
      timetableButton.disabled = false;
      timetableReply = { message: "Timetable reading cancelled." };
      renderMessages();
    } } };
    renderMessages();
    try {
      const result = await timetable.upload(files, request.signal);
      if (timetableRequest !== request) return;
      timetableReply = { message: result.message };
      if (result.review) timetableReply.action = { label: "Review timetable", run() {
        setOpen(false, false);
        launcher.focus({ preventScroll: true });
        if (result.review()) timetableReply = null;
        else {
          timetableReply = { message: "Your Attendance account changed. Upload the timetable again." };
          setOpen(true);
        }
        renderMessages();
      } };
      if (result.added) timetableReply.link = { label: "View subjects", href: location.pathname + location.search + "#subjects" };
      if (result.support) timetableReply.link = { label: "Send timetable to support", external: "mailto:" + SUPPORT_EMAIL + "?subject=Donut%20Attendance%20timetable%20import" };
    } catch {
      if (timetableRequest !== request) return;
      timetableReply = { message: "Could not read this timetable. Try uploading the original file again." };
    } finally {
      if (timetableRequest === request) {
        timetableRequest = null;
        timetableButton.disabled = false;
        renderMessages();
      }
    }
  }

  let replyGeneration = 0;
  async function submitPrompt(rawText) {
    const text = String(rawText || "").trim();
    if (!text || isTyping) return;

    const page = currentPage();
    state.open = true;
    state.draft = "";
    state.messages.push({
      id: `u-${Date.now()}`,
      role: "user",
      pageLabel: page.label,
      text
    });
    input.value = "";
    autoResizeInput();
    isTyping = true;
    writeState(state);
    renderAll();

    const generation = ++replyGeneration;
    const reply = buildReply(text, page, state.lastTopic);
    const account = window.DonutAccount;
    const user = account?.getUser();
    if (user && text.length <= 600) {
      try {
        const answer = await account.askProductHelp?.(text, reply.text.slice(0, 750));
        if (account.getUser()?.email !== user.email) {
          if (generation === replyGeneration) {
            isTyping = false;
            renderAll();
          }
          return;
        }
        if (answer) {
          reply.text = answer.text;
          if (answer.offTopic) {
            reply.actions = [];
            reply.topic = null;
          }
        }
      } catch {
        // Keep the built-in help reply when Gemini is unavailable.
      }
    }
    if (generation === replyGeneration) {
      isTyping = false;
      state.lastTopic = reply.topic || state.lastTopic;
      state.messages.push({
        id: `a-${Date.now()}`,
        role: "assistant",
        pageLabel: page.label,
        text: reply.text,
        actions: reply.actions
      });
      state.messages = state.messages.slice(-40);
      writeState(state);
      renderAll();
    }
  }

  launcher.addEventListener("click", () => setOpen(true));
  closeBtn.addEventListener("click", () => setOpen(false));
  clearBtn.addEventListener("click", () => {
    replyGeneration++;
    const keepOpen = state.open;
    state = defaultState();
    state.open = keepOpen;
    isTyping = false;
    timetableRequest?.abort();
    timetableRequest = null;
    timetableReply = null;
    if (timetableButton) timetableButton.disabled = false;
    writeState(state);
    renderAll();
  });

  composer.addEventListener("submit", (event) => {
    event.preventDefault();
    submitPrompt(input.value);
  });

  input.addEventListener("input", () => {
    state.draft = input.value;
    autoResizeInput();
    writeState(state, { delay: 350 });
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitPrompt(input.value);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.open) {
      setOpen(false);
    }
  });

  window.addEventListener("pageshow", () => {
    root.classList.add("donut-ai-instant");
    if (activeUserId) void pullRemoteAI(activeUserId);
    renderAll();
    requestAnimationFrame(() => root.classList.remove("donut-ai-instant"));
  });

  window.addEventListener("pagehide", () => {
    if (aiDirty) void flushRemoteAI();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (aiDirty) void flushRemoteAI();
    } else if (activeUserId) {
      void pullRemoteAI(activeUserId);
    }
  });

  if (channel) {
    channel.addEventListener("message", (event) => {
      if (event.data?.type !== "sync" || !event.data.state) return;
      if ((event.data.userId || null) !== activeUserId) return;
      if ((event.data.state.updatedAt || 0) >= state.updatedAt) {
        state = normalizeState(event.data.state, state.open);
        renderAll();
      }
    });
  }

  window.addEventListener("donut-attendance-session", syncAccountAI);
  window.addEventListener("donut-account-change", syncAccountAI);
  const acctTarget = document.querySelector(".account-trigger, [data-account-link]");
  if (acctTarget && "MutationObserver" in window) {
    new MutationObserver(renderAccountSyncLabel).observe(acctTarget, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true
    });
  } else {
    setTimeout(renderAccountSyncLabel, 700);
  }

  window.DonutAI = {
    open: () => setOpen(true),
    close: () => setOpen(false),
    ask: (prompt) => submitPrompt(prompt),
    openTimetable
  };

  syncAccountAI();
  renderAll();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      root.classList.remove("donut-ai-instant");
    });
  });
})();
