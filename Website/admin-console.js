(() => {
  const byId = id => document.getElementById(id);
  const authArea = byId('admin-auth'), login = byId('admin-login'), mfa = byId('admin-mfa');
  const authStatus = byId('auth-status'), portal = byId('admin-portal'), view = byId('admin-view');
  const portalStatus = byId('admin-status'), dialog = byId('admin-action'), userEditDialog = byId('admin-user-edit');
  const number = new Intl.NumberFormat('en');
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const products = [
    ['convert', 'Donut Converts', 'webp', ['windows', 'macos', 'android']],
    ['island', 'Donut Island', 'webp', ['windows', 'macos']],
    ['boost', 'Donut Boosts', 'png', ['windows', 'macos', 'browser-extension']],
    ['ad-blocker', 'Donut AdBlocker', 'webp', ['windows', 'macos', 'browser-extension']],
    ['attendance', 'Donut Attendance', 'png', ['web', 'mobile-web']]
  ];
  const icons = { 'ad-blocker': 'blocker' };
  const productTitle = Object.fromEntries(products.map(([id, title]) => [id, title]));
  const platformName = { windows: 'Windows', macos: 'macOS', android: 'Android', 'browser-extension': 'Browser extension', web: 'Web (Desktop)', 'mobile-web': 'Mobile Web / PWA' };
  const config = window.DONUT_SUPABASE_CONFIG;
  let client, factorId, signedIn = false, mfaRequired = false, requestId = 0, reportDays = 30, userOffset = 0, userSearch = '', selectedAction;
  const usersPageSize = 40;
  const idleLimit = 15 * 60 * 1000;
  let lastActivity = 0, lockTimer, sessionDeadline = 0;

  function node(tag, value, className) {
    const item = document.createElement(tag);
    if (value !== undefined) item.textContent = value;
    if (className) item.className = className;
    return item;
  }
  function dateText(value) {
    const parsed = value && new Date(value);
    return parsed && Number.isFinite(parsed.getTime()) ? date.format(parsed) : '—';
  }
  function display(value) {
    return value === null || value === undefined ? '—' : number.format(value);
  }
  function button(label, className, handler) {
    const item = node('button', label, className);
    item.type = 'button';
    item.addEventListener('click', handler);
    return item;
  }
  function section(heading, note) {
    const panel = node('section', undefined, 'panel platforms');
    const panelHeader = node('div', undefined, 'panel-heading');
    panelHeader.append(node('h2', heading), node('p', note, 'muted'));
    panel.append(panelHeader);
    return panel;
  }
  function heading(title, subtitle) {
    const header = node('div', undefined, 'product-heading');
    const identity = node('div', undefined, 'product-id');
    const labels = node('div');
    labels.append(node('h1', title), node('p', subtitle, 'muted'));
    identity.append(labels);
    header.append(identity);
    return header;
  }
  function metric(title, value, note) {
    const box = node('div', undefined, 'metric');
    box.append(node('span', title), node('strong', value), node('small', note));
    return box;
  }
  function makeTable(columns, rows) {
    const container = node('div', undefined, 'table-scroll');
    container.tabIndex = 0;
    const table = node('table'), head = node('thead'), top = node('tr'), body = node('tbody');
    for (const column of columns) {
      const cell = node('th', column);
      cell.scope = 'col';
      top.append(cell);
    }
    head.append(top);
    for (const fields of rows) {
      const row = node('tr');
      fields.forEach((field, index) => {
        const cell = node(index === 0 ? 'th' : 'td');
        if (index === 0) cell.scope = 'row';
        cell.dataset.label = columns[index] || '';
        if (field instanceof Node) cell.append(field);
        else cell.textContent = field;
        row.append(cell);
      });
      body.append(row);
    }
    table.append(head, body);
    container.append(table);
    return container;
  }
  async function rpc(name, args) {
    const { data, error } = await client.rpc(name, args);
    if (error) throw error;
    return data;
  }
  function activityChart(data, product) {
    const panel = section('Activity', 'Daily active devices and synced Attendance users over the selected period.');
    if (!data.length) {
      panel.append(node('p', 'No activity has been reported for this period.', 'payment-empty'));
      return panel;
    }
    const groups = (product ? product[3] : ['windows', 'macos', 'other']).map(key => ({
      name: platformName[key] || 'Other platforms',
      rows: data.filter(row => key === 'other' ? !['windows', 'macos'].includes(row.platform) : row.platform === key)
    })).filter(group => group.rows.length);
    const size = data[0]?.trend?.length || 0;
    if (!groups.length || !size) {
      panel.append(node('p', 'No activity trend has been recorded for this period yet.', 'payment-empty'));
      return panel;
    }
    const values = groups.map(group => Array.from({ length: size }, (_, i) =>
      group.rows.reduce((sum, row) => sum + Number(row.trend[i] || 0), 0)));
    const ceiling = Math.max(4, Math.ceil(Math.max(...values.flat()) / 4) * 4);
    const chart = node('div', undefined, 'chart chart-data');
    const scale = node('div', undefined, 'chart-scale');
    const columns = node('div', undefined, 'chart-column-wrap');
    const legend = node('ul', undefined, 'chart-legend');
    const summary = [];
    for (let tick = 4; tick >= 0; tick--) scale.append(node('span', number.format(ceiling * tick / 4)));
    for (let i = 0; i < size; i++) {
      const column = node('div'), bars = node('div', undefined, 'bars');
      const label = new Date();
      label.setUTCDate(label.getUTCDate() - (reportDays - Math.ceil((i + 1) * reportDays / size)));
      const displayDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(label);
      const parts = [];
      groups.forEach((group, index) => {
        const amount = values[index][i];
        const bar = node('span', undefined, 'bar color-' + index);
        bar.title = group.name + ': ' + display(amount);
        bar.style.height = (amount / ceiling * 100) + '%';
        parts.push(bar.title);
        bars.append(bar);
      });
      summary.push(displayDate + ': ' + parts.join(', '));
      column.append(bars, node('span', displayDate, 'chart-label'));
      columns.append(column);
    }
    groups.forEach((group, index) => {
      const item = node('li');
      item.append(node('span', undefined, 'legend-dot color-' + index), node('span', group.name));
      legend.append(item);
    });
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', summary.join('. '));
    chart.append(scale, columns);
    panel.append(chart, legend);
    return panel;
  }

  function resetScreen(message) {
    requestId++;
    signedIn = false;
    clearTimeout(lockTimer);
    lockTimer = undefined;
    lastActivity = sessionDeadline = 0;
    factorId = undefined;
    selectedAction = null;
    login.reset();
    if (login.elements.password) login.elements.password.type = 'password';
    if (passwordToggle) {
      passwordToggle.setAttribute('aria-pressed', 'false');
      passwordToggle.setAttribute('aria-label', 'Show password');
      passwordToggle.innerHTML = eyeIcon(false);
    }
    mfa.reset();
    byId('mfa-secret').textContent = '';
    if (dialog.open) dialog.close();
    if (userEditDialog?.open) userEditDialog.close();
    view.replaceChildren();
    closeAiPanel(false);
    if (aiRoot) aiRoot.hidden = true;
    aiHistoryLoaded = false;
    portal.hidden = true;
    authArea.hidden = false;
    mfa.hidden = true;
    login.hidden = false;
    byId('auth-title').textContent = 'Admin sign-in';
    authStatus.textContent = message;
  }
  async function signOut(message = '') {
    resetScreen(message);
    await client.auth.signOut({ scope: 'local' });
  }
  function keepSessionVisible(touch = false) {
    if (!signedIn) return;
    const now = Date.now();
    if (now >= Math.min(lastActivity + idleLimit, sessionDeadline)) {
      void signOut(mfaRequired ? 'Your admin session locked. Sign in again with MFA.' : 'Your admin session locked. Sign in again.');
      return;
    }
    if (touch) lastActivity = now;
    clearTimeout(lockTimer);
    lockTimer = setTimeout(keepSessionVisible, Math.min(lastActivity + idleLimit, sessionDeadline) - now);
  }
  window.addEventListener('pointerdown', () => keepSessionVisible(true), { passive: true });
  window.addEventListener('keydown', () => keepSessionVisible(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) keepSessionVisible(); });
  window.addEventListener('pageshow', () => keepSessionVisible());
  const mfaToggles = [...document.querySelectorAll('[data-mfa-toggle]')];
  function updateMfaButton() {
    mfaToggles.forEach(btn => {
      const compact = btn.classList.contains('mobile-pill-btn');
      btn.textContent = compact
        ? (mfaRequired ? 'MFA: On' : 'MFA: Off')
        : (mfaRequired ? 'MFA: On (Turn off)' : 'MFA: Off (Turn on)');
    });
  }
  async function enterPortal(expiresAt, mfaRequiredState) {
    if (await rpc('donut_admin_claim') !== true || await rpc('donut_admin_allowed') !== true) {
      await signOut('Admin access is unavailable for this account.');
      return;
    }
    signedIn = true;
    mfaRequired = Boolean(mfaRequiredState);
    updateMfaButton();
    lastActivity = Date.now();
    const tokenDeadline = Number(expiresAt) * 1000;
    sessionDeadline = Math.min(lastActivity + 30 * 60 * 1000, tokenDeadline || Infinity);
    byId('mfa-secret').textContent = '';
    authArea.hidden = true;
    portal.hidden = false;
    if (aiRoot) {
      aiRoot.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => aiRoot.classList.remove('donut-ai-instant')));
      void loadAdminAiHistory({ silent: true });
    }
    keepSessionVisible();
    renderRoute();
  }
  async function prepareMfa({ forceMfa = false } = {}) {
    if (await rpc('donut_admin_eligible') !== true) {
      await signOut('This account has no admin access. Use the approved and confirmed Donut Studio account.');
      return;
    }
    const required = forceMfa ? true : await rpc('donut_admin_mfa_required');
    if (required !== true) {
      const { data: sessionData } = await client.auth.getSession();
      await enterPortal(sessionData?.session?.expires_at, false);
      return;
    }
    const result = await client.auth.mfa.listFactors();
    if (result.error) throw result.error;
    const factor = result.data.totp.find(item => item.status === 'verified');
    const secret = byId('mfa-secret');
    secret.hidden = true;
    if (factor) {
      factorId = factor.id;
      byId('mfa-instructions').textContent = 'Enter the current six-digit code from your authenticator.';
    } else {
      const pending = result.data.all.find(item => item.factor_type === 'totp' && item.status === 'unverified' && item.friendly_name === 'Donut Studio Admin');
      if (pending) {
        const removal = await client.auth.mfa.unenroll({ factorId: pending.id });
        if (removal.error) throw removal.error;
      }
      const enrollment = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Donut Studio Admin' });
      if (enrollment.error) throw enrollment.error;
      factorId = enrollment.data.id;
      byId('mfa-instructions').textContent = 'Add this setup key to your authenticator as a time-based account, then enter its six-digit code.';
      secret.textContent = enrollment.data.totp.secret;
      secret.hidden = false;
    }
    authStatus.textContent = '';
    byId('auth-title').textContent = 'Verify admin sign-in';
    portal.hidden = true;
    authArea.hidden = false;
    login.hidden = true;
    mfa.hidden = false;
    mfa.elements.code.focus();
  }

  const passwordToggle = byId('admin-password-toggle');
  function eyeIcon(visible) {
    return visible
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-6.94M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-3.17 4.49"/><path d="M1 1l22 22"/><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  }
  function wirePasswordToggle(input, toggle) {
    if (!input || !toggle) return;
    toggle.innerHTML = eyeIcon(false);
    toggle.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(show));
      toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      toggle.innerHTML = eyeIcon(show);
    });
  }
  wirePasswordToggle(login.elements.password, passwordToggle);
  const editPasswordInput = byId('user-edit-password');
  const editPasswordToggle = byId('user-edit-password-toggle');
  wirePasswordToggle(editPasswordInput, editPasswordToggle);
  function setPasswordVisibility(input, toggle, visible) {
    if (!input || !toggle) return;
    input.type = visible ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(visible));
    toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
    toggle.innerHTML = eyeIcon(visible);
  }

  login.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = login.querySelector('button[type=submit]');
    submit.disabled = true;
    authStatus.textContent = 'Checking access…';
    try {
      const email = login.elements.email.value.trim();
      const password = login.elements.password.value;
      login.elements.password.value = '';
      const result = await client.auth.signInWithPassword({ email, password });
      if (result.error) {
        authStatus.textContent = 'Sign-in failed. Check your credentials and confirm your email.';
        return;
      }
      await prepareMfa();
    } catch {
      await signOut('Could not start admin sign-in. Try again.');
    } finally { submit.disabled = false; }
  });
  mfa.addEventListener('submit', async event => {
    event.preventDefault();
    if (!factorId) return;
    const submit = mfa.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      const result = await client.auth.mfa.challengeAndVerify({ factorId, code: mfa.elements.code.value });
      mfa.elements.code.value = '';
      if (result.error) {
        authStatus.textContent = 'The authenticator code could not be verified. Try a fresh code.';
        return;
      }
      await enterPortal(result.data?.expires_at, true);
    } catch {
      await signOut('Admin access could not be confirmed.');
    } finally { submit.disabled = false; }
  });
  mfaToggles.forEach(btn => btn.addEventListener('click', async () => {
    if (!signedIn || btn.disabled) return;
    mfaToggles.forEach(b => { b.disabled = true; });
    try {
      const next = !mfaRequired;
      await rpc('donut_admin_set_mfa_required', { p_required: next });
      mfaRequired = next;
      updateMfaButton();
      if (next) {
        signedIn = false;
        await prepareMfa({ forceMfa: true });
      } else {
        portalStatus.textContent = 'Admin MFA turned off. You can turn it back on anytime here.';
      }
    } catch {
      portalStatus.textContent = 'Could not update MFA setting right now.';
    } finally {
      mfaToggles.forEach(b => { b.disabled = false; });
    }
  }));
  byId('cancel-admin-login').addEventListener('click', () => signOut());
  document.querySelectorAll('[data-signout]').forEach(item => item.addEventListener('click', () => signOut()));

  function go(route) {
    if (location.hash.slice(1) === route) renderRoute();
    else location.hash = route;
  }
  function navigation(route) {
    const link = (key, name, image) => {
      const item = button(name, image ? 'product-tab' : 'workspace-link', () => go(key));
      if (image) {
        const icon = node('img');
        icon.src = image;
        icon.alt = '';
        item.prepend(icon);
      }
      if (key === route) {
        item.setAttribute('aria-current', 'page');
        if (image) item.setAttribute('aria-selected', 'true');
      }
      return item;
    };
    byId('admin-pages').replaceChildren(...[['home', 'Home'], ['users', 'Users'], ['audit', 'Audit log']].map(([key, title]) => link(key, title)));
    byId('admin-products').replaceChildren(...products.map(([id, title, ext]) => link(id, title, 'admin-' + (icons[id] || id) + '.' + ext)));
  }

  function userIdentityNode(user) {
    const box = node('div', undefined, 'user-ident');
    box.append(node('strong', user.name || user.email || '—'));
    if (user.email) box.append(node('span', user.email));
    return box;
  }

  function isActiveUsage(entry) {
    return Number(entry.active_sessions || 0) > 0 || entry.tracking_mode === 'synced_backfill';
  }

  function formatUsageSummary(entry) {
    if (entry.tracking_mode === 'synced_backfill' && Number(entry.active_sessions || 0) === 0) {
      return 'Synced account';
    }
    const active = Number(entry.active_sessions || 0);
    const downloads = Number(entry.download_clicks || 0);
    const parts = [];
    if (active > 0) parts.push('Active · ' + number.format(active) + (active === 1 ? ' session' : ' sessions'));
    if (downloads > 0) parts.push('Downloaded ' + number.format(downloads) + '×');
    return parts.join(' + ') || 'Active';
  }

  function formatUserApps(apps) {
    if (!Array.isArray(apps) || !apps.length) return '—';
    const byProduct = new Map();
    for (const item of apps) {
      if (!byProduct.has(item.product)) byProduct.set(item.product, []);
      byProduct.get(item.product).push(item);
    }
    const list = node('div', undefined, 'app-badge-list');
    for (const [prod, items] of byProduct.entries()) {
      const hasActive = items.some(i => Number(i.active_sessions || 0) > 0);
      const hasDl = items.some(i => Number(i.download_clicks || 0) > 0);
      const platforms = items.map(i => (Number(i.active_sessions || 0) === 0 && Number(i.download_clicks || 0) === 0)
        ? 'Synced'
        : (platformName[i.platform] || i.platform)).join(', ');
      const suffix = hasActive || !hasDl ? '' : ' · DL';
      const label = (productTitle[prod] || prod) + ' (' + platforms + suffix + ')';
      list.append(node('span', label, (hasActive || !hasDl) ? 'app-badge is-active' : 'app-badge'));
    }
    return list;
  }

  function renderActivity(route, rows, productUsers, liveFeed) {
    const product = products.find(item => item[0] === route);
    const data = product ? rows.filter(row => row.product === route) : rows;
    const scopedUsers = Array.isArray(productUsers)
      ? (product ? productUsers.filter(item => item.product === route) : productUsers)
      : [];
    const scopedFeed = Array.isArray(liveFeed)
      ? (product ? liveFeed.filter(item => item.product === route) : liveFeed)
      : [];
    const header = heading(product?.[1] || 'Home', product ? 'Signed-in users, active devices, and downloads by platform' : 'Signed-in users, active devices, and downloads across Donut Studio');
    const dateRange = node('label', undefined, 'filter'), period = node('select');
    period.setAttribute('aria-label', 'Reporting period');
    [7, 30, 90].forEach(days => {
      const option = node('option', 'Last ' + days + ' days');
      option.value = days;
      option.selected = reportDays === days;
      period.append(option);
    });
    period.addEventListener('change', () => { reportDays = Number(period.value); renderRoute(); });
    dateRange.append(period);
    header.append(dateRange);
    const total = (list, key) => list.length ? list.reduce((sum, row) => sum + Number(row[key] || 0), 0) : null;
    const uniqueUsers = list => new Set(list.map(item => item.user_id)).size;
    const activeUserCount = uniqueUsers(scopedUsers.filter(isActiveUsage));
    const downloadUserCount = uniqueUsers(scopedUsers.filter(item => Number(item.download_clicks || 0) > 0));
    const attendanceUserCount = uniqueUsers(
      (Array.isArray(productUsers) ? productUsers : []).filter(item => item.product === 'attendance' && isActiveUsage(item))
    );
    const metrics = node('div', undefined, 'metrics');
    metrics.append(
      metric('Signed-in active users', number.format(activeUserCount), product ? 'Accounts using ' + product[1] : 'Accounts using Donut apps'),
      metric('Active devices', display(total(data, 'installs')), 'Measured devices & Attendance web check-ins'),
      metric('Download clicks', display(total(data, 'downloads')), 'Website download links'),
      product
        ? metric('Signed-in downloads', number.format(downloadUserCount), 'Accounts who downloaded ' + product[1])
        : metric('Donut Attendance users', number.format(attendanceUserCount), 'Accounts syncing web or mobile attendance')
    );
    const breakdown = section(product ? 'Platform breakdown' : 'Product breakdown', 'Active users count signed-in Donut accounts; dashes indicate no device telemetry.');
    const entries = product
      ? product[3].map(platform => [platformName[platform] || platform, data.filter(row => row.platform === platform), scopedUsers.filter(u => u.platform === platform)])
      : products.map(item => [
          button(item[1], 'quiet', () => go(item[0])),
          rows.filter(row => row.product === item[0]),
          scopedUsers.filter(u => u.product === item[0])
        ]);
    breakdown.append(makeTable(
      [product ? 'Platform' : 'Product', 'Active users', 'Signed-in downloads', 'Active devices', 'Download clicks'],
      entries.map(([label, list, uList]) => [
        label,
        number.format(uniqueUsers(uList.filter(isActiveUsage))),
        number.format(uniqueUsers(uList.filter(u => Number(u.download_clicks || 0) > 0))),
        display(total(list, 'installs')),
        display(total(list, 'downloads'))
      ])
    ));
    const coverage = section(
      'Tracking accuracy',
      product
        ? (product[0] === 'attendance'
          ? 'Every signed-in Donut Attendance user on desktop or mobile web is recorded.'
          : 'Desktop/extension device check-ins require user opt-in; signed-in web downloads are linked to accounts.')
        : 'Attendance tracks every signed-in user automatically; desktop apps log opt-in devices and signed-in downloads.'
    );
    coverage.append(node('p', 'All Donut Studio products remain 100% free.', 'payment-empty'));
    const overview = node('div', undefined, 'overview-grid');
    overview.append(activityChart(data, product), coverage);

    const usersPanel = section(
      product ? ('Users using ' + product[1]) : 'Users using each app',
      product
        ? ('Signed-in Donut Studio accounts active on or downloading ' + product[1] + ' in the last ' + reportDays + ' days.')
        : ('Exact signed-in accounts per app in the last ' + reportDays + ' days.')
    );
    usersPanel.classList.add('app-users-panel');
    if (!scopedUsers.length) {
      usersPanel.append(node('p', 'No signed-in user activity recorded for this period yet.', 'payment-empty'));
    } else {
      const userCols = product
        ? ['User', 'Platform', 'Usage', 'Last active']
        : ['User', 'App', 'Platform', 'Usage', 'Last active'];
      const userRows = scopedUsers.map(entry => {
        const isActive = isActiveUsage(entry);
        const lastAt = isActive
          ? entry.last_seen_at
          : (entry.last_download_at || entry.last_seen_at);
        const platLabel = entry.tracking_mode === 'synced_backfill'
          ? 'Web / Mobile (Synced)'
          : (platformName[entry.platform] || entry.platform);
        const usageText = formatUsageSummary(entry);
        const usageNode = node('span', usageText, isActive ? 'app-badge is-active' : 'app-badge');
        return product
          ? [userIdentityNode(entry), platLabel, usageNode, dateText(lastAt)]
          : [userIdentityNode(entry), button(productTitle[entry.product] || entry.product, 'quiet', () => go(entry.product)), platLabel, usageNode, dateText(lastAt)];
      });
      usersPanel.append(makeTable(userCols, userRows));
    }

    const livePanel = section(
      product ? (product[1] + ' live feed') : 'Live feed',
      'Real-time Attendance users, signed-in downloads, website downloads, and device check-ins (refreshes every 5s).'
    );
    livePanel.classList.add('app-users-panel');
    if (!scopedFeed.length) {
      livePanel.append(node('p', 'Waiting for app activity or download events…', 'payment-empty'));
    } else {
      const feedCols = product
        ? ['Time', 'User / Source', 'Platform', 'Event']
        : ['Time', 'User / Source', 'App', 'Platform', 'Event'];
      const feedRows = scopedFeed.map(ev => {
        const actor = ev.email
          ? userIdentityNode(ev)
          : node('span', ev.kind === 'download_click' ? 'Website visitor (anonymous)' : 'Anonymous device', 'muted');
        const eventText = ev.source === 'account'
          ? (ev.kind === 'download_click' ? 'Signed-in download' : 'Active user')
          : (ev.kind === 'download_click' ? 'Download click' : 'Device check-in');
        const badge = node('span', eventText + (ev.version ? ' · v' + ev.version : ''), ev.kind === 'active' ? 'app-badge is-active' : 'app-badge');
        return product
          ? [dateText(ev.happened_at), actor, platformName[ev.platform] || ev.platform, badge]
          : [dateText(ev.happened_at), actor, button(productTitle[ev.product] || ev.product, 'quiet', () => go(ev.product)), platformName[ev.platform] || ev.platform, badge];
      });
      livePanel.append(makeTable(feedCols, feedRows));
    }

    view.replaceChildren(header, metrics, overview, breakdown, usersPanel, livePanel);
  }

  function renderUsers(data) {
    const header = heading('Users', 'Donut Studio accounts');
    const panel = section('User directory', number.format(data.total) + ' matching accounts');
    panel.classList.add('user-directory');
    const filters = node('form', undefined, 'admin-filters');
    const input = node('input');
    input.type = 'search';
    input.placeholder = 'Search name or email';
    input.setAttribute('aria-label', 'Search name or email');
    input.value = userSearch;
    const search = node('button', 'Search', 'user-edit');
    search.type = 'submit';
    filters.append(input, search);
    filters.addEventListener('submit', event => {
      event.preventDefault();
      userSearch = input.value.trim();
      userOffset = 0;
      renderRoute();
    });
    const rows = data.users.map(user => {
      const actions = node('div', undefined, 'admin-row-actions');
      if (user.protected) actions.textContent = 'Protected admin';
      else actions.append(button('Edit', 'user-edit', () => openUserEdit(user)));
      return [user.name || '—', user.email, user.verified_at ? 'Verified' : 'Pending verification', formatUserApps(user.apps), dateText(user.joined), dateText(user.last_sign_in), actions];
    });
    const pagination = node('div', undefined, 'admin-page-controls');
    const previous = button('Previous', 'user-edit', () => { userOffset -= usersPageSize; renderRoute(); });
    const next = button('Next', 'user-edit', () => { userOffset += usersPageSize; renderRoute(); });
    previous.disabled = userOffset === 0;
    next.disabled = userOffset + usersPageSize >= data.total;
    pagination.append(previous, next);
    panel.append(filters, makeTable(['User', 'Email', 'Status', 'Apps', 'Joined', 'Last sign-in', 'Actions'], rows), pagination);
    view.replaceChildren(header, panel);
  }

  let editedUser = null;
  function generateStrongPassword() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';
    const bytes = new Uint8Array(14);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
  }
  function openUserEdit(user) {
    if (!userEditDialog) return;
    editedUser = user;
    byId('user-edit-title').textContent = user.name ? ('Edit ' + user.name) : 'Edit account';
    byId('user-edit-subtitle').textContent = user.email + ' · ' + (user.verified_at ? 'Verified' : 'Pending verification');
    if (editPasswordInput) editPasswordInput.value = '';
    setPasswordVisibility(editPasswordInput, editPasswordToggle, false);
    const pwStatus = byId('user-edit-password-status');
    if (pwStatus) { pwStatus.textContent = ''; pwStatus.classList.remove('is-error'); }
    const copyBtn = byId('user-edit-copy');
    if (copyBtn) copyBtn.hidden = true;
    const verifyBtn = byId('user-edit-verify');
    if (verifyBtn) verifyBtn.hidden = Boolean(user.verified_at);
    userEditDialog.showModal();
    byId('user-edit-close')?.focus();
  }
  byId('user-edit-close')?.addEventListener('click', () => userEditDialog?.close());
  editPasswordInput?.addEventListener('input', () => {
    const copyBtn = byId('user-edit-copy');
    if (copyBtn) copyBtn.hidden = !editPasswordInput.value;
  });
  byId('user-edit-generate')?.addEventListener('click', () => {
    if (!editPasswordInput) return;
    editPasswordInput.value = generateStrongPassword();
    setPasswordVisibility(editPasswordInput, editPasswordToggle, true);
    const copyBtn = byId('user-edit-copy');
    if (copyBtn) copyBtn.hidden = false;
    const pwStatus = byId('user-edit-password-status');
    if (pwStatus) { pwStatus.textContent = ''; pwStatus.classList.remove('is-error'); }
  });
  byId('user-edit-copy')?.addEventListener('click', async () => {
    if (!editPasswordInput?.value) return;
    try {
      await navigator.clipboard.writeText(editPasswordInput.value);
      const pwStatus = byId('user-edit-password-status');
      if (pwStatus) { pwStatus.textContent = 'Password copied to clipboard.'; pwStatus.classList.remove('is-error'); }
    } catch {}
  });
  byId('user-edit-save-password')?.addEventListener('click', async () => {
    if (!editedUser || !editPasswordInput) return;
    const pwStatus = byId('user-edit-password-status');
    const saveBtn = byId('user-edit-save-password');
    const pw = editPasswordInput.value;
    if (pw.length < 8 || pw.length > 128) {
      if (pwStatus) { pwStatus.textContent = 'Enter a password of at least 8 characters.'; pwStatus.classList.add('is-error'); }
      editPasswordInput.focus();
      return;
    }
    saveBtn.disabled = true;
    if (pwStatus) { pwStatus.textContent = 'Updating password…'; pwStatus.classList.remove('is-error'); }
    try {
      const result = await invokeAdmin({
        action: 'set_password',
        userId: editedUser.id,
        email: editedUser.email,
        password: pw,
      });
      if (pwStatus) pwStatus.textContent = result.message || 'Password updated.';
      portalStatus.textContent = result.message || 'Password updated.';
    } catch (error) {
      if (pwStatus) { pwStatus.textContent = error.message; pwStatus.classList.add('is-error'); }
    } finally {
      saveBtn.disabled = false;
    }
  });
  byId('user-edit-verify')?.addEventListener('click', () => {
    if (!editedUser) return;
    const u = editedUser;
    userEditDialog?.close();
    openAction(u, 'resend_verification');
  });
  byId('user-edit-reset')?.addEventListener('click', () => {
    if (!editedUser) return;
    const u = editedUser;
    userEditDialog?.close();
    openAction(u, 'reset_password');
  });
  byId('user-edit-remove')?.addEventListener('click', () => {
    if (!editedUser) return;
    const u = editedUser;
    userEditDialog?.close();
    openAction(u, 'remove_account');
  });

  function openAction(user, action) {
    selectedAction = { action, userId: user.id, email: user.email };
    const removing = action === 'remove_account';
    byId('action-title').textContent = removing ? 'Remove account' :
      action === 'reset_password' ? 'Send password reset' : 'Send verification email';
    byId('action-message').textContent = removing
      ? 'Permanently remove ' + user.email + ' and its synced attendance data?'
      : 'Send an account email to ' + user.email + '?';
    byId('action-confirmation').hidden = !removing;
    byId('action-confirm-email').value = '';
    const send = byId('action-send');
    send.textContent = removing ? 'Remove account' : 'Send email';
    send.classList.toggle('user-remove', removing);
    send.disabled = removing;
    byId('action-status').textContent = '';
    dialog.showModal();
    byId('action-cancel').focus();
  }
  async function invokeAdmin(body) {
    const result = await client.functions.invoke('donut-admin', { body });
    if (!result.error) return result.data;
    const context = result.error.context;
    if (context instanceof Response && context.status === 401) {
      await signOut(mfaRequired ? 'Your admin session ended. Sign in again with MFA.' : 'Your admin session ended. Sign in again.');
      throw new Error('Your admin session ended.');
    }
    const payload = context instanceof Response ? await context.json().catch(() => null) : null;
    throw new Error(payload?.error || 'The request could not be completed.');
  }
  byId('action-cancel').addEventListener('click', () => dialog.close());
  function removalConfirmed() {
    return byId('action-confirm-email').value.trim().toLowerCase() === selectedAction?.email.toLowerCase();
  }
  byId('action-confirm-email').addEventListener('input', () => {
    if (selectedAction?.action === 'remove_account') byId('action-send').disabled = !removalConfirmed();
  });
  dialog.addEventListener('cancel', event => {
    if (byId('action-cancel').disabled) event.preventDefault();
  });
  byId('action-send').addEventListener('click', async () => {
    if (!selectedAction) return;
    const send = byId('action-send'), cancel = byId('action-cancel');
    const removing = selectedAction.action === 'remove_account';
    const confirmation = byId('action-confirm-email');
    if (removing && !removalConfirmed()) return;
    send.disabled = cancel.disabled = true;
    confirmation.disabled = true;
    try {
      let message;
      if (removing) {
        await rpc('donut_admin_remove_account', { p_target: selectedAction.userId, p_confirm_email: confirmation.value });
        userOffset = 0;
        await renderRoute();
        message = 'Account removed.';
      } else {
        message = (await invokeAdmin(selectedAction)).message;
      }
      dialog.close();
      portalStatus.textContent = message;
      selectedAction = null;
    } catch (error) {
      byId('action-status').textContent = error.message;
    } finally { send.disabled = cancel.disabled = confirmation.disabled = false; }
  });

  const aiRoot = byId('donut-ai-root');
  const allowedAttachmentTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']);
  let aiOpen = false, aiConfigured = null, aiHistory = [], aiHistoryLoaded = false, aiBusy = false, aiGeneration = 0, selectedFile = null;

  function svgEl(tag, attrs, children = []) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    for (const child of children) el.appendChild(child);
    return el;
  }
  const sparkleIcon = () => svgEl('svg', { viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': 'true' }, [
    svgEl('path', { d: 'M12 2.5 14.35 8.65 20.5 11l-6.15 2.35L12 19.5l-2.35-6.15L3.5 11l6.15-2.35L12 2.5Zm6.75 12.75.95 2.45 2.45.95-2.45.95-.95 2.45-.95-2.45-2.45-.95 2.45-.95.95-2.45Z' }),
  ]);
  const refreshIcon = () => svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
    svgEl('path', { d: 'M3 12a9 9 0 0 1 15.36-6.36L21 8' }),
    svgEl('path', { d: 'M21 3v5h-5' }),
    svgEl('path', { d: 'M21 12a9 9 0 0 1-15.36 6.36L3 16' }),
    svgEl('path', { d: 'M3 21v-5h5' }),
  ]);
  const closeIcon = () => svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'aria-hidden': 'true' }, [
    svgEl('path', { d: 'M6 6l12 12M18 6 6 18' }),
  ]);
  const sendIcon = () => svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
    svgEl('path', { d: 'M12 19V5' }),
    svgEl('path', { d: 'm6 11 6-6 6 6' }),
  ]);
  const attachmentIcon = () => svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
    svgEl('path', { d: 'M21 11.5 12.5 20a5 5 0 0 1-7.1-7.1l9.2-9.2a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-2.8-2.8l8.1-8.1' }),
  ]);

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = typeof reader.result === 'string' ? reader.result : '';
        const comma = raw.indexOf(',');
        if (comma < 0) reject(new Error('Could not read file.'));
        else resolve(raw.slice(comma + 1));
      };
      reader.onerror = () => reject(new Error('Could not read file.'));
      reader.readAsDataURL(file);
    });
  }

  function renderTextBlock(container, text) {
    const blocks = String(text || '').split('\n');
    let currentList = null;
    for (const line of blocks) {
      const trimmed = line.trim();
      if (!trimmed) {
        currentList = null;
        continue;
      }
      if (trimmed.startsWith('- ')) {
        if (!currentList) {
          currentList = document.createElement('ul');
          container.appendChild(currentList);
        }
        const li = document.createElement('li');
        li.textContent = trimmed.slice(2);
        currentList.appendChild(li);
      } else {
        currentList = null;
        const p = document.createElement('p');
        p.textContent = trimmed;
        container.appendChild(p);
      }
    }
  }

  const aiLauncher = button('', 'donut-ai-launcher', () => setAiOpen(true));
  aiLauncher.id = 'donut-ai-launcher';
  aiLauncher.setAttribute('aria-haspopup', 'dialog');
  aiLauncher.setAttribute('aria-controls', 'donut-ai-panel');
  const aiOrb = node('span', undefined, 'donut-ai-orb');
  aiOrb.append(sparkleIcon());
  const aiLauncherText = node('span', undefined, 'donut-ai-launcher-text');
  const aiLauncherTitle = node('span', 'Donut AI', 'donut-ai-launcher-title');
  const aiLauncherSub = node('span', undefined, 'donut-ai-launcher-sub');
  const aiSyncDot = node('span', undefined, 'donut-ai-sync-dot');
  const aiSyncLabel = node('span', 'Live');
  aiLauncherSub.append(aiSyncDot, aiSyncLabel);
  aiLauncherText.append(aiLauncherTitle, aiLauncherSub);
  const aiCountBadge = node('span', '0', 'donut-ai-count');
  aiCountBadge.hidden = true;
  aiLauncher.append(aiOrb, aiLauncherText, aiCountBadge);

  const aiPanel = node('div', undefined, 'donut-ai-panel');
  aiPanel.id = 'donut-ai-panel';
  aiPanel.setAttribute('role', 'dialog');
  aiPanel.setAttribute('aria-label', 'Donut AI chat');

  const aiHead = node('div', undefined, 'donut-ai-head');
  const aiHeadBrand = node('div', undefined, 'donut-ai-head-brand');
  const aiHeadOrb = node('span', undefined, 'donut-ai-orb');
  aiHeadOrb.append(sparkleIcon());
  const aiHeadMeta = node('div', undefined, 'donut-ai-head-meta');
  const aiHeadTitle = node('h2', undefined, 'donut-ai-head-title');
  const aiPageBadge = node('span', 'Admin', 'donut-ai-page-badge');
  aiHeadTitle.append(node('span', 'Donut AI'), aiPageBadge);
  const aiHeadStatus = node('p', undefined, 'donut-ai-head-status');
  const aiHeadStatusText = node('span', 'Gemini · Synced');
  aiHeadStatus.append(node('span', undefined, 'donut-ai-sync-dot'), aiHeadStatusText);
  aiHeadMeta.append(aiHeadTitle, aiHeadStatus);
  aiHeadBrand.append(aiHeadOrb, aiHeadMeta);

  const aiHeadActions = node('div', undefined, 'donut-ai-head-actions');
  const aiClearBtn = button('', 'donut-ai-icon-btn', async () => {
    if (aiBusy) return;
    aiGeneration++;
    selectedFile = null;
    aiFileInput.value = '';
    aiChip.hidden = true;
    aiHistory = [];
    renderAiMessages();
    try { await rpc('donut_admin_clear_chat'); } catch {}
  });
  aiClearBtn.setAttribute('aria-label', 'Start new conversation');
  aiClearBtn.title = 'New conversation';
  aiClearBtn.append(refreshIcon());

  const aiCloseBtn = button('', 'donut-ai-icon-btn donut-ai-close', () => closeAiPanel());
  aiCloseBtn.setAttribute('aria-label', 'Close Donut AI');
  aiCloseBtn.title = 'Close';
  aiCloseBtn.append(closeIcon());
  aiHeadActions.append(aiClearBtn, aiCloseBtn);
  aiHead.append(aiHeadBrand, aiHeadActions);

  const aiMsgList = node('div', undefined, 'donut-ai-messages');
  aiMsgList.setAttribute('aria-live', 'polite');

  const aiChipsRow = node('div', undefined, 'donut-ai-chips');
  for (const [label, question] of [
    ['Newest member', 'Who is the newest member?'],
    ['Count accounts', 'How many registered users are there?'],
    ['Product activity', 'Show all product activity for the last 30 days'],
    ['Audit log', 'Summarize the recent audit log'],
  ]) {
    const chipBtn = button(label, 'donut-ai-chip', () => {
      aiInput.value = question;
      updateAiComposerState();
      aiForm.requestSubmit();
    });
    aiChipsRow.append(chipBtn);
  }

  const aiForm = node('form', undefined, 'donut-ai-composer');
  const aiChip = node('div', undefined, 'donut-ai-attachment-chip');
  aiChip.hidden = true;
  const aiChipLabel = node('span');
  const aiChipRemove = button('×', '', () => {
    selectedFile = null;
    aiFileInput.value = '';
    aiChip.hidden = true;
    updateAiComposerState();
  });
  aiChipRemove.setAttribute('aria-label', 'Remove attachment');
  aiChip.append(aiChipLabel, aiChipRemove);

  const aiInputWrap = node('div', undefined, 'donut-ai-input-wrap');
  const aiFileInput = node('input');
  aiFileInput.type = 'file';
  aiFileInput.accept = 'image/jpeg,image/png,image/webp,image/gif,application/pdf,.jpg,.jpeg,.png,.webp,.gif,.pdf';
  aiFileInput.hidden = true;
  aiFileInput.setAttribute('aria-label', 'Attach image or PDF');

  const aiAttachBtn = button('', 'donut-ai-icon-btn donut-ai-attach', () => aiFileInput.click());
  aiAttachBtn.title = 'Attach image or PDF';
  aiAttachBtn.setAttribute('aria-label', 'Attach image or PDF');
  aiAttachBtn.append(attachmentIcon());

  const aiInput = node('textarea', undefined, 'donut-ai-input');
  aiInput.rows = 1;
  aiInput.maxLength = 600;
  aiInput.placeholder = 'Ask Gemini anything…';
  aiInput.setAttribute('aria-label', 'Message Donut AI');

  const aiSendBtn = node('button', undefined, 'donut-ai-send');
  aiSendBtn.type = 'submit';
  aiSendBtn.setAttribute('aria-label', 'Send message');
  aiSendBtn.append(sendIcon());
  aiSendBtn.disabled = true;

  aiInputWrap.append(aiFileInput, aiAttachBtn, aiInput, aiSendBtn);
  const aiFoot = node('div', undefined, 'donut-ai-foot');
  aiFoot.append(node('span', 'Powered by Gemini · Saved to admin'), node('span', 'Esc to minimize'));
  aiForm.append(aiChip, aiInputWrap, aiFoot);

  aiPanel.append(aiHead, aiMsgList, aiChipsRow, aiForm);
  if (aiRoot) aiRoot.append(aiLauncher, aiPanel);

  function updateAiComposerState() {
    aiSendBtn.disabled = aiBusy || (!aiInput.value.trim() && !selectedFile) || aiConfigured === false;
    if (!aiOpen || !aiInput.value) {
      aiInput.style.height = '';
      aiInput.style.overflowY = 'hidden';
      return;
    }
    aiInput.style.height = 'auto';
    const nextHeight = Math.max(34, Math.min(aiInput.scrollHeight, 92));
    aiInput.style.height = `${nextHeight}px`;
    aiInput.style.overflowY = aiInput.scrollHeight > 92 ? 'auto' : 'hidden';
  }

  function renderAiMessages() {
    aiMsgList.replaceChildren();
    if (aiConfigured === false) {
      const wrap = node('div', undefined, 'donut-ai-msg is-assistant');
      const bubble = node('div', undefined, 'donut-ai-bubble');
      renderTextBlock(bubble, 'Gemini is not configured. Add GEMINI_API_KEY to your Supabase Edge Function secrets.');
      wrap.append(bubble);
      aiMsgList.append(wrap);
      return;
    }
    if (!aiHistory.length && !aiBusy) {
      const wrap = node('div', undefined, 'donut-ai-msg is-assistant');
      const bubble = node('div', undefined, 'donut-ai-bubble');
      renderTextBlock(bubble, 'Hi! I’m Donut AI with full Gemini access. Ask me anything, upload an image or PDF, or ask about Donut Studio users, product activity, and audit logs.');
      wrap.append(bubble);
      aiMsgList.append(wrap);
    } else {
      for (const turn of aiHistory) {
        if (turn.prompt) {
          const uWrap = node('div', undefined, 'donut-ai-msg is-user');
          const uBubble = node('div', undefined, 'donut-ai-bubble');
          renderTextBlock(uBubble, turn.prompt);
          uWrap.append(uBubble);
          aiMsgList.append(uWrap);
        }
        if (turn.reply) {
          const aWrap = node('div', undefined, 'donut-ai-msg is-assistant');
          const aBubble = node('div', undefined, 'donut-ai-bubble');
          renderTextBlock(aBubble, turn.reply);
          aWrap.append(aBubble);
          if (turn.proposed && ['reset_password', 'resend_verification'].includes(turn.proposed.action)) {
            const actions = node('div', undefined, 'donut-ai-actions');
            actions.append(button('Review email request →', 'donut-ai-action', () => openAction(turn.proposed.user, turn.proposed.action)));
            aWrap.append(actions);
          }
          aiMsgList.append(aWrap);
        }
      }
    }
    if (aiBusy) {
      const tWrap = node('div', undefined, 'donut-ai-msg is-assistant');
      const tBubble = node('div', undefined, 'donut-ai-bubble');
      const dots = node('div', undefined, 'donut-ai-typing');
      dots.setAttribute('aria-label', 'Donut AI is thinking');
      dots.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));
      tBubble.append(dots);
      tWrap.append(tBubble);
      aiMsgList.append(tWrap);
    }
    aiCountBadge.textContent = String(aiHistory.length);
    aiCountBadge.hidden = aiOpen || aiHistory.length === 0;
    aiMsgList.scrollTop = aiMsgList.scrollHeight;
  }

  function renderAiVisibility() {
    if (!aiRoot) return;
    aiRoot.classList.toggle('is-open', aiOpen);
    aiLauncher.setAttribute('aria-expanded', String(aiOpen));
    aiLauncher.setAttribute('aria-hidden', String(aiOpen));
    aiLauncher.tabIndex = aiOpen ? -1 : 0;
    aiPanel.setAttribute('aria-hidden', String(!aiOpen));
    aiPanel.inert = !aiOpen;
    aiCountBadge.textContent = String(aiHistory.length);
    aiCountBadge.hidden = aiOpen || aiHistory.length === 0;
  }

  async function loadAdminAiHistory({ silent = false } = {}) {
    if (!signedIn) return;
    const generation = ++aiGeneration;
    if (!silent && !aiHistoryLoaded) aiHeadStatusText.textContent = 'Connecting…';
    try {
      const [availability, history] = await Promise.all([
        invokeAdmin({ action: 'assistant_status' }),
        rpc('donut_admin_chat_history'),
      ]);
      if (generation !== aiGeneration || !signedIn) return;
      aiConfigured = Boolean(availability.configured);
      aiHeadStatusText.textContent = aiConfigured ? 'Gemini · Synced' : 'Gemini unavailable';
      const incoming = Array.isArray(history) ? history : [];
      const sig = JSON.stringify([aiConfigured, incoming]);
      if (!silent || aiRoot.dataset.liveSignature !== sig) {
        aiRoot.dataset.liveSignature = sig;
        aiHistory = incoming;
        aiHistoryLoaded = true;
        renderAiMessages();
        updateAiComposerState();
      }
    } catch (error) {
      if (generation === aiGeneration && !silent) {
        aiHeadStatusText.textContent = error.message || 'Unavailable';
      }
    }
  }

  function setAiOpen(open, restoreFocus = true) {
    aiOpen = open;
    renderAiVisibility();
    if (open) {
      updateAiComposerState();
      renderAiMessages();
      void loadAdminAiHistory();
      setTimeout(() => { if (aiOpen && restoreFocus) aiInput.focus({ preventScroll: true }); }, 220);
    } else if (restoreFocus) {
      setTimeout(() => { if (!aiOpen) aiLauncher.focus({ preventScroll: true }); }, 200);
    }
  }
  function closeAiPanel(restoreFocus = true) {
    aiGeneration++;
    setAiOpen(false, restoreFocus);
  }
  async function refreshQuickChat() {
    if (!signedIn || !aiOpen || dialog.open || aiBusy || aiInput.value.trim() || selectedFile) return;
    await loadAdminAiHistory({ silent: true });
  }

  aiFileInput.addEventListener('change', () => {
    const file = aiFileInput.files?.[0];
    if (!file) return;
    if (!allowedAttachmentTypes.has(file.type)) {
      aiFileInput.value = '';
      aiHistory.push({ reply: 'Please choose a JPG, PNG, WebP, GIF, or PDF file.' });
      renderAiMessages();
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      aiFileInput.value = '';
      aiHistory.push({ reply: 'Please choose a file up to 5 MB.' });
      renderAiMessages();
      return;
    }
    selectedFile = file;
    aiChipLabel.textContent = file.name;
    aiChip.hidden = false;
    updateAiComposerState();
  });

  aiInput.addEventListener('input', updateAiComposerState);
  aiInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      aiForm.requestSubmit();
    }
  });
  aiForm.addEventListener('submit', async event => {
    event.preventDefault();
    const text = aiInput.value.trim();
    const file = selectedFile;
    if ((!text && !file) || aiBusy || aiConfigured === false) return;
    const displayPrompt = file ? `[${file.name}]${text ? '\n' + text : ''}` : text;
    aiHistory.push({ prompt: displayPrompt });
    aiBusy = true;
    aiInput.value = '';
    selectedFile = null;
    aiFileInput.value = '';
    aiChip.hidden = true;
    aiAttachBtn.disabled = true;
    updateAiComposerState();
    renderAiMessages();
    try {
      const body = { action: 'assistant', prompt: text };
      if (file) {
        body.attachment = {
          name: file.name,
          mimeType: file.type,
          data: await readFileAsBase64(file),
        };
      }
      const result = await invokeAdmin(body);
      const last = aiHistory[aiHistory.length - 1];
      last.reply = result.message;
      last.proposed = result.proposed;
      try {
        await rpc('donut_admin_save_chat', { p_prompt: displayPrompt.slice(0, 600), p_reply: result.message.slice(0, 4000) });
      } catch {
        last.reply += '\n\n(Note: This reply could not be saved to your admin account.)';
      }
    } catch (error) {
      const last = aiHistory[aiHistory.length - 1];
      last.reply = error.message;
    } finally {
      aiBusy = false;
      aiAttachBtn.disabled = false;
      updateAiComposerState();
      renderAiMessages();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && aiOpen && !dialog.open && !userEditDialog?.open) closeAiPanel();
  });
  renderAiVisibility();
  renderAiMessages();

  let liveRefreshBusy = false;
  async function renderRoute({ silent = false } = {}) {
    if (!signedIn) return;
    if (silent) {
      if (liveRefreshBusy || dialog.open || userEditDialog?.open) return;
      const focusedInView = view.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
      if (focusedInView) return;
    }
    const id = ++requestId;
    const requested = location.hash.slice(1);
    const route = ['users', 'audit', ...products.map(product => product[0])].includes(requested) ? requested : 'home';
    navigation(route);
    byId('admin-current').textContent = { home: 'Home', users: 'Users', audit: 'Audit log' }[route] || productTitle[route] || 'Products';
    if (!silent) portalStatus.textContent = 'Loading…';
    liveRefreshBusy = true;
    const markLiveTick = () => {
      const liveText = byId('admin-live-text');
      if (liveText) liveText.textContent = 'Live · ' + new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(new Date());
    };
    try {
      if (route === 'users') {
        const data = await rpc('donut_admin_users', { p_search: userSearch, p_offset: userOffset });
        if (id !== requestId) return;
        markLiveTick();
        const signature = JSON.stringify(['users', userSearch, userOffset, data]);
        if (silent && view.dataset.liveSignature === signature) return;
        view.dataset.liveSignature = signature;
        renderUsers(data);
      } else if (route === 'audit') {
        const rows = await rpc('donut_admin_audit');
        if (id !== requestId) return;
        markLiveTick();
        const signature = JSON.stringify(['audit', rows]);
        if (silent && view.dataset.liveSignature === signature) return;
        view.dataset.liveSignature = signature;
        const audit = section('Recent events', 'Account email requests and delivery outcomes.');
        audit.append(makeTable(['Time', 'Action', 'Outcome', 'Admin', 'Account'],
          rows.map(event => [dateText(event.timestamp), {
            remove_account: 'Account removal', reset_password: 'Password reset', resend_verification: 'Verification email', set_password: 'Password update'
          }[event.action] || event.action,
            event.outcome, event.actor || '—', event.account || '—'])));
        view.replaceChildren(heading('Audit log', 'Administrative account actions'), audit);
      } else {
        const productFilter = products.some(item => item[0] === route) ? route : null;
        const [rows, productUsers, liveFeed] = await Promise.all([
          rpc('donut_admin_activity', { p_days: reportDays }),
          rpc('donut_admin_product_users', { p_product: productFilter, p_days: reportDays }),
          rpc('donut_admin_live_feed', { p_product: productFilter, p_limit: 30 })
        ]);
        if (id !== requestId) return;
        markLiveTick();
        const signature = JSON.stringify(['activity', route, reportDays, rows, productUsers, liveFeed]);
        if (silent && view.dataset.liveSignature === signature) return;
        view.dataset.liveSignature = signature;
        renderActivity(route, rows, productUsers, liveFeed);
      }
      portalStatus.textContent = '';
    } catch (error) {
      if (id !== requestId) return;
      if (!silent) view.replaceChildren();
      if (error.code === '42501' || error.code === 'PGRST301') await signOut(mfaRequired ? 'Your admin session ended. Sign in again with MFA.' : 'Your admin session ended. Sign in again.');
      else if (!silent) portalStatus.textContent = 'This page could not load. Try again.';
    } finally {
      liveRefreshBusy = false;
    }
  }
  function liveRefresh() {
    if (!signedIn || document.hidden) return;
    void renderRoute({ silent: true });
    void refreshQuickChat();
  }
  byId('admin-live-pill')?.addEventListener('click', () => {
    if (!signedIn) return;
    view.dataset.liveSignature = '';
    void renderRoute({ silent: true });
    void refreshQuickChat();
  });
  window.addEventListener('hashchange', () => renderRoute());
  window.addEventListener('focus', liveRefresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) liveRefresh(); });
  setInterval(liveRefresh, 5000);

  if (window.self !== window.top) {
    authStatus.textContent = 'Open the Admin page in its own tab.';
    return;
  }
  if (!window.supabase?.createClient || !config?.publishableKey) {
    authStatus.textContent = 'Sign-in is temporarily unavailable.';
    return;
  }
  client = window.supabase.createClient(config.url, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });

  async function resumeAccountSignIn() {
    const address = new URL(location.href);
    if (address.searchParams.get('from') !== 'account') {
      login.hidden = false;
      return;
    }
    address.searchParams.delete('from');
    history.replaceState(null, '', address);
    try {
      const raw = sessionStorage.getItem('donut-admin-signin');
      sessionStorage.removeItem('donut-admin-signin');
      const session = raw && JSON.parse(raw);
      const age = Date.now() - session?.issuedAt;
      if (!session || !Number.isFinite(age) || age < 0 || age > 90000 ||
          typeof session.access_token !== 'string' || typeof session.refresh_token !== 'string') {
        resetScreen('Sign in to continue to Admin.');
        return;
      }
      authStatus.textContent = 'Checking your sign-in…';
      const { error } = await client.auth.setSession({
        access_token: session.access_token, refresh_token: session.refresh_token
      });
      if (error) throw error;
      await prepareMfa();
    } catch {
      await signOut('The Account sign-in expired. Sign in to continue.');
    }
  }
  resumeAccountSignIn();
})();
