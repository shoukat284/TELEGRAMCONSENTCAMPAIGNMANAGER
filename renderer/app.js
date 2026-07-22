'use strict';

const api = window.campaignApp;

const state = {
  currentPage: 'dashboard',
  overview: null,
  subscribers: [],
  campaigns: [],
  deliveries: [],
  logs: [],
  settingsInitialized: false,
  refreshTimer: null,
  confirmResolver: null,
};

const pageMeta = {
  dashboard: ['Dashboard', 'Opt-in subscriber and campaign overview'],
  bot: ['Bot Setup', 'Connect the bot and control the consent listener'],
  subscribers: ['Subscribers', 'Verified consent status and suppression controls'],
  campaigns: ['Campaigns', 'Create and safely deliver messages to active subscribers'],
  deliveries: ['Deliveries', 'Per-recipient queue, result and retry history'],
  logs: ['Logs', 'Application, bot, campaign and delivery events'],
  settings: ['Settings', 'Consent wording, safety limits and data controls'],
};

function $(id) {
  return document.getElementById(id);
}

function create(tag, className = '', text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== '') element.textContent = text;
  return element;
}

function clear(element) {
  while (element.firstChild) element.removeChild(element.firstChild);
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

function normalizeStatus(value) {
  return String(value || 'neutral').toLowerCase().replace(/[^a-z_]/g, '');
}

function badge(text, status = text) {
  return create('span', `badge ${normalizeStatus(status)}`, String(text || '—').replace(/_/g, ' '));
}

function personName(row) {
  const fullName = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
  return fullName || (row.username ? `@${String(row.username).replace(/^@/, '')}` : `User ${row.telegram_user_id || row.chat_id}`);
}

function showToast(title, message = '', type = 'info') {
  const toast = create('div', `toast ${type}`);
  toast.append(create('strong', '', title));
  if (message) toast.append(create('span', '', message));
  $('toastContainer').append(toast);
  setTimeout(() => toast.remove(), 5000);
}

async function call(action, successMessage = '') {
  try {
    const result = await action();
    if (successMessage) showToast('Success', successMessage, 'success');
    return result;
  } catch (error) {
    showToast('Action failed', error.message || String(error), 'error');
    throw error;
  }
}

function confirmAction(title, message, acceptLabel = 'Confirm') {
  $('confirmTitle').textContent = title;
  $('confirmMessage').textContent = message;
  $('confirmAccept').textContent = acceptLabel;
  $('confirmModal').classList.remove('hidden');
  return new Promise(resolve => {
    state.confirmResolver = resolve;
  });
}

function closeConfirm(result) {
  $('confirmModal').classList.add('hidden');
  if (state.confirmResolver) state.confirmResolver(result);
  state.confirmResolver = null;
}

function setPage(page) {
  if (!pageMeta[page]) return;
  state.currentPage = page;
  document.querySelectorAll('.page').forEach(section => section.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.page === page));
  $(`page-${page}`).classList.add('active');
  $('pageTitle').textContent = pageMeta[page][0];
  $('pageSubtitle').textContent = pageMeta[page][1];
  refreshCurrentPage();
}

async function refreshOverview() {
  state.overview = await api.getOverview();
  renderOverview();
}

async function refreshSubscribers() {
  const query = {
    status: $('subscriberStatusFilter').value,
    search: $('subscriberSearch').value.trim(),
    limit: 1000,
  };
  state.subscribers = await api.listSubscribers(query);
  renderSubscribers();
}

async function refreshCampaigns() {
  state.campaigns = await api.listCampaigns({ limit: 300 });
  renderCampaigns();
  renderDeliveryCampaignFilter();
}

async function refreshDeliveries() {
  const query = {
    status: $('deliveryStatusFilter').value,
    campaignId: $('deliveryCampaignFilter').value,
    search: $('deliverySearch').value.trim(),
    limit: 1000,
  };
  state.deliveries = await api.listDeliveries(query);
  renderDeliveries();
}

async function refreshLogs() {
  state.logs = await api.listLogs({
    level: $('logLevelFilter').value,
    search: $('logSearch').value.trim(),
    limit: 500,
  });
  renderLogs();
}

async function refreshCurrentPage() {
  try {
    await refreshOverview();
    if (state.currentPage === 'subscribers') await refreshSubscribers();
    if (state.currentPage === 'campaigns') await refreshCampaigns();
    if (state.currentPage === 'deliveries') {
      await refreshCampaigns();
      await refreshDeliveries();
    }
    if (state.currentPage === 'logs') await refreshLogs();
  } catch (error) {
    showToast('Refresh failed', error.message || String(error), 'error');
  }
}

