(() => {
  const byId = id => document.getElementById(id);
  const authArea = byId('admin-auth'), login = byId('admin-login'), mfa = byId('admin-mfa');
  const authStatus = byId('auth-status'), portal = byId('admin-portal'), view = byId('admin-view');
  const portalStatus = byId('admin-status'), dialog = byId('admin-action');
  const number = new Intl.NumberFormat('en');
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const products = [
    ['convert', 'Donut Converts', 'webp', ['windows', 'macos', 'android']],
    ['island', 'Donut Island', 'webp', ['windows', 'macos']],
    ['boost', 'Donut Boosts', 'png', ['windows', 'macos', 'browser-extension']],
    ['ad-blocker', 'Donut AdBlocker', 'webp', ['windows', 'macos', 'browser-extension']],
    ['attendance', 'Donut Attendance', 'png', ['web']]
  ];
  const icons = { 'ad-blocker': 'blocker' };
  const platformName = { windows: 'Windows', macos: 'macOS', android: 'Android', 'browser-extension': 'Browser extension', web: 'Web' };
  const config = window.DONUT_SUPABASE_CONFIG;
  let client, factorId, signedIn = false, requestId = 0, reportDays = 30, userOffset = 0, userSearch = '', selectedAction;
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
    const panel = section('Activity', 'Reported active devices over the selected period.');
    if (!data.length) {
      panel.append(node('p', 'No activity has been reported for this period.', 'payment-empty'));
      return panel;
    }
    const groups = (product ? product[3] : ['windows', 'macos', 'other']).map(key => ({
      name: platformName[key] || 'Other platforms',
      rows: data.filter(row => key === 'other' ? !['windows', 'macos'].includes(row.platform) : row.platform === key)
    })).filter(group => group.rows.length);
    const size = data[0].trend.length;
    if (!groups.length || !size) return panel;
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
    mfa.reset();
    byId('mfa-secret').textContent = '';
    if (dialog.open) dialog.close();
    view.replaceChildren();
    closeQuickChat(false);
    quickChat.replaceChildren();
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
      void signOut('Your admin session locked. Sign in again with MFA.');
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
  async function prepareMfa() {
    if (await rpc('donut_admin_eligible') !== true) {
      await signOut('This account has no admin access. Use the approved and confirmed Donut Studio account.');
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
    login.hidden = true;
    mfa.hidden = false;
    mfa.elements.code.focus();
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
      if (await rpc('donut_admin_claim') !== true || await rpc('donut_admin_allowed') !== true) {
        await signOut('Admin access is unavailable for this account.');
        return;
      }
      signedIn = true;
      lastActivity = Date.now();
      const tokenDeadline = Number(result.data?.expires_at) * 1000;
      sessionDeadline = Math.min(lastActivity + 30 * 60 * 1000, tokenDeadline || Infinity);
      byId('mfa-secret').textContent = '';
      authArea.hidden = true;
      portal.hidden = false;
      keepSessionVisible();
      renderRoute();
    } catch {
      await signOut('Admin access could not be confirmed.');
    } finally { submit.disabled = false; }
  });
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

  function renderActivity(route, rows) {
    const product = products.find(item => item[0] === route);
    const data = product ? rows.filter(row => row.product === route) : rows;
    const header = heading(product?.[1] || 'Home', product ? 'Activity and download clicks by platform' : 'Activity and download clicks across Donut Studio');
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
    const metrics = node('div', undefined, 'metrics');
    metrics.append(metric('Active device counts', display(total(data, 'installs')), 'Measured installations, not accounts'),
      metric('Download clicks', display(total(data, 'downloads')), 'Website download links'),
      metric('Paid orders', '—', 'Products are free'), metric('Net revenue', '—', 'Payments inactive'));
    const breakdown = section(product ? 'Platform breakdown' : 'Product breakdown', 'A dash indicates no reported data.');
    const entries = product
      ? product[3].map(platform => [platformName[platform] || platform, data.filter(row => row.platform === platform)])
      : products.map(item => [button(item[1], 'quiet', () => go(item[0])), rows.filter(row => row.product === item[0])]);
    breakdown.append(makeTable([product ? 'Platform' : 'Product', 'Active devices', 'Download clicks'],
      entries.map(([label, list]) => [label, display(total(list, 'installs')), display(total(list, 'downloads'))])));
    const payments = section('Payments', product ? 'Free product' : 'All products are free');
    payments.append(node('p', 'Payment tracking is inactive.', 'payment-empty'));
    const overview = node('div', undefined, 'overview-grid');
    overview.append(activityChart(data, product), payments);
    view.replaceChildren(header, metrics, overview, breakdown);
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
      else {
        if (!user.verified_at) actions.append(button('Send verification', 'user-edit', () => openAction(user, 'resend_verification')));
        actions.append(button('Send password reset', 'user-edit', () => openAction(user, 'reset_password')));
        actions.append(button('Remove account', 'user-edit user-remove', () => openAction(user, 'remove_account')));
      }
      return [user.name || '—', user.email, user.verified_at ? 'Verified' : 'Pending verification', dateText(user.joined), dateText(user.last_sign_in), actions];
    });
    const pagination = node('div', undefined, 'admin-page-controls');
    const previous = button('Previous', 'user-edit', () => { userOffset -= usersPageSize; renderRoute(); });
    const next = button('Next', 'user-edit', () => { userOffset += usersPageSize; renderRoute(); });
    previous.disabled = userOffset === 0;
    next.disabled = userOffset + usersPageSize >= data.total;
    pagination.append(previous, next);
    panel.append(filters, makeTable(['User', 'Email', 'Status', 'Joined', 'Last sign-in', 'Actions'], rows), pagination);
    view.replaceChildren(header, panel);
  }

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
      await signOut('Your admin session ended. Sign in again with MFA.');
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

  const quickPanel = byId('admin-ai-panel'), quickChat = byId('admin-ai-quick-chat');
  const launcher = byId('admin-ai-launcher'), quickClose = byId('admin-ai-close');
  let quickGeneration = 0;
  function closeQuickChat(restoreFocus = true) {
    quickGeneration++;
    quickPanel.hidden = true;
    launcher.setAttribute('aria-expanded', 'false');
    if (restoreFocus) launcher.focus();
  }
  async function refreshQuickChat() {
    if (!signedIn || quickPanel.hidden || dialog.open) return;
    const activeField = quickChat.querySelector('textarea');
    if (activeField && (document.activeElement === activeField || activeField.value.trim() || quickChat.querySelector('.assistant-pending'))) return;
    const generation = ++quickGeneration;
    try {
      const [availability, history] = await Promise.all([
        invokeAdmin({ action: 'assistant_status' }), rpc('donut_admin_chat_history'),
      ]);
      if (generation !== quickGeneration || !signedIn || quickPanel.hidden) return;
      const latestField = quickChat.querySelector('textarea');
      if (latestField && (document.activeElement === latestField || latestField.value.trim() || quickChat.querySelector('.assistant-pending'))) return;
      const signature = JSON.stringify([availability.configured, history]);
      if (quickChat.dataset.liveSignature === signature) return;
      quickChat.dataset.liveSignature = signature;
      renderAssistant(availability.configured, history, quickChat);
    } catch {
      // Keep current chat visible if a background refresh fails.
    }
  }
  launcher.addEventListener('click', async () => {
    if (!quickPanel.hidden) {
      closeQuickChat();
      return;
    }
    const generation = ++quickGeneration;
    quickPanel.hidden = false;
    launcher.setAttribute('aria-expanded', 'true');
    quickClose.focus();
    quickChat.replaceChildren(node('p', 'Connecting…', 'admin-ai-feedback'));
    try {
      const [availability, history] = await Promise.all([
        invokeAdmin({ action: 'assistant_status' }), rpc('donut_admin_chat_history'),
      ]);
      if (generation === quickGeneration && signedIn) {
        quickChat.dataset.liveSignature = JSON.stringify([availability.configured, history]);
        renderAssistant(availability.configured, history, quickChat);
      }
    } catch (error) {
      if (generation === quickGeneration) quickChat.replaceChildren(node('p', error.message, 'admin-ai-feedback'));
    }
  });
  quickClose.addEventListener('click', () => closeQuickChat());
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !quickPanel.hidden && !dialog.open) closeQuickChat();
  });

  const allowedAttachmentTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']);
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

  function renderAssistant(configured, history, target = quickChat) {
    if (!configured) {
      target.replaceChildren(section('Gemini is not configured', 'Add GEMINI_API_KEY to the project’s Supabase Edge Function secrets to enable Donut AI.'));
      return;
    }
    const chat = node('section', undefined, 'panel assistant-chat');
    const messages = node('div', undefined, 'assistant-messages');
    messages.setAttribute('aria-live', 'polite');
    const welcome = node('div', undefined, 'assistant-welcome');
    const mark = node('span', '✦', 'assistant-mark');
    mark.setAttribute('aria-hidden', 'true');
    welcome.append(mark, node('h2', 'What would you like to check?'));
    const examples = node('div', undefined, 'assistant-examples');
    for (const [label, question] of [
      ['Count accounts', 'How many users?'],
      ['Product activity', 'Show all product activity for the last 30 days'],
      ['Recent audit events', 'Summarize the recent audit log'],
    ]) {
      examples.append(button(label, '', () => {
        prompt.value = question;
        form.requestSubmit();
      }));
    }
    welcome.append(examples);
    if (history.length) {
      for (const turn of history) {
        messages.append(node('p', turn.prompt, 'assistant-bubble is-admin'), node('p', turn.reply, 'assistant-bubble'));
      }
    } else {
      messages.append(welcome);
    }
    let selectedFile = null;
    const form = node('form');
    form.className = 'assistant-form';
    const chip = node('div', undefined, 'assistant-attachment-chip');
    chip.hidden = true;
    const chipLabel = node('span');
    const chipRemove = button('×', '', () => {
      selectedFile = null;
      fileInput.value = '';
      chip.hidden = true;
    });
    chipRemove.setAttribute('aria-label', 'Remove attachment');
    chip.append(chipLabel, chipRemove);

    const fileInput = node('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/jpeg,image/png,image/webp,image/gif,application/pdf,.jpg,.jpeg,.png,.webp,.gif,.pdf';
    fileInput.hidden = true;
    fileInput.setAttribute('aria-label', 'Attach image or PDF');
    const attach = button('📎', 'assistant-attach', () => fileInput.click());
    attach.title = 'Attach image or PDF';
    attach.setAttribute('aria-label', 'Attach image or PDF');

    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (!allowedAttachmentTypes.has(file.type)) {
        fileInput.value = '';
        messages.append(node('p', 'Please choose a JPG, PNG, WebP, GIF, or PDF file.', 'assistant-bubble'));
        messages.scrollTop = messages.scrollHeight;
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        fileInput.value = '';
        messages.append(node('p', 'Please choose a file up to 5 MB.', 'assistant-bubble'));
        messages.scrollTop = messages.scrollHeight;
        return;
      }
      selectedFile = file;
      chipLabel.textContent = file.name;
      chip.hidden = false;
    });

    const prompt = node('textarea');
    prompt.rows = 2;
    prompt.maxLength = 600;
    prompt.placeholder = 'Ask about accounts, activity, or attach an image/PDF';
    prompt.setAttribute('aria-label', 'Message Donut AI');
    const send = node('button', 'Send', 'primary');
    send.type = 'submit';
    const row = node('div', undefined, 'assistant-form-row');
    row.append(fileInput, attach, prompt, send);
    form.append(chip, row);
    prompt.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const text = prompt.value.trim();
      const file = selectedFile;
      if ((!text && !file) || send.disabled) return;
      welcome.remove();
      const previousSuggestion = messages.querySelector('.assistant-message-actions');
      previousSuggestion?.remove();
      const displayPrompt = file ? `[${file.name}]${text ? '\n' + text : ''}` : text;
      messages.append(node('p', displayPrompt, 'assistant-bubble is-admin'));
      const reply = node('div', file ? 'Analyzing your file…' : 'Checking your request…', 'assistant-bubble assistant-pending');
      messages.append(reply);
      messages.scrollTop = messages.scrollHeight;
      send.disabled = attach.disabled = true;
      send.textContent = 'Working…';
      prompt.value = '';
      selectedFile = null;
      fileInput.value = '';
      chip.hidden = true;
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
        reply.textContent = result.message;
        try {
          await rpc('donut_admin_save_chat', { p_prompt: displayPrompt.slice(0, 600), p_reply: result.message.slice(0, 4000) });
        } catch {
          reply.append(node('p', 'This reply could not be saved to your account.', 'dashboard-note muted'));
        }
        const next = result.proposed;
        if (next && ['reset_password', 'resend_verification'].includes(next.action)) {
          const actions = node('div', undefined, 'assistant-message-actions');
          actions.append(button('Review email request', 'user-edit', () => openAction(next.user, next.action)));
          reply.append(actions);
        }
      } catch (error) {
        reply.textContent = error.message;
      } finally {
        reply.classList.remove('assistant-pending');
        send.disabled = attach.disabled = false;
        send.textContent = 'Send';
        messages.scrollTop = messages.scrollHeight;
      }
    });
    chat.append(messages, form, node('p', 'Your latest 40 replies are saved to your admin account. Email actions require your approval.', 'dashboard-note muted'));
    target.replaceChildren(chat);
    messages.scrollTop = messages.scrollHeight;
  }

  let liveRefreshBusy = false;
  async function renderRoute({ silent = false } = {}) {
    if (!signedIn) return;
    if (silent) {
      if (liveRefreshBusy || dialog.open) return;
      const focusedInView = view.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
      const unsavedPrompt = view.querySelector('.assistant-form textarea')?.value?.trim();
      if (focusedInView || unsavedPrompt || view.querySelector('.assistant-pending')) return;
    }
    const id = ++requestId;
    const requested = location.hash.slice(1);
    const route = ['users', 'audit', ...products.map(product => product[0])].includes(requested) ? requested : 'home';
    navigation(route);
    byId('admin-current').textContent = { home: 'Home', users: 'Users', audit: 'Audit log' }[route] || 'Products';
    if (!silent) portalStatus.textContent = 'Loading…';
    liveRefreshBusy = true;
    try {
      if (route === 'users') {
        const data = await rpc('donut_admin_users', { p_search: userSearch, p_offset: userOffset });
        if (id !== requestId) return;
        const signature = JSON.stringify(['users', userSearch, userOffset, data]);
        if (silent && view.dataset.liveSignature === signature) return;
        view.dataset.liveSignature = signature;
        renderUsers(data);
      } else if (route === 'audit') {
        const rows = await rpc('donut_admin_audit');
        if (id !== requestId) return;
        const signature = JSON.stringify(['audit', rows]);
        if (silent && view.dataset.liveSignature === signature) return;
        view.dataset.liveSignature = signature;
        const audit = section('Recent events', 'Account email requests and delivery outcomes.');
        audit.append(makeTable(['Time', 'Action', 'Outcome', 'Admin', 'Account'],
          rows.map(event => [dateText(event.timestamp), {
            remove_account: 'Account removal', reset_password: 'Password reset', resend_verification: 'Verification email'
          }[event.action] || event.action,
            event.outcome, event.actor || '—', event.account || '—'])));
        view.replaceChildren(heading('Audit log', 'Administrative account actions'), audit);
      } else {
        const rows = await rpc('donut_admin_activity', { p_days: reportDays });
        if (id !== requestId) return;
        const signature = JSON.stringify(['activity', route, reportDays, rows]);
        if (silent && view.dataset.liveSignature === signature) return;
        view.dataset.liveSignature = signature;
        renderActivity(route, rows);
      }
      portalStatus.textContent = '';
    } catch (error) {
      if (id !== requestId) return;
      if (!silent) view.replaceChildren();
      if (error.code === '42501' || error.code === 'PGRST301') await signOut('Your admin session ended. Sign in again with MFA.');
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
  window.addEventListener('hashchange', () => renderRoute());
  window.addEventListener('focus', liveRefresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) liveRefresh(); });
  setInterval(liveRefresh, 15000);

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
