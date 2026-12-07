(() => {
  const config = window.DONUT_SUPABASE_CONFIG || {};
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

  const buttons = [];
  const header = document.querySelector("header");
  const manualTrigger = document.body.hasAttribute("data-account-manual");
  const welcomePrompt = document.body.hasAttribute("data-account-welcome");
  const accountCopy = welcomePrompt
    ? "Sign in or create an account to save your timetable and sync your attendance across devices."
    : "Use your Donut Studio account across all Donut Studio pages.";
  if (!header && !manualTrigger) return;

  if (!manualTrigger) {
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
          <input class="account-input" id="account-password-signin" name="password" type="password" autocomplete="current-password" required>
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
          <input class="account-input" id="account-password-create" name="password" type="password" autocomplete="new-password" minlength="8" required>
          <button class="account-primary" type="submit">Create account</button>
          <p class="account-message" aria-live="polite"></p>
        </form>
      </div>
      <div class="account-panel" id="account-panel-reset" hidden>
        <form data-password-reset-form>
          <label class="account-label" for="account-password-new">New password</label>
          <input class="account-input" id="account-password-new" name="password" type="password" autocomplete="new-password" minlength="8" required>
          <button class="account-primary" type="submit">Save new password</button>
          <p class="account-message" aria-live="polite"></p>
        </form>
      </div>
      ${welcomePrompt ? '<button class="account-reset-link account-guest" type="button" hidden>Continue without signing in</button>' : ""}
    </section>`;
  document.body.append(layer);

  const dialog = layer.querySelector(".account-dialog");
  const closeButton = layer.querySelector(".account-close");
  const guestButton = layer.querySelector(".account-guest");
  let welcomeOpen = false;
  const tabs = [...layer.querySelectorAll("[role=tab]")];
  const panels = [...layer.querySelectorAll("[role=tabpanel]")];
  const displayName = (user) => user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split("@")[0] || "Donut Studio member";
  const getSafeRedirect = () => {
    const allowedOrigins = new Set(["https://user-cariv.github.io", "http://127.0.0.1:4173", "http://localhost:4173"]);
    const origin = allowedOrigins.has(window.location.origin) ? window.location.origin : "https://user-cariv.github.io";
    const path = origin === "https://user-cariv.github.io" ? "/Donut/" : "/";
    return `${origin}${path}`;
  };
  const readAccount = () => authUser ? { name: displayName(authUser), email: authUser.email || "" } : null;
  const accountLinks = [...document.querySelectorAll("[data-account-link]")];
  const updateTriggers = () => {
    const user = readAccount();
    [...buttons, ...accountLinks].forEach((button) => {
      button.textContent = user ? (user.name || user.email.split("@")[0]) : "Account";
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
    welcomeOpen = automatic;
    if (guestButton) guestButton.hidden = !automatic;
    layer.hidden = false;
    document.body.style.overflow = "hidden";
    setTab(readAccount() ? "signin" : tab);
    if (readAccount()) {
      showProfile();
      if (tab === "name" || tab === "email") layer.querySelector(`#account-${tab}-edit`)?.focus();
    } else if (automatic) dialog.focus({ preventScroll: true });
    else layer.querySelector(`#account-panel-${tab} input`)?.focus();
  };
  const close = () => {
    welcomeOpen = false;
    layer.hidden = true;
    document.body.style.overflow = "";
  };
  const notifyAttendanceSession = () => {
    if (!manualTrigger) return;
    const user = authUser ? { id: authUser.id, email: authUser.email || "", name: displayName(authUser) } : null;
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
      if (!layer.hidden && readAccount()) showProfile(true);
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
      if (!layer.hidden && readAccount()) showProfile(true);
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
  const signOut = async () => {
    if (!supabaseClient) return { ok: false, message: "Sign-out is unavailable." };
    const { error } = await supabaseClient.auth.signOut({ scope: "global" });
    if (error) return { ok: false, message: error.message || "Couldn’t sign out. Try again." };
    return { ok: true };
  };
  const showProfile = (preserveStatus = false) => {
    const user = readAccount();
    if (!user) return;
    layer.querySelector(".account-title").textContent = `Welcome${user.name ? `, ${user.name.split(" ")[0]}` : " back"}.`;
    layer.querySelector(".account-copy").textContent = "Your account is ready across the Donut Studio website.";
    if (!preserveStatus || !layer.querySelector(".account-preview-note").textContent) {
      layer.querySelector(".account-preview-note").textContent = `Signed in securely as ${user.email}.`;
    }
    layer.querySelector(".account-tabs").hidden = true;
    panels.forEach((panel) => { panel.hidden = true; });
    let card = layer.querySelector(".account-user-card");
    if (!card) {
      card = document.createElement("div");
      card.className = "account-user-card";
      card.innerHTML = '<span class="account-avatar" aria-hidden="true"></span><span><strong></strong><small></small></span>';
      dialog.append(card);
      const formsWrap = document.createElement("div");
      formsWrap.className = "account-profile-forms";
      formsWrap.innerHTML = `
        <form class="account-profile-form" data-profile-form="name">
          <label class="account-label" for="account-name-edit">Full name</label>
          <div class="account-inline-row">
            <input class="account-input" id="account-name-edit" name="name" autocomplete="name" maxlength="80" placeholder="Your name" required>
            <button class="account-inline-btn" type="submit">Save</button>
          </div>
          <p class="account-message" aria-live="polite"></p>
        </form>
        <form class="account-profile-form" data-profile-form="email" novalidate>
          <label class="account-label" for="account-email-edit">Email address</label>
          <div class="account-inline-row">
            <input class="account-input" id="account-email-edit" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
            <button class="account-inline-btn" type="submit">Change</button>
          </div>
          <p class="account-message" aria-live="polite"></p>
        </form>`;
      const handlers = { name: { fn: updateName, busy: "Saving…", field: "name" }, email: { fn: updateEmail, busy: "Updating…", field: "email" } };
      formsWrap.querySelectorAll("form[data-profile-form]").forEach((form) => {
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          const cfg = handlers[form.dataset.profileForm];
          const input = form.querySelector("input");
          const button = form.querySelector('button[type="submit"]');
          const message = form.querySelector(".account-message");
          const original = button.textContent;
          button.disabled = true;
          button.textContent = cfg.busy;
          message.textContent = "";
          message.dataset.kind = "";
          try {
            const res = await cfg.fn(input?.value);
            message.textContent = res.message;
            message.dataset.kind = res.ok ? "" : "error";
          } finally {
            button.disabled = false;
            button.textContent = original;
          }
        });
      });
      dialog.append(formsWrap);
      const signout = document.createElement("button");
      signout.type = "button";
      signout.className = "account-secondary";
      signout.textContent = "Sign out";
      signout.addEventListener("click", async () => {
        signout.disabled = true;
        const res = await signOut();
        if (!res.ok) {
          layer.querySelector(".account-preview-note").textContent = res.message;
          signout.disabled = false;
        }
      });
      dialog.append(signout);
    }
    card.querySelector(".account-avatar").textContent = user.name.slice(0, 1).toUpperCase();
    card.querySelector("strong").textContent = user.name || "Donut Studio member";
    card.querySelector("small").textContent = user.email;
    const nameEdit = layer.querySelector("#account-name-edit");
    const emailEdit = layer.querySelector("#account-email-edit");
    if (nameEdit && (!preserveStatus || document.activeElement !== nameEdit)) nameEdit.value = user.name || "";
    if (emailEdit && (!preserveStatus || document.activeElement !== emailEdit)) emailEdit.value = user.email || "";
    if (!preserveStatus) {
      layer.querySelectorAll(".account-profile-form .account-message").forEach((el) => {
        el.textContent = "";
        el.dataset.kind = "";
      });
    }
  };
  const resetProfile = () => {
    layer.querySelector(".account-user-card")?.remove();
    layer.querySelector(".account-profile-forms")?.remove();
    layer.querySelector(".account-secondary")?.remove();
    layer.querySelector(".account-title").textContent = "One account, every Donut Studio app.";
    layer.querySelector(".account-copy").textContent = accountCopy;
    layer.querySelector(".account-preview-note").textContent = "";
    layer.querySelector(".account-tabs").hidden = false;
    setTab("create");
  };

  window.DonutAccount = { getUser: readAccount, open, updateName, updateEmail, signOut };

  buttons.forEach((button) => button.addEventListener("click", () => open()));
  if (manualTrigger) {
    document.addEventListener("click", (event) => {
      const trigger = event.target.closest("[data-donut-account]");
      if (trigger) {
        const mode = trigger.dataset.donutAccount;
        open(mode === "signin" || mode === "name" || mode === "email" ? mode : "create");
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
          : await supabaseClient.auth.signInWithPassword({ email, password });
        if (result.error) throw result.error;
        if (form.dataset.accountForm === "create" && !result.data.session) {
          message.textContent = "Check your email for a confirmation link to finish creating your account.";
        } else {
          message.textContent = "You’re signed in.";
          updateTriggers();
          showProfile();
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
    if (!supabaseClient || !email) {
      message.textContent = "Enter your email address, then request a password reset.";
      message.dataset.kind = "error";
      return;
    }
    button.disabled = true;
    try {
      const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: getSafeRedirect() });
      if (error) throw error;
      // Same response whether the account exists or not.
      message.textContent = "If an account matches that email, password reset instructions will arrive shortly.";
      message.dataset.kind = "";
    } catch {
      message.textContent = "Password reset is temporarily unavailable. Please try again later.";
      message.dataset.kind = "error";
    } finally {
      button.disabled = false;
    }
  }));
  layer.querySelector("[data-password-reset-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const message = form.querySelector(".account-message");
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const { error } = await supabaseClient.auth.updateUser({ password: String(new FormData(form).get("password") || "") });
      if (error) throw error;
      await supabaseClient.auth.signOut({ scope: "global" });
      resetProfile();
      message.textContent = "Password updated. Sign in with your new password.";
      message.dataset.kind = "";
      setTab("signin");
    } catch {
      message.textContent = "Could not update the password. The link may have expired; request another reset email.";
      message.dataset.kind = "error";
    } finally {
      submit.disabled = false;
    }
  });
  if (supabaseClient) {
    const callbackParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const returningFromAuthLink = callbackParams.has("code");
    const authNotice = callbackParams.get("message");
    const authError = callbackParams.get("error_description") || hashParams.get("error_description");
    supabaseClient.auth.onAuthStateChange((event, session) => {
      authUser = session?.user || null;
      updateTriggers();
      notifyAttendanceSession();
      if (event === "PASSWORD_RECOVERY") {
        layer.hidden = false;
        document.body.style.overflow = "hidden";
        layer.querySelector(".account-title").textContent = "Choose a new password.";
        layer.querySelector(".account-copy").textContent = "Use a new password for your Donut Studio account.";
        layer.querySelector(".account-preview-note").textContent = "Your reset link is verified. Set a new password to continue.";
        layer.querySelector(".account-tabs").hidden = true;
        panels.forEach((panel) => { panel.hidden = true; });
        layer.querySelector("#account-panel-reset").hidden = false;
        layer.querySelector("#account-password-new")?.focus();
      } else if (authUser && returningFromAuthLink) {
        open();
        showProfile();
      } else if (event === "SIGNED_IN" && !layer.hidden) {
        if (welcomeOpen) close();
        else showProfile();
      } else if (event === "USER_UPDATED" && !layer.hidden && authUser) {
        showProfile(true);
      } else if (event === "SIGNED_OUT") {
        resetProfile();
      } else if (event === "INITIAL_SESSION" && welcomePrompt && !authUser && !returningFromAuthLink && !authError && layer.hidden) {
        open("create", true);
      }
    });
    if (authNotice) {
      open();
      if (authUser) showProfile();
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
  updateTriggers();
})();
