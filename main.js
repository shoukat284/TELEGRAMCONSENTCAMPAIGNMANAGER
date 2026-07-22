'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  safeStorage,
  clipboard,
} = require('electron');
const { AppDatabase } = require('./lib/database');
const { TokenStore } = require('./lib/token-store');
const { TelegramApi } = require('./lib/telegram-api');
const { BotService } = require('./lib/bot-service');
const { CampaignEngine } = require('./lib/campaign-engine');
const { rowsToCsv, cleanText } = require('./lib/utils');

let mainWindow = null;
let database = null;
let tokenStore = null;
let telegramApi = null;
let botService = null;
let campaignEngine = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function notifyDataChanged(kind = 'all') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:data-changed', { kind, time: new Date().toISOString() });
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#0b1220',
    title: 'Telegram Consent Campaign Manager',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: true,
    },
  });

  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function initServices() {
  const dataDir = app.getPath('userData');
  database = new AppDatabase(path.join(dataDir, 'campaign-manager.sqlite'));
  tokenStore = new TokenStore(path.join(dataDir, 'bot-token.json'), safeStorage);
  telegramApi = new TelegramApi(
    () => tokenStore.get(),
    (level, category, message, meta) => database.log(level, category, message, meta)
  );
  botService = new BotService({ database, api: telegramApi });
  campaignEngine = new CampaignEngine({ database, botService });

  botService.on('status', () => notifyDataChanged('bot'));
  campaignEngine.on('campaign', () => notifyDataChanged('campaigns'));
  campaignEngine.on('delivery', () => notifyDataChanged('deliveries'));
  campaignEngine.on('error', () => notifyDataChanged('logs'));
  campaignEngine.start();
}

function getBotLink() {
  const username = botService?.botInfo?.username || database?.getRuntime('bot_username', '');
  return username ? `https://t.me/${username}?start=campaign` : '';
}

function overview() {
  return {
    appVersion: app.getVersion(),
    dataDirectory: app.getPath('userData'),
    token: tokenStore.status(),
    bot: botService.status(),
    botLink: getBotLink(),
    settings: database.getSettings(),
    dashboard: database.dashboardSummary(),
  };
}