function scheduleRefresh() {
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(refreshCurrentPage, 250);
}

function renderOverview() {
  const overview = state.overview;
  if (!overview) return;
  const { dashboard, bot, token, settings } = overview;
  const subscriberCounts = dashboard.subscribers;
  const campaignCounts = dashboard.campaigns;

  $('metricActive').textContent = subscriberCounts.active;
  $('metricPending').textContent = `${subscriberCounts.pending} pending confirmation`;
  $('metricSentToday').textContent = dashboard.sentToday;
  $('metricDailyLimit').textContent = `Daily limit: ${settings.globalDailyLimit}`;
  $('metricCampaigns').textContent = campaignCounts.total;
  $('metricRunning').textContent = `${campaignCounts.running} running, ${campaignCounts.scheduled} scheduled`;
  $('metricSuppressed').textContent = subscriberCounts.opted_out;
  $('metricBlocked').textContent = `${subscriberCounts.blocked + subscriberCounts.invalid} blocked or invalid`;

  const botRunning = Boolean(bot.running);
  $('sidebarBotDot').classList.toggle('online', botRunning);
  $('sidebarBotStatus').textContent = botRunning ? 'Bot listening' : 'Bot stopped';
  $('appVersion').textContent = `Version ${overview.appVersion}`;
  $('botToggleButton').textContent = botRunning ? 'Stop Bot' : 'Start Bot';
  $('botToggleButton').classList.toggle('primary', !botRunning);
  $('botToggleButton').classList.toggle('secondary', botRunning);

  const botName = bot.botInfo?.username
    ? `@${bot.botInfo.username}`
    : token.hasToken
      ? 'Token saved; test connection'
      : 'Not configured';
  $('dashboardBotName').textContent = botName;
  $('dashboardBotLink').textContent = overview.botLink || 'Unavailable';
  $('dashboardDataPath').textContent = overview.dataDirectory;
  $('dashboardBotBadge').replaceWith(Object.assign(badge(botRunning ? 'Listening' : 'Stopped', botRunning ? 'success' : 'neutral'), { id: 'dashboardBotBadge' }));

  $('tokenBadge').replaceWith(Object.assign(badge(token.hasToken ? 'Token saved' : 'No token', token.hasToken ? 'success' : 'neutral'), { id: 'tokenBadge' }));
  $('tokenWarning').textContent = token.warning || '';
  $('tokenWarning').classList.toggle('hidden', !token.warning);
  $('botStatusBadge').replaceWith(Object.assign(badge(botRunning ? 'Listening' : 'Stopped', botRunning ? 'success' : 'neutral'), { id: 'botStatusBadge' }));
  $('botConnectedName').textContent = botName;
  $('botPollOffset').textContent = bot.pollOffset ?? 0;
  $('botStartedAt').textContent = formatDate(bot.startedAt);
  $('botLastError').textContent = bot.lastError || 'None';
  $('botLinkField').textContent = overview.botLink || 'Connect and verify a bot first.';

  $('startBotButton').disabled = botRunning || !token.hasToken;
  $('stopBotButton').disabled = !botRunning;
  $('testBotButton').disabled = !token.hasToken;
  $('clearTokenButton').disabled = !token.hasToken;
  $('copyBotLink').disabled = !overview.botLink;
  $('openBotLink').disabled = !overview.botLink;
  $('copyBotLinkDashboard').disabled = !overview.botLink;
  $('openBotLinkDashboard').disabled = !overview.botLink;

  renderRecentActivity(dashboard.recentLogs || []);
  if (!state.settingsInitialized) {
    populateSettings(settings);
    state.settingsInitialized = true;
  }
}

function renderRecentActivity(logs) {
  const container = $('recentActivity');
  clear(container);
  container.classList.toggle('empty-state', logs.length === 0);
  if (!logs.length) {
    container.textContent = 'No activity yet.';
    return;
  }
  for (const log of logs.slice(0, 12)) {
    const row = create('div', 'activity-item');
    row.append(create('time', '', formatTime(log.created_at)));
    row.append(create('span', '', log.message));
    row.append(create('small', '', log.category));
    container.append(row);
  }
}

