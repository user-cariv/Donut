(() => {
  if (!document.body || document.getElementById("donut-ai-root")) return;

  const STORAGE_KEY = "donut-studio-ai-state-v1";
  const CHANNEL_NAME = "donut-studio-ai";
  const channel = "BroadcastChannel" in window ? new BroadcastChannel(CHANNEL_NAME) : null;

  const PAGE_META = {
    home: { id: "home", label: "Donut Studio", suggestions: ["Compare apps", "Mac vs Windows", "Account sync", "Support"] },
    convert: { id: "convert", label: "Donut Converts", suggestions: ["Supported formats", "100% local?", "Shift shortcut", "Download links"] },
    island: { id: "island", label: "Donut Island", suggestions: ["Supported MacBooks", "Windows setup", "Phone Link", "Calendar sync"] },
    boost: { id: "boost", label: "Donut Boosts", suggestions: ["Connect phone", "iPhone hotspot", "Supported apps", "Download setup"] },
    "ad-blocker": { id: "ad-blocker", label: "Donut AdBlocker", suggestions: ["What it blocks", "Mac & Windows", "Chrome extension", "Privacy"] },
    attendance: { id: "attendance", label: "Donut Attendance", suggestions: ["Timetable AI", "Install on phone", "Cloud sync", "Attached files"] },
    account: { id: "account", label: "Account Settings", suggestions: ["Change username", "Sync Attendance", "One account", "Reset password"] },
    analytics: { id: "analytics", label: "Analytics", suggestions: ["Compare apps", "Account sync", "Attendance", "Support"] }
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

  function welcomeActions() {
    return [
      { label: "Explore Apps", route: "./#apps", fallback: "index.html#apps" },
      { label: "Open Attendance", route: "attendance/", fallback: "attendance.html" }
    ];
  }

  function defaultState() {
    const page = currentPage();
    return {
      open: false,
      draft: "",
      updatedAt: Date.now(),
      messages: [
        {
          id: "welcome",
          role: "assistant",
          pageLabel: page.label,
          text: "Hi! I’m Donut AI — synced across every Donut Studio page. Ask me about Donut Converts, Donut Island, Donut Boosts, Donut AdBlocker, Donut Attendance, or account sync.",
          actions: welcomeActions()
        }
      ]
    };
  }

  function readState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.messages) || !parsed.messages.length) return defaultState();
      return {
        open: Boolean(parsed.open),
        draft: typeof parsed.draft === "string" ? parsed.draft : "",
        updatedAt: Number(parsed.updatedAt) || Date.now(),
        messages: parsed.messages.slice(-40)
      };
    } catch {
      return defaultState();
    }
  }

  function writeState(nextState, broadcast = true) {
    nextState.updatedAt = Date.now();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
    } catch {
      // Ignore storage quota errors in restricted browsing contexts.
    }
    if (broadcast && channel) {
      try {
        channel.postMessage({ type: "sync", state: nextState });
      } catch {
        // Ignore clone failures.
      }
    }
  }

  function buildReply(query, page) {
    const q = query.toLowerCase();

    if (/compare|which app|overview|what does donut|other apps|collection|lineup|apps/.test(q) && !/supported apps/.test(q)) {
      return {
        text: "Donut Studio makes five focused apps:\n- Donut Converts: Local file conversion for images and PDFs (Windows 11 & macOS 27+)\n- Donut Island: Notch & desktop hub for notifications, media, and calendar (Windows 11 & macOS 27+)\n- Donut Boosts: Split direct downloads across Wi-Fi + USB-tethered phones (Windows + Extension)\n- Donut AdBlocker: System-wide host blocking + browser ad blocking\n- Donut Attendance: Attendance goal tracker with AI timetable import & cloud sync",
        actions: [
          { label: "Donut Converts", route: "convert/", fallback: "convert.html" },
          { label: "Donut Island", route: "island/", fallback: "island.html" },
          { label: "Donut Boosts", route: "boost/", fallback: "boost.html" },
          { label: "Attendance", route: "attendance/", fallback: "attendance.html" }
        ]
      };
    }

    if (/convert|heic|tiff|webp|shift|format/.test(q)) {
      return {
        text: "Donut Converts converts PNG, JPG, PDF, WEBP, TIFF, and HEIC completely locally on your device — no uploads leave your computer.\n- Hold Shift, drag files into Donut Converts, and drop to convert immediately.\n- Supports Windows 11 (x64 EXE) and macOS 27+ (DMG).",
        actions: [{ label: "Go to Donut Converts", route: "convert/#download", fallback: "convert.html#download" }]
      };
    }

    if (/island|notch|macbook|phone link|calendar/.test(q)) {
      return {
        text: "Donut Island adds glanceable notifications, media controls, and calendar events.\n- macOS: MacBook Pro 14\"/16\" (2021+) and MacBook Air M2+ with a notch on macOS 27+ (free PKG installer).\n- Windows 11 x64: Runs from the system tray and forwards Phone Link notifications with Developer Mode enabled.",
        actions: [{ label: "Go to Donut Island", route: "island/#download", fallback: "island.html#download" }]
      };
    }

    if (/boost|tether|hotspot|wifi|wi-fi|speed|extension|download faster|merge|supported apps|connect phone/.test(q)) {
      return {
        text: "Donut Boosts measures your Wi-Fi and USB-tethered phone adapters and can split supported byte-range downloads across them.\n- Android: Connect via USB and enable USB tethering.\n- iPhone: Connect via USB, turn on Personal Hotspot, tap Trust, and make sure Apple Devices or iTunes is installed on Windows.",
        actions: [{ label: "Go to Donut Boosts", route: "boost/#how-it-works", fallback: "boost.html#how-it-works" }]
      };
    }

    if (/adblock|ad blocker|ads|tracker|banner|popup|pop-up|youtube|blocks|privacy/.test(q)) {
      return {
        text: "Donut AdBlocker keeps banner ads, pop-ups, and trackers out of your way with local rules.\n- Available for Windows (system hosts blocking + bundled Chrome extension), macOS package, and Chrome Extension.",
        actions: [{ label: "Go to Donut AdBlocker", route: "ad-blocker/#download", fallback: "ad-blocker.html#download" }]
      };
    }

    if (/attendance|timetable|subject|install|ios|ipad|android|home screen|full screen|attached files/.test(q)) {
      return {
        text: "Donut Attendance tracks your subjects, lecture times, and attendance percentage goals.\n- Import Timetable with AI reads JPG, PNG, or PDF schedules right in the browser.\n- On Android, iPhone, or iPad, tap Install on Today's page (or Share -> Add to Home Screen) to run it full screen.\n- When signed in, subjects and attendance sync automatically; attached subject files stay private on each device.",
        actions: [{ label: "Open Donut Attendance", route: "attendance/", fallback: "attendance.html" }]
      };
    }

    if (/account|sync|login|sign in|password|username|name|email/.test(q)) {
      return {
        text: "One Donut Studio account works across every app page and keeps Donut Attendance synced across laptop and mobile.\n- Update your username, full name, email address, or password inside Account Settings.\n- Even this Donut AI chat stays synced across every Donut Studio page.",
        actions: [{ label: "Open Account Settings", route: "account-settings/", fallback: "account-settings.html" }]
      };
    }

    if (/mac|windows/.test(q)) {
      return {
        text: "Platform support across Donut Studio:\n- Windows 11 (x64): Donut Converts, Donut Island, Donut Boosts, Donut AdBlocker\n- macOS: Donut Converts (27+), Donut Island (27+ notched MacBooks), Donut AdBlocker\n- Any browser + iPhone / iPad / Android: Donut Attendance (installable full screen) and Chrome Extension for AdBlocker & Boosts",
        actions: [{ label: "Browse All Apps", route: "./#apps", fallback: "index.html#apps" }]
      };
    }

    if (/support|help|contact|bug|issue/.test(q)) {
      return {
        text: "Need help or found an issue? Reach Donut Studio Support directly at arivchoudhary07@gmail.com or open the Support section on the home page.",
        actions: [
          { label: "Go to Support", route: "./#support", fallback: "index.html#support" },
          { label: "Email Support", route: "mailto:arivchoudhary07@gmail.com", fallback: "mailto:arivchoudhary07@gmail.com" }
        ]
      };
    }

    return {
      text: `You're currently on ${page.label}. Your Donut AI conversation stays synced at the bottom-right as you scroll or switch pages across Donut Studio.\n\nAsk about Donut Converts, Donut Island, Donut Boosts, Donut AdBlocker, Donut Attendance, or account sync.`,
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

  let state = readState();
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
    headStatusText.textContent = acct ? `Synced · ${acct}` : "Synced across all pages";
    syncLabel.textContent = "Synced";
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

  function resolveActionHref(act) {
    if (act.route && act.fallback) return pageHref(act.route, act.fallback);
    if (act.href) return act.href;
    return pageHref("./", "index.html");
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
          const link = document.createElement("a");
          link.className = "donut-ai-action";
          link.href = resolveActionHref(act);
          link.textContent = `${act.label} →`;
          actions.appendChild(link);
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

  function setOpen(open) {
    state.open = open;
    writeState(state);
    renderVisibility();
    if (open) {
      autoResizeInput();
      requestAnimationFrame(() => {
        msgList.scrollTop = msgList.scrollHeight;
      });
      setTimeout(() => {
        if (state.open) input.focus({ preventScroll: true });
      }, 220);
    } else {
      setTimeout(() => {
        if (!state.open) launcher.focus({ preventScroll: true });
      }, 200);
    }
  }

  function submitPrompt(rawText) {
    const text = String(rawText || "").trim();
    if (!text) return;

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

    setTimeout(() => {
      const reply = buildReply(text, page);
      isTyping = false;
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
    }, 240);
  }

  launcher.addEventListener("click", () => setOpen(true));
  closeBtn.addEventListener("click", () => setOpen(false));
  clearBtn.addEventListener("click", () => {
    const keepOpen = state.open;
    state = defaultState();
    state.open = keepOpen;
    isTyping = false;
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
    writeState(state);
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

  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    const incoming = readState();
    if (incoming.updatedAt >= state.updatedAt) {
      state = incoming;
      renderAll();
    }
  });

  window.addEventListener("pageshow", () => {
    root.classList.add("donut-ai-instant");
    state = readState();
    renderAll();
    requestAnimationFrame(() => root.classList.remove("donut-ai-instant"));
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      state = readState();
      renderAll();
    }
  });

  if (channel) {
    channel.addEventListener("message", (event) => {
      if (event.data?.type !== "sync" || !event.data.state) return;
      if ((event.data.state.updatedAt || 0) >= state.updatedAt) {
        state = event.data.state;
        renderAll();
      }
    });
  }

  window.addEventListener("donut-attendance-session", renderAccountSyncLabel);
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
    ask: (prompt) => submitPrompt(prompt)
  };

  renderAll();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      root.classList.remove("donut-ai-instant");
    });
  });
})();