function registerIpcHandlers() {
  ipcMain.handle('app:get-overview', () => overview());
  ipcMain.handle('app:get-settings', () => database.getSettings());
  ipcMain.handle('app:save-settings', (_event, input) => {
    const result = database.updateSettings(input || {});
    notifyDataChanged('settings');
    return result;
  });

  ipcMain.handle('bot:save-token', async (_event, token) => {
    if (botService.running) await botService.stop();
    const status = tokenStore.save(token);
    const botInfo = await botService.testConnection();
    notifyDataChanged('bot');
    return { status, botInfo, botLink: getBotLink() };
  });

  ipcMain.handle('bot:clear-token', async () => {
    if (botService.running) await botService.stop();
    tokenStore.clear();
    botService.botInfo = null;
    database.setRuntime('bot_username', '');
    notifyDataChanged('bot');
    return tokenStore.status();
  });

  ipcMain.handle('bot:test', async () => {
    const botInfo = await botService.testConnection();
    notifyDataChanged('bot');
    return { botInfo, botLink: getBotLink() };
  });

  ipcMain.handle('bot:start', async () => {
    const result = await botService.start();
    notifyDataChanged('bot');
    return result;
  });

  ipcMain.handle('bot:stop', async () => {
    const result = await botService.stop();
    notifyDataChanged('bot');
    return result;
  });

  ipcMain.handle('subscribers:list', (_event, query) => database.listSubscribers(query || {}));
  ipcMain.handle('subscribers:suppress', (_event, { chatId, reason }) => {
    const result = database.suppressSubscriber(String(chatId), cleanText(reason, 500) || 'Manually suppressed in desktop app.');
    notifyDataChanged('subscribers');
    return result;
  });

  ipcMain.handle('campaigns:list', (_event, query) => database.listCampaigns(query || {}));
  ipcMain.handle('campaigns:create', (_event, input) => {
    const result = database.createCampaign(input || {});
    notifyDataChanged('campaigns');
    return result;
  });
  ipcMain.handle('campaigns:start', (_event, id) => {
    const result = database.queueAndStartCampaign(String(id));
    notifyDataChanged('campaigns');
    return result;
  });
  ipcMain.handle('campaigns:pause', (_event, { id, reason }) => {
    const result = database.pauseCampaign(String(id), reason || 'Paused by operator.');
    notifyDataChanged('campaigns');
    return result;
  });
  ipcMain.handle('campaigns:resume', (_event, id) => {
    const result = database.resumeCampaign(String(id));
    notifyDataChanged('campaigns');
    return result;
  });
  ipcMain.handle('campaigns:cancel', (_event, id) => {
    const result = database.cancelCampaign(String(id));
    notifyDataChanged('campaigns');
    return result;
  });

  ipcMain.handle('deliveries:list', (_event, query) => database.listDeliveries(query || {}));
  ipcMain.handle('deliveries:resolve-uncertain', (_event, { id, action }) => {
    const result = database.resolveUncertain(String(id), String(action));
    notifyDataChanged('deliveries');
    return result;
  });

  ipcMain.handle('logs:list', (_event, query) => database.getLogs(query || {}));

  ipcMain.handle('export:subscribers', async () => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export subscribers',
      defaultPath: path.join(app.getPath('documents'), 'telegram_opt_in_subscribers.csv'),
      filters: [{ name: 'CSV files', extensions: ['csv'] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    const rows = database.exportSubscribers();
    const columns = [
      'chat_id','telegram_user_id','username','first_name','last_name','language_code',
      'status','consent_source','start_parameter','consent_text_version',
      'consent_requested_at','consent_at','opted_out_at','blocked_at','invalid_at',
      'last_seen_at','created_at','updated_at','note',
    ];
    fs.writeFileSync(result.filePath, rowsToCsv(rows, columns), 'utf8');
    return { canceled: false, filePath: result.filePath, rows: rows.length };
  });

  ipcMain.handle('export:deliveries', async () => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export delivery report',
      defaultPath: path.join(app.getPath('documents'), 'telegram_campaign_deliveries.csv'),
      filters: [{ name: 'CSV files', extensions: ['csv'] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    const rows = database.exportDeliveries();
    const columns = [
      'id','campaign_id','campaign_name','chat_id','username','first_name','last_name',
      'status','attempts','telegram_message_id','last_error','created_at','updated_at','sent_at',
    ];
    fs.writeFileSync(result.filePath, rowsToCsv(rows, columns), 'utf8');
    return { canceled: false, filePath: result.filePath, rows: rows.length };
  });

  ipcMain.handle('app:backup', async () => {
    const defaultName = `telegram-campaign-backup-${new Date().toISOString().slice(0, 10)}.sqlite`;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Back up campaign database',
      defaultPath: path.join(app.getPath('documents'), defaultName),
      filters: [{ name: 'SQLite database', extensions: ['sqlite', 'db'] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    await database.backupTo(result.filePath);
    database.log('info', 'backup', `Database backup created: ${result.filePath}`);
    return { canceled: false, filePath: result.filePath };
  });

  ipcMain.handle('app:open-data-folder', async () => {
    await shell.openPath(app.getPath('userData'));
    return true;
  });

  ipcMain.handle('app:copy-text', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('app:open-external', async (_event, url) => {
    const cleanUrl = cleanText(url, 500);
    if (!/^https:\/\/(?:t\.me|telegram\.me)\//i.test(cleanUrl)) {
      throw new Error('Only Telegram HTTPS links can be opened from this action.');
    }
    await shell.openExternal(cleanUrl);
    return true;
  });
}

app.whenReady().then(async () => {
  initServices();
  registerIpcHandlers();
  createWindow();

  const settings = database.getSettings();
  if (settings.autoStartBot && tokenStore.status().hasToken) {
    try {
      await botService.start();
    } catch (error) {
      database.log('error', 'startup', `Bot auto-start failed: ${error.message || error}`);
      notifyDataChanged('bot');
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', event => {
  if (isQuitting) return;
  isQuitting = true;
  if (campaignEngine) campaignEngine.stop();
  if (botService) botService.running = false;
  try {
    database?.close();
  } catch {
    // The operating system will release the handle on process exit.
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