function renderSubscribers() {
  const tbody = $('subscriberTableBody');
  clear(tbody);
  $('subscriberEmpty').classList.toggle('hidden', state.subscribers.length > 0);
  for (const row of state.subscribers) {
    const tr = create('tr');
    const personTd = create('td');
    const person = create('div', 'person');
    person.append(create('strong', '', personName(row)));
    person.append(create('span', '', row.username ? `@${String(row.username).replace(/^@/, '')}` : 'No username'));
    personTd.append(person);
    tr.append(personTd);
    tr.append(create('td', '', row.chat_id));
    const statusTd = create('td');
    statusTd.append(badge(row.status, row.status));
    tr.append(statusTd);
    tr.append(create('td', '', row.consent_source || '—'));
    const consentTd = create('td');
    consentTd.append(create('div', '', row.consent_at ? formatDate(row.consent_at) : 'Not confirmed'));
    if (row.consent_text_version) consentTd.append(create('small', 'muted', `Version ${row.consent_text_version}`));
    tr.append(consentTd);
    tr.append(create('td', '', formatDate(row.last_seen_at)));
    const actionTd = create('td');
    if (row.status === 'active' || row.status === 'pending') {
      const button = create('button', 'button danger ghost small', 'Suppress');
      button.dataset.action = 'suppress-subscriber';
      button.dataset.chatId = row.chat_id;
      actionTd.append(button);
    } else {
      actionTd.append(create('span', 'muted', 'Suppressed'));
    }
    tr.append(actionTd);
    tbody.append(tr);
  }
}

function campaignActionButton(label, action, id, style = 'secondary') {
  const button = create('button', `button ${style} small`, label);
  button.dataset.action = action;
  button.dataset.id = id;
  return button;
}

function renderCampaigns() {
  const container = $('campaignList');
  clear(container);
  $('campaignEmpty').classList.toggle('hidden', state.campaigns.length > 0);
  for (const campaign of state.campaigns) {
    const card = create('article', 'campaign-card');
    const header = create('div', 'campaign-card-header');
    const titleWrap = create('div');
    titleWrap.append(create('h3', '', campaign.name));
    titleWrap.append(create('small', 'muted', `Created ${formatDate(campaign.created_at)}`));
    header.append(titleWrap, badge(campaign.status, campaign.status));
    card.append(header);

    card.append(create('div', 'message-preview', campaign.message));

    const stats = create('div', 'campaign-stats');
    const statValues = [
      ['Recipients', campaign.recipient_count],
      ['Sent', campaign.sent_count],
      ['Pending', campaign.pending_count],
      ['Failed', campaign.failed_count],
      ['Skipped', campaign.skipped_count],
    ];
    for (const [label, value] of statValues) {
      const item = create('div');
      item.append(create('span', '', label), create('strong', '', String(value || 0)));
      stats.append(item);
    }
    card.append(stats);

    const meta = create('div', 'campaign-meta');
    meta.append(create('span', '', `Delay: ${campaign.send_interval_ms} ms`));
    meta.append(create('span', '', `Recipient cap: ${campaign.campaign_limit || 'All'}`));
    meta.append(create('span', '', `Daily cap: ${campaign.daily_limit || 'Global only'}`));
    if (campaign.schedule_at) meta.append(create('span', '', `Scheduled: ${formatDate(campaign.schedule_at)}`));
    if (Number(campaign.uncertain_count) > 0) meta.append(create('span', 'error-text', `Uncertain: ${campaign.uncertain_count}`));
    card.append(meta);

    if (campaign.pause_reason) card.append(create('div', 'pause-reason', campaign.pause_reason));

    const actions = create('div', 'button-row');
    if (campaign.status === 'draft' || campaign.status === 'scheduled') {
      actions.append(campaignActionButton('Start now', 'start-campaign', campaign.id, 'primary'));
    }
    if (campaign.status === 'running') {
      actions.append(campaignActionButton('Pause', 'pause-campaign', campaign.id, 'secondary'));
    }
    if (campaign.status === 'paused') {
      actions.append(campaignActionButton('Resume', 'resume-campaign', campaign.id, 'primary'));
    }
    if (!['completed', 'cancelled'].includes(campaign.status)) {
      actions.append(campaignActionButton('Cancel', 'cancel-campaign', campaign.id, 'danger ghost'));
    }
    card.append(actions);
    container.append(card);
  }
}

function renderDeliveryCampaignFilter() {
  const select = $('deliveryCampaignFilter');
  const selected = select.value;
  clear(select);
  const all = create('option', '', 'All campaigns');
  all.value = '';
  select.append(all);
  for (const campaign of state.campaigns) {
    const option = create('option', '', campaign.name);
    option.value = campaign.id;
    select.append(option);
  }
  select.value = state.campaigns.some(campaign => campaign.id === selected) ? selected : '';
}

