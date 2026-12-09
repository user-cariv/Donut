(() => {
  const config = window.DONUT_SUPABASE_CONFIG || {};
  const initialHash = new URLSearchParams(window.location.hash.slice(1));
  let invitationToken = initialHash.get("type") === "invite" ? initialHash.get("access_token") : null;
  const supabaseClient = window.supabase?.createClient && config.url && config.publishableKey
    ? window.supabase.createClient(config.url, config.publishableKey, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: true,
        persistSession: true,
        storageKey: "donut-auth",
      },
    })
    : null;
  let authUser = null;
  let authReady = !supabaseClient;
  let recovering = false;
  const adminHandoffKey = "donut-admin-signin";

  async function signInFromAccount(email, password) {
    const isolated = window.supabase.createClient(config.url, config.publishableKey, {
      auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false, storageKey: "donut-account-signin" },
    });
    const result = await isolated.auth.signInWithPassword({ email, password });
    if (result.error) throw result.error;
    const session = result.data.session;
    if (!session) throw new Error("No sign-in session returned");

    let admin = false;
    try {
      const eligibility = await isolated.rpc("donut_admin_eligible").abortSignal(AbortSignal.timeout(4500));
      admin = !eligibility.error && eligibility.data === true;
    } catch {
      // An unavailable eligibility check must not block a normal sign-in.
    }
    if (admin) {
      const cleanRoutes = Boolean(document.querySelector("script[data-clean-path]"));
      const destination = new URL(cleanRoutes ? "admin/" : "admin.html", document.baseURI);
      try {
        sessionStorage.setItem(adminHandoffKey, JSON.stringify({
          access_token: session.access_token,
          refresh_token: session.refresh_token,
          issuedAt: Date.now(),
        }));
        destination.searchParams.set("from", "account");
      } catch {
        // The Admin sign-in form is available where session storage is blocked.
      }
      window.location.assign(destination.href);
      return { redirected: true };
    }

    return supabaseClient.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
  }

  function signupErrorMessage(error) {
    switch (error?.code) {
      case "weak_password":
        return "Choose a stronger password and try again.";
      case "email_address_invalid":
      case "validation_failed":
        return "Check your email address and password, then try again.";
      case "email_address_not_authorized":
      case "email_provider_disabled":
      case "signup_disabled":
        return "Donut Studio can’t send signup confirmations right now. Please try again later.";
      case "over_email_send_rate_limit":
      case "over_request_rate_limit":
        return "Too many signup attempts. Wait a while before trying again.";
      default:
        if (error?.name === "AuthRetryableFetchError") {
          if (error.status === 0) {
            return "Couldn’t reach Donut Studio’s account service. Check your connection and try again.";
          }
          if (/confirmation email/i.test(error.message || "")) {
            return "Donut Studio can’t send signup confirmations right now. Please try again later.";
          }
          return "Donut Studio’s account service is temporarily unavailable. Please try again later.";
        }
        return "Donut Studio couldn’t create your account. Try again later, or sign in if you already have an account.";
    }
  }

  function profileErrorMessage(error, kind) {
    if (error?.name === "AuthRetryableFetchError") {
      if (error.status === 0) {
        return "Couldn’t reach Donut Studio’s account service. Check your connection and try again.";
      }
      if (kind === "email" && /email/i.test(error.message || "")) {
        return "Donut Studio can’t send email-change confirmations right now. Check Supabase SMTP or try again later.";
      }
      return "Donut Studio’s account service is temporarily unavailable. Please try again later.";
    }
    if (kind === "email") {
      switch (error?.code) {
        case "email_exists":
        case "email_conflict":
        case "user_already_exists":
          return "That email address is already linked to another Donut Studio account.";
        case "email_address_invalid":
        case "validation_failed":
          return "Enter a valid email address.";
        case "email_address_not_authorized":
        case "email_provider_disabled":
          return "Donut Studio can’t send email-change confirmations right now. Check Supabase SMTP or try again later.";
        case "over_email_send_rate_limit":
        case "over_request_rate_limit":
          return "Too many email change requests. Wait a while before trying again.";
        default:
          if (/already.*(registered|exists|used)/i.test(error?.message || "")) {
            return "That email address is already linked to another Donut Studio account.";
          }
          return "Couldn’t update your email address. Please try again later.";
      }
    }
    return "Couldn’t update your name. Please try again later.";
  }

  function recoveryErrorMessage(error) {
    if (error?.name === "AuthRetryableFetchError") {
      return error.status === 0
        ? "Couldn’t reach Donut Studio’s account service. Check your connection and try again."
        : "Donut Studio can’t send password reset emails right now. Check Supabase SMTP or try again later.";
    }
    switch (error?.code) {
      case "email_address_invalid":
      case "validation_failed":
        return "Enter a valid email address.";
      case "email_address_not_authorized":
      case "email_provider_disabled":
        return "Donut Studio can’t send password reset emails right now. Check Supabase SMTP or try again later.";
      case "over_email_send_rate_limit":
      case "over_request_rate_limit":
        return "Too many password reset requests. Wait a while before trying again.";
      default:
        if (/email|recovery|smtp|mail/i.test(error?.message || "") || error?.status >= 500) {
          return "Donut Studio can’t send password reset emails right now. Check Supabase SMTP or try again later.";
        }
        return "Password reset is temporarily unavailable. Please try again later.";
    }
  }

  const buttons = [];
  const header = document.querySelector("header");
  const manualTrigger = document.body.hasAttribute("data-account-manual");
  const settingsPage = document.body.hasAttribute("data-account-settings");
  const settingsUrl = new URL("account-settings/", document.baseURI);
  const getSettingsUrl = () => {
    const destination = new URL(settingsUrl);
    const section = /^#[\w-]+$/.test(location.hash) && location.hash !== "#account" ? location.hash : "";
    destination.searchParams.set("from", location.pathname + section);
    return destination;
  };
  const welcomePrompt = document.body.hasAttribute("data-account-welcome");
  const accountCopy = welcomePrompt
    ? "Sign in or create an account to save your timetable and sync your attendance across devices."
    : "Use your Donut Studio account across all Donut Studio pages.";
  if (!header && !manualTrigger && !settingsPage) return;

  if (!manualTrigger && !settingsPage) {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "account-trigger";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-label", "Open Donut Studio account");
    trigger.textContent = "Account";
    const host = header.querySelector(".nav-actions, .tools");
    let themeControl = null;
    if (host) {
      themeControl = host.querySelector(".hub-theme-toggle, .theme-toggle, .tg");
      const downloadLink = host.querySelector(".nav-download");
      if (themeControl) {
        if (downloadLink) host.insertBefore(downloadLink, themeControl);
        themeControl.insertAdjacentElement("afterend", trigger);
      } else host.append(trigger);
    }
    else {
      themeControl = header.querySelector(".hub-theme-toggle");
      const navigation = header.querySelector("nav");
      if (themeControl) {
        const actions = document.createElement("div");
        actions.className = "account-actions";
        themeControl.parentNode.insertBefore(actions, themeControl);
        actions.append(themeControl, trigger);
      }
      else if (navigation) navigation.insertAdjacentElement("afterend", trigger);
      else header.append(trigger);
    }
    buttons.push(trigger);
  }

  const layer = document.createElement("div");
  layer.className = "account-layer";
  layer.hidden = true;
  layer.innerHTML = `
    <section class="account-dialog" role="dialog" aria-modal="true" aria-labelledby="account-title" aria-describedby="account-copy" tabindex="-1">
      <button class="account-close" type="button" aria-label="Close account dialog">×</button>
      <p class="account-eyebrow">Your Donut Studio account</p>
      <h2 class="account-title" id="account-title">One account, every Donut Studio app.</h2>
      <p class="account-copy" id="account-copy">${accountCopy}</p>
      <p class="account-preview-note"></p>
      <div class="account-tabs" role="tablist" aria-label="Account options">
        <button class="account-tab" id="account-tab-create" type="button" role="tab" aria-selected="true" aria-controls="account-panel-create">Create account</button>
        <button class="account-tab" id="account-tab-signin" type="button" role="tab" aria-selected="false" aria-controls="account-panel-signin" tabindex="-1">Sign in</button>
      </div>
      <div class="account-panel" id="account-panel-signin" role="tabpanel" aria-labelledby="account-tab-signin" hidden>
        <form data-account-form="signin">
          <label class="account-label" for="account-email-signin">Email address</label>
          <input class="account-input" id="account-email-signin" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
          <label class="account-label" for="account-password-signin">Password</label>
          <div class="account-password-wrap">
            <input class="account-input" id="account-password-signin" name="password" type="password" autocomplete="current-password" required>
            <button class="account-password-toggle" type="button" data-toggle-password aria-label="Show password" aria-pressed="false"></button>
          </div>
          <button class="account-reset-link" type="button" data-reset-password>Forgot password?</button>
          <button class="account-primary" type="submit">Sign in</button>
          <p class="account-message" aria-live="polite"></p>
        </form>
      </div>
      <div class="account-panel" id="account-panel-create" role="tabpanel" aria-labelledby="account-tab-create">
        <form data-account-form="create">
          <label class="account-label" for="account-name-create">Full name</label>
          <input class="account-input" id="account-name-create" name="name" autocomplete="name" placeholder="Your name" required>
          <label class="account-label" for="account-email-create">Email address</label>
          <input class="account-input" id="account-email-create" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
          <label class="account-label" for="account-password-create">Password</label>
          <div class="account-password-wrap">
            <input class="account-input" id="account-password-create" name="password" type="password" autocomplete="new-password" minlength="8" required>
            <button class="account-password-toggle" type="button" data-toggle-password aria-label="Show password" aria-pressed="false"></button>
          </div>
          <button class="account-primary" type="submit">Create account</button>
          <p class="account-message" aria-live="polite"></p>
        </form>
      </div>
      <div class="account-panel" id="account-panel-reset" hidden>
        <form data-password-reset-form>
          <label class="account-label" for="account-password-new">New password</label>
          <div class="account-password-wrap">
            <input class="account-input" id="account-password-new" name="password" type="password" autocomplete="new-password" minlength="8" required>
            <button class="account-password-toggle" type="button" data-toggle-password aria-label="Show password" aria-pressed="false"></button>
          </div>
          <button class="account-primary" type="submit">Save new password</button>
          <p class="account-message" aria-live="polite"></p>
        </form>
      </div>
      ${welcomePrompt ? '<button class="account-reset-link account-guest" type="button" hidden>Continue without signing in</button>' : ""}
    </section>`;
  document.body.append(layer);

  const eyeSvg = (visible) => visible
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-6.94M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-3.17 4.49"/><path d="M1 1l22 22"/><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  layer.querySelectorAll("[data-toggle-password]").forEach((btn) => {
    btn.innerHTML = eyeSvg(false);
    btn.addEventListener("click", () => {
      const input = btn.previousElementSibling;
      if (!input) return;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.setAttribute("aria-pressed", String(show));
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      btn.innerHTML = eyeSvg(show);
    });
  });

  const dialog = layer.querySelector(".account-dialog");
  const closeButton = layer.querySelector(".account-close");
  const guestButton = layer.querySelector(".account-guest");
  const tabs = [...layer.querySelectorAll("[role=tab]")];
  const panels = [...layer.querySelectorAll("[role=tabpanel]")];
  const displayName = (user) => user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split("@")[0] || "Donut Studio member";
  const getSafeRedirect = () => {
    const allowedOrigins = new Set(["https://user-cariv.github.io", "http://127.0.0.1:4173", "http://localhost:4173"]);
    const origin = allowedOrigins.has(window.location.origin) ? window.location.origin : "https://user-cariv.github.io";
    const path = origin === "https://user-cariv.github.io" ? "/Donut-Studio/" : "/";
    return `${origin}${path}`;
  };
  const username = (user) => {
    const value = user?.user_metadata?.username;
    return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{2,23}$/.test(value) ? value : "";
  };
  const readAccount = () => {
    if (!authUser) return null;
    const email = authUser.email || "";
    const pendingEmail = authUser.new_email && authUser.new_email.toLowerCase() !== email.toLowerCase() ? authUser.new_email : "";
    return { name: displayName(authUser), username: username(authUser), email, pendingEmail };
  };
  const accountLinks = [...document.querySelectorAll("[data-account-link]")];
  const updateTriggers = () => {
    const user = readAccount();
    [...buttons, ...accountLinks].forEach((button) => {
      const label = button.querySelector("[data-account-label]") || button;
      label.textContent = user ? (user.username || user.name) : "Account";
      if (button.tagName === "A") button.href = user && !button.hasAttribute("data-account-local")
        ? getSettingsUrl() : location.pathname + location.search + "#account";
      button.dataset.signedIn = String(Boolean(user));
      button.setAttribute("aria-label", user ? `Account for ${user.email}` : (button.tagName === "A" ? "Account" : "Open Donut Studio account"));
    });
  };
  const setTab = (name) => {
    tabs.forEach((tab) => {
      const selected = tab.id === `account-tab-${name}`;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    panels.forEach((panel) => { panel.hidden = panel.id !== `account-panel-${name}`; });
  };
  const open = (tab = "create", automatic = false) => {
    if (readAccount()) {
      if (!settingsPage) window.location.assign(getSettingsUrl());
      return;
    }
    if (guestButton) guestButton.hidden = !automatic;
    layer.hidden = false;
    document.body.style.overflow = "hidden";
    setTab(tab);
    if (automatic) dialog.focus({ preventScroll: true });
    else layer.querySelector(`#account-panel-${tab} input`)?.focus();
  };
  const close = () => {
    layer.hidden = true;
    document.body.style.overflow = "";
  };
  const notifyAttendanceSession = () => {
    window.dispatchEvent(new Event("donut-account-change"));
    if (!manualTrigger) return;
    const user = authUser ? { id: authUser.id, ...readAccount() } : null;
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("donut-attendance-session", {
      detail: { client: supabaseClient, user },
    })), 0);
  };
  const updateName = async (rawName) => {
    const nextName = String(rawName || "").trim().slice(0, 80);
    if (!supabaseClient || !authUser) return { ok: false, message: "Sign in to update your name." };
    if (!nextName) return { ok: false, message: "Enter your full name." };
    const storedName = authUser.user_metadata?.full_name || authUser.user_metadata?.name || "";
    if (nextName === storedName) return { ok: true, message: "Name is already up to date.", user: readAccount() };
    const { data, error } = await supabaseClient.auth.updateUser({ data: { full_name: nextName } });
    if (error) return { ok: false, message: profileErrorMessage(error, "name") };
    if (data?.user) {
      authUser = data.user;
      updateTriggers();
      notifyAttendanceSession();
    }
    return { ok: true, message: "Name updated.", user: readAccount() };
  };
  const updateEmail = async (rawEmail) => {
    const nextEmail = String(rawEmail || "").trim();
    if (!supabaseClient || !authUser) return { ok: false, message: "Sign in to update your email." };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) return { ok: false, message: "Enter a valid email address." };
    if (nextEmail.toLowerCase() === (authUser.email || "").toLowerCase()) {
      return { ok: false, message: "Enter a different email address." };
    }
    const { data, error } = await supabaseClient.auth.updateUser({ email: nextEmail }, { emailRedirectTo: getSafeRedirect() });
    if (error) return { ok: false, message: profileErrorMessage(error, "email") };
    if (data?.user) {
      authUser = data.user;
      updateTriggers();
      notifyAttendanceSession();
    }
    const changedImmediately = data?.user?.email?.toLowerCase() === nextEmail.toLowerCase();
    return {
      ok: true,
      message: changedImmediately
        ? "Email address updated."
        : "Check your inbox to confirm your new email address (and your current email if required).",
      user: readAccount(),
    };
  };
  const signOut = async (options = {}) => {
    if (!supabaseClient) return { ok: false, message: "Sign-out is unavailable." };
    const { error } = await supabaseClient.auth.signOut({ scope: "global" });
    if (error) return { ok: false, message: error.message || "Couldn’t sign out. Try again." };
    const shouldRedirectToSettings = options?.redirect !== false && settingsPage;
    if (shouldRedirectToSettings && (location.pathname !== settingsUrl.pathname || location.search || location.hash)) {
      location.replace(settingsUrl);
    }
    return { ok: true };
  };
  const updateUsername = async (rawUsername) => {
    const next = String(rawUsername || "").trim();
    if (!supabaseClient || !authUser) return { ok: false, message: "Sign in to update your username." };
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,23}$/.test(next)) {
      return { ok: false, message: "Use 3–24 characters. Start with a letter or number. You can also use periods, underscores, and hyphens." };
    }
    if (next === username(authUser)) return { ok: true, message: "Username is already up to date." };
    const { data, error } = await supabaseClient.auth.updateUser({ data: { username: next } });
    if (error) return { ok: false, message: "Could not update your username. Try again." };
    if (data?.user) {
      authUser = data.user;
      updateTriggers();
      notifyAttendanceSession();
    }
    return { ok: true, message: "Username updated." };
  };
  const resetProfile = () => {
    layer.querySelector(".account-title").textContent = "One account, every Donut Studio app.";
    layer.querySelector(".account-copy").textContent = accountCopy;
    layer.querySelector(".account-preview-note").textContent = "";
    layer.querySelector(".account-tabs").hidden = false;
    const resetPanel = layer.querySelector("#account-panel-reset");
    if (resetPanel) resetPanel.hidden = true;
    setTab("create");
  };

  const userProfileSignature = (user) => {
    if (!user) return "";
    const meta = user.user_metadata || {};
    return JSON.stringify([user.id || "", user.email || "", user.new_email || "", meta.username || "", meta.full_name || "", meta.name || ""]);
  };
  let lastRemoteSyncAt = 0;
  let remoteSyncPromise = null;
  let refreshingSession = false;
  const syncRemoteUser = async (force = false) => {
    if (!supabaseClient || !authUser) return readAccount();
    const now = Date.now();
    if (!force && now - lastRemoteSyncAt < 2000) return readAccount();
    if (remoteSyncPromise) return remoteSyncPromise;
    lastRemoteSyncAt = now;
    remoteSyncPromise = (async () => {
      try {
        let { data, error } = await supabaseClient.auth.getUser();
        const authInvalid = (err) => Boolean(err && err.name !== "AuthRetryableFetchError" && (err.status === 400 || err.status === 401 || err.status === 403));
        if (error && (error.status === 401 || error.status === 403) && !refreshingSession) {
          refreshingSession = true;
          try {
            const refreshed = await supabaseClient.auth.refreshSession();
            if (!refreshed.error && refreshed.data?.user) {
              ({ data, error } = await supabaseClient.auth.getUser());
            } else if (authInvalid(refreshed.error)) {
              await supabaseClient.auth.signOut({ scope: "local" }).catch(() => {});
              authUser = null;
              updateTriggers();
              notifyAttendanceSession();
              resetProfile();
              return null;
            }
          } finally {
            refreshingSession = false;
          }
        } else if (authInvalid(error)) {
          await supabaseClient.auth.signOut({ scope: "local" }).catch(() => {});
          authUser = null;
          updateTriggers();
          notifyAttendanceSession();
          resetProfile();
          return null;
        }
        if (error || !data?.user) return readAccount();
        const remoteUser = data.user;
        if (!authUser || remoteUser.id !== authUser.id || userProfileSignature(remoteUser) !== userProfileSignature(authUser)) {
          authUser = remoteUser;
          updateTriggers();
          notifyAttendanceSession();
          if (!refreshingSession) {
            refreshingSession = true;
            try {
              await supabaseClient.auth.refreshSession();
            } catch {
              // Ignore transient token refresh failures; live state already reflects server user.
            } finally {
              refreshingSession = false;
            }
          }
        }
      } catch {
        // Keep cached state when offline or on transient network errors.
      } finally {
        remoteSyncPromise = null;
      }
      return readAccount();
    })();
    return remoteSyncPromise;
  };

  let accountPrefs = { theme: "auto", boost_currency: "INR" };
  let prefsUserId = null;
  let prefsChannel = null;

  const teardownPreferences = () => {
    if (prefsChannel && supabaseClient) {
      try { supabaseClient.removeChannel(prefsChannel); } catch (_) {}
    }
    prefsChannel = null;
    prefsUserId = null;
  };

  const applyPreferenceRow = (row) => {
    const theme = row?.theme === "dark" || row?.theme === "light" || row?.theme === "auto" ? row.theme : "auto";
    const boost_currency = typeof row?.boost_currency === "string" && /^[A-Z]{3}$/.test(row.boost_currency) ? row.boost_currency : "INR";
    accountPrefs = { theme, boost_currency };
    window.DonutTheme?.applyAccountTheme?.(theme);
    window.dispatchEvent(new CustomEvent("donut-preferences-change", { detail: { ...accountPrefs } }));
  };

  const loadPreferences = async (userId) => {
    if (!supabaseClient || !userId) return;
    try {
      const { data, error } = await supabaseClient
        .from("account_preferences")
        .select("theme, boost_currency")
        .eq("user_id", userId)
        .maybeSingle();
      if (error || authUser?.id !== userId) return;
      if (data) {
        applyPreferenceRow(data);
      } else {
        const initialTheme = window.DonutTheme?.hasPreference?.() ? window.DonutTheme.getPreference() : "auto";
        await savePreferences({ theme: initialTheme, boost_currency: accountPrefs.boost_currency });
      }
    } catch {
      // Ignore transient preference read failures.
    }
  };

  const subscribePreferences = (userId) => {
    if (!supabaseClient?.channel || !userId) return;
    teardownPreferences();
    prefsUserId = userId;
    try {
      prefsChannel = supabaseClient
        .channel(`account-prefs-${userId}`)
        .on("postgres_changes", {
          event: "*",
          schema: "public",
          table: "account_preferences",
          filter: `user_id=eq.${userId}`,
        }, (payload) => {
          if (authUser?.id !== userId) return;
          if (payload.eventType === "DELETE") applyPreferenceRow(null);
          else if (payload.new) applyPreferenceRow(payload.new);
        })
        .subscribe();
    } catch {
      prefsChannel = null;
    }
  };

  const syncAccountPreferences = (user) => {
    const nextId = user?.id || null;
    if (!nextId) {
      teardownPreferences();
      accountPrefs = { theme: "auto", boost_currency: "INR" };
      window.DonutTheme?.applyAccountTheme?.(null);
      window.dispatchEvent(new CustomEvent("donut-preferences-change", { detail: { ...accountPrefs } }));
      return;
    }
    if (prefsUserId !== nextId) {
      subscribePreferences(nextId);
      loadPreferences(nextId);
    }
  };

  const savePreferences = async (patch) => {
    if (!patch || typeof patch !== "object") return false;
    const next = {
      theme: patch.theme === "dark" || patch.theme === "light" || patch.theme === "auto" ? patch.theme : accountPrefs.theme,
      boost_currency: typeof patch.boost_currency === "string" && /^[A-Z]{3}$/.test(patch.boost_currency)
        ? patch.boost_currency : accountPrefs.boost_currency,
    };
    accountPrefs = next;
    if (!supabaseClient || !authUser?.id) return false;
    try {
      const { error } = await supabaseClient
        .from("account_preferences")
        .upsert({ user_id: authUser.id, ...next, updated_at: new Date().toISOString() });
      return !error;
    } catch {
      return false;
    }
  };

  window.addEventListener("donut-theme-user-change", (event) => {
    const nextTheme = event.detail?.theme;
    if (nextTheme) void savePreferences({ theme: nextTheme });
  });

  const appActivityLastSent = new Map();
  const trackApp = async (product, platform, kind = "active", version = "") => {
    if (!supabaseClient || !config?.url || !config?.publishableKey || !product || !platform) return false;
    let userId = authUser?.id || null;
    let accessToken = null;
    try {
      const { data } = await supabaseClient.auth.getSession();
      accessToken = data?.session?.access_token || null;
      userId = userId || data?.session?.user?.id || null;
    } catch {
      accessToken = null;
    }
    if (!userId || !accessToken) return false;
    const key = `${userId}:${product}:${platform}:${kind}`;
    const now = Date.now();
    const minInterval = kind === "active" ? 90 * 1000 : 2000;
    if (now - (appActivityLastSent.get(key) || 0) < minInterval) return false;
    appActivityLastSent.set(key, now);
    try {
      const response = await fetch(`${config.url}/rest/v1/rpc/record_user_app_activity`, {
        method: "POST",
        keepalive: true,
        headers: {
          apikey: config.publishableKey,
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          p_product: product,
          p_platform: platform,
          p_kind: kind,
          p_version: typeof version === "string" ? version.slice(0, 32) : "",
        }),
      });
      if (!response.ok) {
        appActivityLastSent.delete(key);
        return false;
      }
      return true;
    } catch {
      appActivityLastSent.delete(key);
      return false;
    }
  };

  window.DonutAccount = {
    getUser: readAccount,
    getUserId: () => authUser?.id || null,
    getClient: () => supabaseClient,
    getPreferences: () => ({ ...accountPrefs }),
    savePreferences,
    trackApp,
    isReady: () => authReady,
    getSettingsUrl,
    open,
    updateName,
    updateUsername,
    updateEmail,
    signOut,
    sync: () => syncRemoteUser(true),
  };
  window.DonutAccount.askProductHelp = async (prompt, reference) => {
    if (!authUser?.email_confirmed_at || !supabaseClient) return null;
    const { data, error } = await supabaseClient.functions.invoke("donut-admin", {
      body: { action: "product_help", prompt, reference },
    });
    return !error && typeof data?.text === "string" ? data : null;
  };

  buttons.forEach((button) => button.addEventListener("click", () => open()));
  if (manualTrigger || settingsPage) {
    document.addEventListener("click", (event) => {
      const trigger = event.target.closest("[data-donut-account]");
      if (trigger) {
        const mode = trigger.dataset.donutAccount;
        open(mode === "signin" ? "signin" : "create");
      }
    });
  }
  closeButton.addEventListener("click", close);
  guestButton?.addEventListener("click", close);
  layer.addEventListener("click", (event) => { if (event.target === layer) close(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !layer.hidden) close(); });
  tabs.forEach((tab) => tab.addEventListener("click", () => setTab(tab.id.replace("account-tab-", ""))));
  layer.querySelectorAll("form[data-account-form]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const email = String(data.get("email") || "").trim();
      const name = String(data.get("name") || "").trim();
      const password = String(data.get("password") || "");
      const message = form.querySelector(".account-message");
      const submit = form.querySelector('button[type="submit"]');
      message.dataset.kind = "";
      if (!supabaseClient) {
        message.textContent = "Donut Studio sign-in could not load. Refresh the page and try again.";
        message.dataset.kind = "error";
        return;
      }
      const originalText = submit.textContent;
      submit.disabled = true;
      submit.textContent = form.dataset.accountForm === "create" ? "Creating account…" : "Signing in…";
      message.textContent = "";
      try {
        const redirectTo = getSafeRedirect();
        const result = form.dataset.accountForm === "create"
          ? await supabaseClient.auth.signUp({
            email,
            password,
            options: { data: { full_name: name }, emailRedirectTo: redirectTo },
          })
          : await signInFromAccount(email, password);
        if (result.redirected) return;
        if (result.error) throw result.error;
        if (form.dataset.accountForm === "create" && !result.data.session) {
          message.textContent = "Check your email for a confirmation link to finish creating your account.";
        } else {
          message.textContent = "You’re signed in.";
          updateTriggers();
          close();
        }
      } catch (error) {
        message.textContent = form.dataset.accountForm === "create"
          ? signupErrorMessage(error)
          : "Email or password is incorrect, or sign-in is temporarily unavailable.";
        message.dataset.kind = "error";
      } finally {
        submit.disabled = false;
        submit.textContent = originalText;
      }
    });
  });
  layer.querySelectorAll("[data-reset-password]").forEach((button) => button.addEventListener("click", async () => {
    const form = button.closest("form");
    const message = form?.querySelector(".account-message");
    const email = String(form?.elements.email?.value || "").trim();
    if (!supabaseClient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (message) {
        message.textContent = "Enter a valid email address above, then click Forgot password?.";
        message.dataset.kind = "error";
      }
      form?.elements.email?.focus();
      return;
    }
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "Sending reset link…";
    if (message) {
      message.textContent = "";
      message.dataset.kind = "";
    }
    try {
      const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: getSafeRedirect() });
      if (error) throw error;
      // Same response whether the account exists or not.
      if (message) {
        message.textContent = "If an account matches that email, password reset instructions will arrive shortly.";
        message.dataset.kind = "";
      }
    } catch (error) {
      if (message) {
        message.textContent = recoveryErrorMessage(error);
        message.dataset.kind = "error";
      }
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  }));
  layer.querySelector("[data-password-reset-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const message = form.querySelector(".account-message");
    const submit = form.querySelector('button[type="submit"]');
    const originalText = submit.textContent;
    submit.disabled = true;
    submit.textContent = "Saving…";
    message.textContent = "";
    message.dataset.kind = "";
    try {
      const { error } = await supabaseClient.auth.updateUser({ password: String(new FormData(form).get("password") || "") });
      if (error) throw error;
      form.reset();
      await supabaseClient.auth.signOut({ scope: "global" });
      resetProfile();
      setTab("signin");
      const signinMessage = layer.querySelector("#account-panel-signin .account-message");
      if (signinMessage) {
        layer.querySelector(".account-title").textContent = "Sign in to Donut Studio.";
        layer.querySelector(".account-copy").textContent = "Use your email and new password.";
        layer.querySelector(".account-tabs").hidden = false;
        signinMessage.textContent = "Password updated. Sign in with your new password.";
        signinMessage.dataset.kind = "";
      }
    } catch {
      message.textContent = "Could not update the password. The link may have expired; request another reset email.";
      message.dataset.kind = "error";
    } finally {
      submit.disabled = false;
      submit.textContent = originalText;
    }
  });
  if (supabaseClient) {
    const callbackParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const isRecoveryCallback = callbackParams.get("type") === "recovery" || hashParams.get("type") === "recovery";
    if (isRecoveryCallback) recovering = true;
    const returningFromAuthLink = callbackParams.has("code") && !isRecoveryCallback && !invitationToken;
    const authNotice = callbackParams.get("message");
    const authError = callbackParams.get("error_description") || hashParams.get("error_description");
    supabaseClient.auth.onAuthStateChange((event, session) => {
      const nextUser = session?.user || null;
      const unchangedRefresh = authReady && event === "TOKEN_REFRESHED" && userProfileSignature(nextUser) === userProfileSignature(authUser);
      authReady = true;
      authUser = nextUser;
      if (!unchangedRefresh) {
        updateTriggers();
        notifyAttendanceSession();
      }
      syncAccountPreferences(authUser);
      if (authUser && (event === "INITIAL_SESSION" || event === "SIGNED_IN")) {
        syncRemoteUser(true);
      }
      const invited = Boolean(invitationToken && session?.access_token === invitationToken);
      if (event === "PASSWORD_RECOVERY" || invited) {
        recovering = true;
        if (invited) invitationToken = null;
        layer.hidden = false;
        document.body.style.overflow = "hidden";
        layer.querySelector(".account-title").textContent = "Choose a new password.";
        layer.querySelector(".account-copy").textContent = "Use a new password for your Donut Studio account.";
        layer.querySelector(".account-preview-note").textContent = invited
          ? "Your invitation is confirmed. Choose a password, then sign in with it."
          : "Your reset link is verified. Set a new password to continue.";
        layer.querySelector(".account-tabs").hidden = true;
        panels.forEach((panel) => { panel.hidden = true; });
        layer.querySelector("#account-panel-reset").hidden = false;
        layer.querySelector("#account-password-new")?.focus();
      } else if (authUser && returningFromAuthLink && !recovering && !settingsPage) {
        window.location.replace(settingsUrl);
      } else if (authUser && !layer.hidden && !recovering && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
        close();
      } else if (event === "SIGNED_OUT") {
        recovering = false;
        resetProfile();
      } else if (event === "INITIAL_SESSION" && welcomePrompt && !authUser && !returningFromAuthLink && !authError && layer.hidden) {
        open("create", true);
      }
    });
    window.addEventListener("focus", () => { syncRemoteUser(); if (authUser?.id) loadPreferences(authUser.id); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { syncRemoteUser(); if (authUser?.id) loadPreferences(authUser.id); } });
    window.addEventListener("pageshow", (event) => { if (event.persisted) { syncRemoteUser(true); if (authUser?.id) loadPreferences(authUser.id); } });
    setInterval(() => { if (!document.hidden && authUser) syncRemoteUser(); }, 20000);
    window.addEventListener("storage", (event) => {
      if (event.key !== "donut-auth") return;
      supabaseClient.auth.getSession().then(({ data }) => {
        const nextUser = data?.session?.user || null;
        if (!nextUser && authUser) {
          authUser = null;
          updateTriggers();
          notifyAttendanceSession();
          syncAccountPreferences(null);
          resetProfile();
          return;
        }
        if (nextUser && userProfileSignature(nextUser) !== userProfileSignature(authUser)) {
          authUser = nextUser;
          updateTriggers();
          notifyAttendanceSession();
          syncAccountPreferences(authUser);
        }
        if (nextUser) syncRemoteUser(true);
      }).catch(() => {});
    });
    if (authNotice) {
      open();
      layer.querySelector(".account-preview-note").textContent = authNotice;
    }
    if (authError) {
      open("signin");
      const message = layer.querySelector("#account-panel-signin .account-message");
      message.textContent = "This account link could not be verified. Please try again.";
      message.dataset.kind = "error";
    }
  } else if (welcomePrompt) open("create", true);

  const themeControls = [...document.querySelectorAll(".hub-theme-toggle, .theme-toggle, #theme")];
  const updateThemeLabels = () => {
    const isDark = document.body.classList.contains("dark-mode") || document.documentElement.getAttribute("data-theme") === "dark";
    themeControls.forEach((button) => {
      const nextTheme = isDark ? "light" : "dark";
      button.innerHTML = nextTheme === "dark"
        ? '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.804a6.5 6.5 0 0 0 8.268 8.268c.344-.215.826-.003.803.4Z"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>';
      button.setAttribute("aria-label", `Switch to ${nextTheme} mode`);
      button.title = `Switch to ${nextTheme} mode`;
    });
  };
  updateThemeLabels();
  window.addEventListener("donut-theme-change", updateThemeLabels);
  document.addEventListener("click", (event) => {
    if (event.target.closest(".hub-theme-toggle, .theme-toggle, #theme")) window.setTimeout(updateThemeLabels, 0);
  });
  window.addEventListener("hashchange", updateTriggers);
  updateTriggers();
})();
