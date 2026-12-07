(() => {
  const api = window.DonutAccount;
  const status = document.getElementById("account-settings-status");
  const guest = document.getElementById("account-settings-guest");
  const tabs = document.getElementById("account-settings-tabs");
  const profile = document.getElementById("account-settings-profile");
  const payments = document.getElementById("account-settings-payments");
  const forms = [...profile.querySelectorAll("[data-profile-field]")];
  const signOut = document.getElementById("profile-sign-out");
  const signOutMessage = document.getElementById("profile-sign-out-message");
  const updates = { name: api.updateName, username: api.updateUsername, email: api.updateEmail };
  const values = {};

  const destinations = {
    "": "Donut Studio",
    "convert/": "Donut Converts",
    "island/": "Donut Island",
    "boost/": "Donut Boosts",
    "ad-blocker/": "Donut AdBlocker",
    "attendance/": "Donut Attendance",
  };
  const from = new URLSearchParams(location.search).get("from");
  if (from) {
    const home = new URL("./", document.baseURI);
    try {
      const returnUrl = new URL(from, home);
      const route = returnUrl.pathname.slice(home.pathname.length);
      if (returnUrl.origin === home.origin && returnUrl.pathname.startsWith(home.pathname) && Object.hasOwn(destinations, route)) {
        returnUrl.search = "";
        if (!/^#[\w-]+$/.test(returnUrl.hash) || returnUrl.hash === "#account") returnUrl.hash = "";
        const back = document.getElementById("account-settings-back");
        back.href = returnUrl;
        back.lastElementChild.textContent = "Back to " + destinations[route];
      }
    } catch {
      // The link already points to the homepage if the source URL is invalid.
    }
  }
  for (const link of tabs.querySelectorAll("a")) {
    link.href = location.pathname + location.search + link.hash;
  }

  function renderSection() {
    const user = api.getUser();
    const section = location.hash === "#payments" ? "#payments" : "#profile";
    tabs.hidden = !user;
    profile.hidden = !user || section !== "#profile";
    payments.hidden = !user || section !== "#payments";
    for (const link of tabs.querySelectorAll("a")) {
      if (link.hash === section) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }

  function render() {
    const user = api.getUser();
    status.hidden = api.isReady();
    guest.hidden = !api.isReady() || Boolean(user);
    renderSection();
    for (const form of forms) {
      const field = form.dataset.profileField;
      const input = form.elements[field];
      const value = user?.[field] || "";
      if (!user || input.value === (values[field] ?? "") || document.activeElement !== input) input.value = value;
      values[field] = value;
      if (!user) form.querySelector(".account-message").textContent = "";
    }
  }

  async function submit(button, message, action) {
    button.disabled = true;
    message.textContent = "";
    try {
      const result = await action();
      message.textContent = result.message || "";
      message.dataset.kind = result.ok ? "" : "error";
    } catch {
      message.textContent = "Couldn’t connect. Try again.";
      message.dataset.kind = "error";
    } finally {
      button.disabled = false;
    }
  }

  for (const form of forms) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const field = form.dataset.profileField;
      submit(event.submitter || form.querySelector("button"), form.querySelector(".account-message"),
        () => updates[field](form.elements[field].value));
    });
  }
  signOut.addEventListener("click", () => submit(signOut, signOutMessage, api.signOut));
  window.addEventListener("donut-account-change", render);
  window.addEventListener("hashchange", renderSection);
  render();
})();