function renderDeliveries() {
  const tbody = $('deliveryTableBody');
  clear(tbody);
  $('deliveryEmpty').classList.toggle('hidden', state.deliveries.length > 0);
  for (const row of state.deliveries) {
    const tr = create('tr');
    tr.append(create('td', '', row.campaign_name));
    const subscriberTd = create('td');
    subscriberTd.append(create('strong', '', personName(row)));
    subscriberTd.append(create('div', 'muted', row.chat_id));
    tr.append(subscriberTd);
    const statusTd = create('td');
    statusTd.append(badge(row.status, row.status));
    tr.append(statusTd);
    tr.append(create('td', '', String(row.attempts)));
    tr.append(create('td', '', formatDate(row.updated_at)));
    const resultTd = create('td', row.last_error ? 'error-text' : 'muted', row.last_error || (row.telegram_message_id ? `Message ${row.telegram_message_id}` : '—'));
    tr.append(resultTd);
    const actionTd = create('td');
    if (row.status === 'uncertain') {
      const sent = create('button', 'button secondary small', 'Mark sent');
      sent.dataset.action = 'resolve-uncertain';
      sent.dataset.id = row.id;
      sent.dataset.resolution = 'mark_sent';
      const failed = create('button', 'button danger ghost small', 'Mark failed');
      failed.dataset.action = 'resolve-uncertain';
      failed.dataset.id = row.id;
      failed.dataset.resolution = 'mark_failed';
      const requeue = create('button', 'button danger ghost small', 'Requeue');
      requeue.dataset.action = 'resolve-uncertain';
      requeue.dataset.id = row.id;
      requeue.dataset.resolution = 'requeue';
      const wrap = create('div', 'button-row');
      wrap.append(sent, failed, requeue);
      actionTd.append(wrap);
    } else {
      actionTd.append(create('span', 'muted', '—'));
    }
    tr.append(actionTd);
    tbody.append(tr);
  }
}

function renderLogs() {
  const container = $('logList');
  clear(container);
  $('logEmpty').classList.toggle('hidden', state.logs.length > 0);
  container.classList.toggle('hidden', state.logs.length === 0);
  for (const log of state.logs) {
    const row = create('div', `log-row ${normalizeStatus(log.level)}`);
    row.append(create('time', '', formatTime(log.created_at)));
    row.append(create('span', 'level', log.level.toUpperCase()));
    row.append(create('span', 'category', log.category));
    row.append(create('span', 'message', log.message));
    container.append(row);
  }
}

function populateSettings(settings) {
  $('settingConsentText').value = settings.consentText;
  $('settingConsentVersion').value = settings.consentVersion;
  $('settingConfirmationText').value = settings.confirmationText;
  $('settingDeclinedText').value = settings.declinedText;
  $('settingUnsubscribeText').value = settings.unsubscribeText;
  $('settingAlreadyActiveText').value = settings.alreadyActiveText;
  $('settingInterval').value = settings.defaultSendIntervalMs;
  $('settingDailyLimit').value = settings.globalDailyLimit;
  $('settingMaxRetries').value = settings.maxRetries;
  $('settingFailureWindow').value = settings.failureWindow;
  $('settingFailureThreshold').value = settings.failureThresholdPercent;
  $('settingCampaignFooter').value = settings.campaignFooter;
  $('settingDisablePreview').checked = settings.disableLinkPreview;
  $('settingAutoStartBot').checked = settings.autoStartBot;
  $('settingAutoStartCampaigns').checked = settings.autoStartScheduledCampaigns;
  $('campaignInterval').value = String(settings.defaultSendIntervalMs);
}

async function copyBotLink() {
  const link = state.overview?.botLink;
  if (!link) return showToast('No bot link', 'Connect and verify the bot first.', 'error');
  await api.copyText(link);
  showToast('Copied', 'Bot subscription link copied to the clipboard.', 'success');
}

async function openBotLink() {
  const link = state.overview?.botLink;
  if (!link) return showToast('No bot link', 'Connect and verify the bot first.', 'error');
  await call(() => api.openExternal(link));
}

function debounce(fn, delay = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function bindEvents() {
  $('navigation').addEventListener('click', event => {
    const button = event.target.closest('[data-page]');
    if (button) setPage(button.dataset.page);
  });

  $('refreshButton').addEventListener('click', refreshCurrentPage);
  $('botToggleButton').addEventListener('click', async () => {
    if (state.overview?.bot?.running) await call(() => api.stopBot(), 'Bot listener stopped.');
    else await call(() => api.startBot(), 'Bot listener started.');
    await refreshOverview();
  });

  $('saveTokenButton').addEventListener('click', async () => {
    const token = $('botTokenInput').value.trim();
    if (!token) return showToast('Token required', 'Paste the complete @BotFather token.', 'error');
    await call(() => api.saveBotToken(token), 'Bot token saved and verified.');
    $('botTokenInput').value = '';
    await refreshOverview();
  });
  $('testBotButton').addEventListener('click', async () => {
    await call(() => api.testBot(), 'Bot connection verified.');
    await refreshOverview();
  });
  $('startBotButton').addEventListener('click', async () => {
    await call(() => api.startBot(), 'Bot listener started.');
    await refreshOverview();
  });
  $('stopBotButton').addEventListener('click', async () => {
    await call(() => api.stopBot(), 'Bot listener stopped.');
    await refreshOverview();
  });
  $('clearTokenButton').addEventListener('click', async () => {
    const confirmed = await confirmAction('Remove bot token?', 'The bot listener will stop. Subscriber and campaign data will not be deleted.', 'Remove token');
    if (!confirmed) return;
    await call(() => api.clearBotToken(), 'Bot token removed.');
    await refreshOverview();
  });

  ['copyBotLink', 'copyBotLinkDashboard'].forEach(id => $(id).addEventListener('click', copyBotLink));
  ['openBotLink', 'openBotLinkDashboard'].forEach(id => $(id).addEventListener('click', openBotLink));
  ['openDataFolderDashboard', 'openDataFolderSettings'].forEach(id => $(id).addEventListener('click', () => call(() => api.openDataFolder())));

  const subscriberFilter = debounce(refreshSubscribers);
  $('subscriberSearch').addEventListener('input', subscriberFilter);
  $('subscriberStatusFilter').addEventListener('change', refreshSubscribers);
  $('exportSubscribersButton').addEventListener('click', async () => {
    const result = await call(() => api.exportSubscribers());
    if (result && !result.canceled) showToast('Export complete', `${result.rows} subscriber rows saved.`, 'success');
  });
  $('subscriberTableBody').addEventListener('click', async event => {
    const button = event.target.closest('[data-action="suppress-subscriber"]');
    if (!button) return;
    const confirmed = await confirmAction(
      'Suppress subscriber?',
      'The subscriber will be opted out and all queued messages for this user will be skipped.',
      'Suppress'
    );
    if (!confirmed) return;
    await call(() => api.suppressSubscriber({ chatId: button.dataset.chatId, reason: 'Manually suppressed by operator.' }), 'Subscriber suppressed.');
    await refreshSubscribers();
    await refreshOverview();
  });

  $('campaignMessage').addEventListener('input', () => {
    $('campaignCharacterCount').textContent = $('campaignMessage').value.length;
  });
  $('clearCampaignForm').addEventListener('click', () => {
    $('campaignForm').reset();
    $('campaignCharacterCount').textContent = '0';
    if (state.overview) $('campaignInterval').value = String(state.overview.settings.defaultSendIntervalMs);
    $('campaignUnsubscribe').checked = true;
  });
  $('campaignForm').addEventListener('submit', async event => {
    event.preventDefault();
    const scheduleValue = $('campaignSchedule').value;
    const campaign = await call(() => api.createCampaign({
      name: $('campaignName').value,
      message: $('campaignMessage').value,
      scheduleAt: scheduleValue ? new Date(scheduleValue).toISOString() : null,
      sendIntervalMs: Number($('campaignInterval').value),
      campaignLimit: Number($('campaignLimit').value || 0),
      dailyLimit: Number($('campaignDailyLimit').value || 0),
      includeUnsubscribe: $('campaignUnsubscribe').checked,
    }), 'Campaign created.');
    if (campaign) {
      $('campaignForm').reset();
      $('campaignCharacterCount').textContent = '0';
      $('campaignUnsubscribe').checked = true;
      $('campaignInterval').value = String(state.overview.settings.defaultSendIntervalMs);
      await refreshCampaigns();
      await refreshOverview();
    }
  });

  $('campaignList').addEventListener('click', async event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const id = button.dataset.id;
    const action = button.dataset.action;
    if (action === 'start-campaign') {
      const confirmed = await confirmAction('Start campaign?', 'The recipient list will be created from currently active opted-in subscribers.', 'Start');
      if (confirmed) await call(() => api.startCampaign(id), 'Campaign started.');
    } else if (action === 'pause-campaign') {
      await call(() => api.pauseCampaign({ id, reason: 'Paused by operator.' }), 'Campaign paused.');
    } else if (action === 'resume-campaign') {
      const confirmed = await confirmAction('Resume campaign?', 'Remaining queued recipients will continue from the saved queue.', 'Resume');
      if (confirmed) await call(() => api.resumeCampaign(id), 'Campaign resumed.');
    } else if (action === 'cancel-campaign') {
      const confirmed = await confirmAction('Cancel campaign?', 'All unsent queued deliveries will be skipped. This cannot be undone.', 'Cancel campaign');
      if (confirmed) await call(() => api.cancelCampaign(id), 'Campaign cancelled.');
    }
    await refreshCampaigns();
    await refreshOverview();
  });

  const deliveryFilter = debounce(refreshDeliveries);
  $('deliverySearch').addEventListener('input', deliveryFilter);
  $('deliveryStatusFilter').addEventListener('change', refreshDeliveries);
  $('deliveryCampaignFilter').addEventListener('change', refreshDeliveries);
  $('exportDeliveriesButton').addEventListener('click', async () => {
    const result = await call(() => api.exportDeliveries());
    if (result && !result.canceled) showToast('Export complete', `${result.rows} delivery rows saved.`, 'success');
  });
  $('deliveryTableBody').addEventListener('click', async event => {
    const button = event.target.closest('[data-action="resolve-uncertain"]');
    if (!button) return;
    const action = button.dataset.resolution;
    let message = 'Resolve this uncertain delivery?';
    if (action === 'requeue') message = 'Requeuing may send a duplicate if Telegram had already accepted the interrupted message.';
    const confirmed = await confirmAction('Resolve uncertain delivery?', message, 'Resolve');
    if (!confirmed) return;
    await call(() => api.resolveUncertain({ id: button.dataset.id, action }), 'Uncertain delivery resolved.');
    await refreshDeliveries();
    await refreshCampaigns();
  });

  const logFilter = debounce(refreshLogs);
  $('logSearch').addEventListener('input', logFilter);
  $('logLevelFilter').addEventListener('change', refreshLogs);

  $('settingsForm').addEventListener('submit', async event => {
    event.preventDefault();
    const settings = await call(() => api.saveSettings({
      consentText: $('settingConsentText').value,
      consentVersion: $('settingConsentVersion').value,
      confirmationText: $('settingConfirmationText').value,
      declinedText: $('settingDeclinedText').value,
      unsubscribeText: $('settingUnsubscribeText').value,
      alreadyActiveText: $('settingAlreadyActiveText').value,
      campaignFooter: $('settingCampaignFooter').value,
      defaultSendIntervalMs: Number($('settingInterval').value),
      globalDailyLimit: Number($('settingDailyLimit').value),
      maxRetries: Number($('settingMaxRetries').value),
      failureWindow: Number($('settingFailureWindow').value),
      failureThresholdPercent: Number($('settingFailureThreshold').value),
      disableLinkPreview: $('settingDisablePreview').checked,
      autoStartBot: $('settingAutoStartBot').checked,
      autoStartScheduledCampaigns: $('settingAutoStartCampaigns').checked,
    }), 'Settings saved.');
    if (settings) {
      state.overview.settings = settings;
      populateSettings(settings);
      await refreshOverview();
    }
  });
  $('backupDatabaseButton').addEventListener('click', async () => {
    const result = await call(() => api.backup());
    if (result && !result.canceled) showToast('Backup complete', result.filePath, 'success');
  });

  $('confirmCancel').addEventListener('click', () => closeConfirm(false));
  $('confirmAccept').addEventListener('click', () => closeConfirm(true));
  $('confirmModal').addEventListener('click', event => {
    if (event.target === $('confirmModal')) closeConfirm(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('confirmModal').classList.contains('hidden')) closeConfirm(false);
  });

  api.onDataChanged(scheduleRefresh);
  setInterval(() => {
    if (!document.hidden) refreshCurrentPage();
  }, 5000);
}

async function initialize() {
  bindEvents();
  await refreshCurrentPage();
}

initialize().catch(error => showToast('Startup failed', error.message || String(error), 'error'));
