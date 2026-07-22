'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const {
  nowIso,
  randomId,
  cleanText,
  clampInteger,
  clampNumber,
  safeJsonParse,
} = require('./utils');

const DEFAULT_SETTINGS = Object.freeze({
  consentText:
    'Would you like to receive our Telegram updates and occasional promotional messages? You can unsubscribe at any time.',
  consentVersion: 'v1',
  confirmationText:
    '✅ Subscription confirmed. You will now receive our Telegram updates. Use /stop or the Unsubscribe button at any time.',
  declinedText:
    'No problem. You have not been subscribed. You can use /start whenever you wish to subscribe.',
  unsubscribeText:
    'You have been unsubscribed and will not receive further campaign messages. Use /start to subscribe again.',
  alreadyActiveText:
    'You are already subscribed. Use /stop or the Unsubscribe button to stop receiving campaigns.',
  pendingText:
    'Please confirm your subscription using the buttons below.',
  campaignFooter: '',
  defaultSendIntervalMs: 1500,
  globalDailyLimit: 1000,
  defaultCampaignLimit: 0,
  maxRetries: 3,
  failureWindow: 20,
  failureThresholdPercent: 35,
  disableLinkPreview: true,
  autoStartBot: true,
  autoStartScheduledCampaigns: true,
});

const SUBSCRIBER_STATUSES = new Set([
  'pending',
  'active',
  'opted_out',
  'blocked',
  'invalid',
]);

const CAMPAIGN_STATUSES = new Set([
  'draft',
  'scheduled',
  'running',
  'paused',
  'completed',
  'cancelled',
]);

class AppDatabase {
  constructor(databasePath) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.databasePath = databasePath;
    this.db = new DatabaseSync(databasePath, {
      enableForeignKeyConstraints: true,
      timeout: 5000,
    });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
    this.migrate();
    this.seedDefaults();
    this.recoverInterruptedWork();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS runtime (
        key TEXT PRIMARY KEY,
        value_text TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS subscribers (
        chat_id TEXT PRIMARY KEY,
        telegram_user_id TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        first_name TEXT NOT NULL DEFAULT '',
        last_name TEXT NOT NULL DEFAULT '',
        language_code TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK(status IN ('pending','active','opted_out','blocked','invalid')),
        consent_source TEXT NOT NULL DEFAULT '',
        start_parameter TEXT NOT NULL DEFAULT '',
        consent_text_version TEXT NOT NULL DEFAULT '',
        consent_requested_at TEXT,
        consent_at TEXT,
        opted_out_at TEXT,
        blocked_at TEXT,
        invalid_at TEXT,
        last_seen_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT ''
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_subscribers_status
        ON subscribers(status, consent_at);
      CREATE INDEX IF NOT EXISTS idx_subscribers_username
        ON subscribers(username);

      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('draft','scheduled','running','paused','completed','cancelled')),
        schedule_at TEXT,
        send_interval_ms INTEGER NOT NULL,
        campaign_limit INTEGER NOT NULL DEFAULT 0,
        daily_limit INTEGER NOT NULL DEFAULT 0,
        include_unsubscribe INTEGER NOT NULL DEFAULT 1 CHECK(include_unsubscribe IN (0,1)),
        failure_window INTEGER NOT NULL,
        failure_threshold_percent REAL NOT NULL,
        pause_reason TEXT NOT NULL DEFAULT '',
        backoff_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        cancelled_at TEXT
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_campaigns_status_schedule
        ON campaigns(status, schedule_at);

      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        chat_id TEXT NOT NULL REFERENCES subscribers(chat_id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('queued','sending','retry','sent','failed','skipped','uncertain')),
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        telegram_message_id TEXT NOT NULL DEFAULT '',
        last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sent_at TEXT,
        UNIQUE(campaign_id, chat_id)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_deliveries_campaign_status
        ON deliveries(campaign_id, status, next_attempt_at);
      CREATE INDEX IF NOT EXISTS idx_deliveries_sent_at
        ON deliveries(sent_at);

      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        category TEXT NOT NULL,
        message TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_logs_created_at
        ON logs(created_at DESC);
    `);
  }

  seedDefaults() {
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO settings(key, value_json, updated_at)
      VALUES (?, ?, ?)
    `);
    const now = nowIso();
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      insert.run(key, JSON.stringify(value), now);
    }
    this.setRuntimeIfMissing('poll_offset', '0');
  }

  recoverInterruptedWork() {
    const now = nowIso();
    this.transaction(() => {
      const uncertain = this.db.prepare(`
        UPDATE deliveries
        SET status = 'uncertain',
            last_error = CASE
              WHEN last_error = '' THEN 'Application closed while this delivery was in progress. It was not resent automatically to prevent duplication.'
              ELSE last_error
            END,
            updated_at = ?
        WHERE status = 'sending'
      `).run(now);

      if (Number(uncertain.changes) > 0) {
        this.db.prepare(`
          UPDATE campaigns
          SET status = 'paused',
              pause_reason = 'Application restarted with uncertain deliveries. Review them before resuming to avoid duplicates.',
              updated_at = ?
          WHERE status = 'running'
        `).run(now);
      } else {
        this.db.prepare(`
          UPDATE campaigns
          SET status = 'paused',
              pause_reason = 'Application restarted. Resume the campaign when ready.',
              updated_at = ?
          WHERE status = 'running'
        `).run(now);
      }
    });
  }

  transaction(callback) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Preserve original error.
      }
      throw error;
    }
  }

  close() {
    if (this.db?.isOpen) this.db.close();
  }

  async backupTo(destinationPath) {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    return backup(this.db, destinationPath);
  }

  log(level, category, message, meta = {}) {
    const normalizedLevel = ['debug', 'info', 'warn', 'error'].includes(level)
      ? level
      : 'info';
    this.db.prepare(`
      INSERT INTO logs(level, category, message, meta_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      normalizedLevel,
      cleanText(category, 100),
      cleanText(message, 2000),
      JSON.stringify(meta ?? {}),
      nowIso()
    );

    // Keep the database compact while preserving useful recent history.
    this.db.prepare(`
      DELETE FROM logs
      WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT 5000)
    `).run();
  }

  getLogs({ limit = 300, level = '', search = '' } = {}) {
    limit = clampInteger(limit, 1, 1000, 300);
    const clauses = [];
    const params = [];
    if (level && ['debug', 'info', 'warn', 'error'].includes(level)) {
      clauses.push('level = ?');
      params.push(level);
    }
    if (search) {
      clauses.push('(message LIKE ? OR category LIKE ?)');
      const pattern = `%${cleanText(search, 200)}%`;
      params.push(pattern, pattern);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`
      SELECT id, level, category, message, meta_json, created_at
      FROM logs
      ${where}
      ORDER BY id DESC
      LIMIT ?
    `).all(...params, limit);
    return rows.map(row => ({
      ...row,
      meta: safeJsonParse(row.meta_json, {}),
      meta_json: undefined,
    }));
  }

  getSettings() {
    const rows = this.db.prepare('SELECT key, value_json FROM settings').all();
    const result = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      result[row.key] = safeJsonParse(row.value_json, result[row.key]);
    }
    return result;
  }

  updateSettings(input) {
    const current = this.getSettings();
    const next = {
      consentText: cleanText(input.consentText ?? current.consentText, 3500),
      consentVersion: cleanText(input.consentVersion ?? current.consentVersion, 32) || 'v1',
      confirmationText: cleanText(input.confirmationText ?? current.confirmationText, 3500),
      declinedText: cleanText(input.declinedText ?? current.declinedText, 3500),
      unsubscribeText: cleanText(input.unsubscribeText ?? current.unsubscribeText, 3500),
      alreadyActiveText: cleanText(input.alreadyActiveText ?? current.alreadyActiveText, 3500),
      pendingText: cleanText(input.pendingText ?? current.pendingText, 3500),
      campaignFooter: cleanText(input.campaignFooter ?? current.campaignFooter, 1000),
      defaultSendIntervalMs: clampInteger(
        input.defaultSendIntervalMs,
        1000,
        60_000,
        current.defaultSendIntervalMs
      ),
      globalDailyLimit: clampInteger(
        input.globalDailyLimit,
        1,
        1_000_000,
        current.globalDailyLimit
      ),
      defaultCampaignLimit: clampInteger(
        input.defaultCampaignLimit,
        0,
        1_000_000,
        current.defaultCampaignLimit
      ),
      maxRetries: clampInteger(input.maxRetries, 0, 10, current.maxRetries),
      failureWindow: clampInteger(input.failureWindow, 5, 200, current.failureWindow),
      failureThresholdPercent: clampNumber(
        input.failureThresholdPercent,
        5,
        100,
        current.failureThresholdPercent
      ),
      disableLinkPreview: Boolean(input.disableLinkPreview ?? current.disableLinkPreview),
      autoStartBot: Boolean(input.autoStartBot ?? current.autoStartBot),
      autoStartScheduledCampaigns: Boolean(
        input.autoStartScheduledCampaigns ?? current.autoStartScheduledCampaigns
      ),
    };

    for (const required of ['consentText', 'confirmationText', 'unsubscribeText']) {
      if (!next[required]) throw new Error(`${required} cannot be empty.`);
    }

    const upsert = this.db.prepare(`
      INSERT INTO settings(key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `);
    const now = nowIso();
    this.transaction(() => {
      for (const [key, value] of Object.entries(next)) {
        upsert.run(key, JSON.stringify(value), now);
      }
    });
    this.log('info', 'settings', 'Application settings updated.');
    return next;
  }

  getRuntime(key, fallback = '') {
    return this.db.prepare('SELECT value_text FROM runtime WHERE key = ?').get(key)?.value_text ?? fallback;
  }

  setRuntime(key, value) {
    this.db.prepare(`
      INSERT INTO runtime(key, value_text, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_text = excluded.value_text,
        updated_at = excluded.updated_at
    `).run(cleanText(key, 100), String(value), nowIso());
  }

  setRuntimeIfMissing(key, value) {
    this.db.prepare(`
      INSERT OR IGNORE INTO runtime(key, value_text, updated_at)
      VALUES (?, ?, ?)
    `).run(key, String(value), nowIso());
  }

  upsertSubscriberFromStart(user, chatId, source, startParameter) {
    const now = nowIso();
    const existing = this.getSubscriber(String(chatId));
    const nextStatus = existing?.status === 'active' ? 'active' : 'pending';
    this.db.prepare(`
      INSERT INTO subscribers(
        chat_id, telegram_user_id, username, first_name, last_name, language_code,
        status, consent_source, start_parameter, consent_text_version,
        consent_requested_at, consent_at, opted_out_at, blocked_at, invalid_at,
        last_seen_at, created_at, updated_at, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, NULL, NULL, NULL, NULL, ?, ?, ?, '')
      ON CONFLICT(chat_id) DO UPDATE SET
        telegram_user_id = excluded.telegram_user_id,
        username = excluded.username,
        first_name = excluded.first_name,
        last_name = excluded.last_name,
        language_code = excluded.language_code,
        status = CASE WHEN subscribers.status = 'active' THEN 'active' ELSE 'pending' END,
        consent_source = excluded.consent_source,
        start_parameter = excluded.start_parameter,
        consent_requested_at = excluded.consent_requested_at,
        last_seen_at = excluded.last_seen_at,
        updated_at = excluded.updated_at
    `).run(
      String(chatId),
      String(user.id),
      cleanText(user.username, 100),
      cleanText(user.first_name, 200),
      cleanText(user.last_name, 200),
      cleanText(user.language_code, 20),
      nextStatus,
      cleanText(source, 100),
      cleanText(startParameter, 64),
      now,
      now,
      now,
      now
    );
    return this.getSubscriber(String(chatId));
  }

  touchSubscriber(user, chatId) {
    const existing = this.getSubscriber(String(chatId));
    if (!existing) return null;
    const now = nowIso();
    this.db.prepare(`
      UPDATE subscribers
      SET telegram_user_id = ?, username = ?, first_name = ?, last_name = ?,
          language_code = ?, last_seen_at = ?, updated_at = ?
      WHERE chat_id = ?
    `).run(
      String(user.id),
      cleanText(user.username, 100),
      cleanText(user.first_name, 200),
      cleanText(user.last_name, 200),
      cleanText(user.language_code, 20),
      now,
      now,
      String(chatId)
    );
    return this.getSubscriber(String(chatId));
  }

  activateSubscriber(chatId, consentVersion) {
    const now = nowIso();
    const result = this.db.prepare(`
      UPDATE subscribers
      SET status = 'active',
          consent_text_version = ?,
          consent_at = ?,
          opted_out_at = NULL,
          blocked_at = NULL,
          invalid_at = NULL,
          updated_at = ?
      WHERE chat_id = ?
    `).run(cleanText(consentVersion, 32), now, now, String(chatId));
    if (Number(result.changes) === 0) throw new Error('Subscriber record was not found. Use /start first.');
    this.log('info', 'consent', `Subscriber ${chatId} opted in.`, { chatId: String(chatId) });
    return this.getSubscriber(String(chatId));
  }

  optOutSubscriber(chatId, reason = 'user_request') {
    const now = nowIso();
    return this.transaction(() => {
      const result = this.db.prepare(`
        UPDATE subscribers
        SET status = 'opted_out', opted_out_at = ?, updated_at = ?, note = ?
        WHERE chat_id = ?
      `).run(now, now, cleanText(reason, 500), String(chatId));

      this.db.prepare(`
        UPDATE deliveries
        SET status = 'skipped',
            last_error = 'Subscriber opted out before delivery.',
            updated_at = ?
        WHERE chat_id = ? AND status IN ('queued','retry')
      `).run(now, String(chatId));

      if (Number(result.changes) > 0) {
        this.log('info', 'consent', `Subscriber ${chatId} opted out.`, {
          chatId: String(chatId),
          reason,
        });
      }
      return this.getSubscriber(String(chatId));
    });
  }

  markSubscriberBlocked(chatId, reason) {
    const now = nowIso();
    this.transaction(() => {
      this.db.prepare(`
        UPDATE subscribers
        SET status = 'blocked', blocked_at = ?, updated_at = ?, note = ?
        WHERE chat_id = ?
      `).run(now, now, cleanText(reason, 500), String(chatId));
      this.db.prepare(`
        UPDATE deliveries
        SET status = 'skipped', last_error = 'Bot is blocked by subscriber.', updated_at = ?
        WHERE chat_id = ? AND status IN ('queued','retry')
      `).run(now, String(chatId));
    });
  }

  markSubscriberInvalid(chatId, reason) {
    const now = nowIso();
    this.transaction(() => {
      this.db.prepare(`
        UPDATE subscribers
        SET status = 'invalid', invalid_at = ?, updated_at = ?, note = ?
        WHERE chat_id = ?
      `).run(now, now, cleanText(reason, 500), String(chatId));
      this.db.prepare(`
        UPDATE deliveries
        SET status = 'skipped', last_error = 'Subscriber chat is invalid.', updated_at = ?
        WHERE chat_id = ? AND status IN ('queued','retry')
      `).run(now, String(chatId));
    });
  }

  suppressSubscriber(chatId, reason = 'manually_suppressed') {
    return this.optOutSubscriber(chatId, reason);
  }

  getSubscriber(chatId) {
    return this.db.prepare('SELECT * FROM subscribers WHERE chat_id = ?').get(String(chatId));
  }

  listSubscribers({ status = '', search = '', limit = 500, offset = 0 } = {}) {
    limit = clampInteger(limit, 1, 2000, 500);
    offset = clampInteger(offset, 0, 10_000_000, 0);
    const clauses = [];
    const params = [];
    if (SUBSCRIBER_STATUSES.has(status)) {
      clauses.push('status = ?');
      params.push(status);
    }
    if (search) {
      const pattern = `%${cleanText(search, 200)}%`;
      clauses.push(`(
        chat_id LIKE ? OR telegram_user_id LIKE ? OR username LIKE ? OR
        first_name LIKE ? OR last_name LIKE ?
      )`);
      params.push(pattern, pattern, pattern, pattern, pattern);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT * FROM subscribers
      ${where}
      ORDER BY COALESCE(consent_at, created_at) DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);
  }

  subscriberCounts() {
    const rows = this.db.prepare(`
      SELECT status, COUNT(*) AS count
      FROM subscribers
      GROUP BY status
    `).all();
    const counts = { total: 0, pending: 0, active: 0, opted_out: 0, blocked: 0, invalid: 0 };
    for (const row of rows) {
      counts[row.status] = Number(row.count);
      counts.total += Number(row.count);
    }
    return counts;
  }

  createCampaign(input) {
    const settings = this.getSettings();
    const id = randomId('cmp_');
    const name = cleanText(input.name, 200);
    const message = cleanText(input.message, 4000);
    if (!name) throw new Error('Campaign name is required.');
    if (!message) throw new Error('Campaign message is required.');
    if (message.length > 4000) throw new Error('Campaign message must be 4,000 characters or fewer.');

    const scheduleAt = input.scheduleAt ? new Date(input.scheduleAt).toISOString() : null;
    const status = scheduleAt && new Date(scheduleAt).getTime() > Date.now() ? 'scheduled' : 'draft';
    const now = nowIso();

    this.db.prepare(`
      INSERT INTO campaigns(
        id, name, message, status, schedule_at, send_interval_ms,
        campaign_limit, daily_limit, include_unsubscribe,
        failure_window, failure_threshold_percent, pause_reason,
        backoff_until, created_at, updated_at, started_at, completed_at, cancelled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?, NULL, NULL, NULL)
    `).run(
      id,
      name,
      message,
      status,
      scheduleAt,
      clampInteger(input.sendIntervalMs, 1000, 60_000, settings.defaultSendIntervalMs),
      clampInteger(input.campaignLimit, 0, 1_000_000, settings.defaultCampaignLimit),
      clampInteger(input.dailyLimit, 0, 1_000_000, 0),
      input.includeUnsubscribe === false ? 0 : 1,
      clampInteger(input.failureWindow, 5, 200, settings.failureWindow),
      clampNumber(
        input.failureThresholdPercent,
        5,
        100,
        settings.failureThresholdPercent
      ),
      now,
      now
    );
    this.log('info', 'campaign', `Campaign created: ${name}`, { campaignId: id, status });
    return this.getCampaign(id);
  }

  getCampaign(id) {
    return this.db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id) AS recipient_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status = 'sent') AS sent_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status = 'failed') AS failed_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status = 'skipped') AS skipped_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status = 'uncertain') AS uncertain_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status IN ('queued','retry','sending')) AS pending_count
      FROM campaigns c
      WHERE c.id = ?
    `).get(id);
  }

  listCampaigns({ limit = 200 } = {}) {
    limit = clampInteger(limit, 1, 1000, 200);
    return this.db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id) AS recipient_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status = 'sent') AS sent_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status = 'failed') AS failed_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status = 'skipped') AS skipped_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status = 'uncertain') AS uncertain_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.campaign_id = c.id AND d.status IN ('queued','retry','sending')) AS pending_count
      FROM campaigns c
      ORDER BY c.created_at DESC
      LIMIT ?
    `).all(limit);
  }

  campaignCounts() {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS count FROM campaigns GROUP BY status').all();
    const result = { total: 0, draft: 0, scheduled: 0, running: 0, paused: 0, completed: 0, cancelled: 0 };
    for (const row of rows) {
      result[row.status] = Number(row.count);
      result.total += Number(row.count);
    }
    return result;
  }

  queueAndStartCampaign(id) {
    const campaign = this.getCampaign(id);
    if (!campaign) throw new Error('Campaign was not found.');
    if (['completed', 'cancelled'].includes(campaign.status)) {
      throw new Error(`A ${campaign.status} campaign cannot be started.`);
    }
    const now = nowIso();
    return this.transaction(() => {
      const activeCount = Number(
        this.db.prepare(`SELECT COUNT(*) AS count FROM subscribers WHERE status = 'active'`).get().count
      );
      if (activeCount === 0) throw new Error('There are no active opted-in subscribers.');

      const limitClause = campaign.campaign_limit > 0 ? 'LIMIT ?' : '';
      const selectSql = `
        SELECT chat_id
        FROM subscribers
        WHERE status = 'active'
        ORDER BY consent_at ASC, created_at ASC
        ${limitClause}
      `;
      const subscribers = campaign.campaign_limit > 0
        ? this.db.prepare(selectSql).all(campaign.campaign_limit)
        : this.db.prepare(selectSql).all();

      const insertDelivery = this.db.prepare(`
        INSERT OR IGNORE INTO deliveries(
          id, campaign_id, chat_id, status, attempts, next_attempt_at,
          telegram_message_id, last_error, created_at, updated_at, sent_at
        ) VALUES (?, ?, ?, 'queued', 0, NULL, '', '', ?, ?, NULL)
      `);
      for (const subscriber of subscribers) {
        insertDelivery.run(randomId('del_'), id, subscriber.chat_id, now, now);
      }

      this.db.prepare(`
        UPDATE campaigns
        SET status = 'running',
            pause_reason = '',
            backoff_until = NULL,
            started_at = COALESCE(started_at, ?),
            updated_at = ?
        WHERE id = ?
      `).run(now, now, id);

      this.log('info', 'campaign', `Campaign started: ${campaign.name}`, {
        campaignId: id,
        recipientsQueued: subscribers.length,
      });
      return this.getCampaign(id);
    });
  }

  pauseCampaign(id, reason = 'Paused by operator.') {
    const now = nowIso();
    const result = this.db.prepare(`
      UPDATE campaigns
      SET status = 'paused', pause_reason = ?, updated_at = ?
      WHERE id = ? AND status IN ('running','scheduled')
    `).run(cleanText(reason, 1000), now, id);
    if (Number(result.changes) === 0) throw new Error('Campaign is not running or scheduled.');
    this.log('warn', 'campaign', `Campaign paused: ${id}`, { reason });
    return this.getCampaign(id);
  }

  resumeCampaign(id) {
    const campaign = this.getCampaign(id);
    if (!campaign) throw new Error('Campaign was not found.');
    if (campaign.status !== 'paused') throw new Error('Only a paused campaign can be resumed.');
    const now = nowIso();
    this.db.prepare(`
      UPDATE campaigns
      SET status = 'running', pause_reason = '', backoff_until = NULL, updated_at = ?
      WHERE id = ?
    `).run(now, id);
    this.log('info', 'campaign', `Campaign resumed: ${campaign.name}`, { campaignId: id });
    return this.getCampaign(id);
  }

  cancelCampaign(id) {
    const campaign = this.getCampaign(id);
    if (!campaign) throw new Error('Campaign was not found.');
    if (campaign.status === 'completed') throw new Error('A completed campaign cannot be cancelled.');
    const now = nowIso();
    this.transaction(() => {
      this.db.prepare(`
        UPDATE campaigns
        SET status = 'cancelled', cancelled_at = ?, updated_at = ?, pause_reason = 'Cancelled by operator.'
        WHERE id = ?
      `).run(now, now, id);
      this.db.prepare(`
        UPDATE deliveries
        SET status = 'skipped', last_error = 'Campaign cancelled before delivery.', updated_at = ?
        WHERE campaign_id = ? AND status IN ('queued','retry')
      `).run(now, id);
    });
    this.log('warn', 'campaign', `Campaign cancelled: ${campaign.name}`, { campaignId: id });
    return this.getCampaign(id);
  }

  dueScheduledCampaigns() {
    return this.db.prepare(`
      SELECT * FROM campaigns
      WHERE status = 'scheduled' AND schedule_at IS NOT NULL AND schedule_at <= ?
      ORDER BY schedule_at ASC
    `).all(nowIso());
  }

  getNextDelivery() {
    const now = nowIso();
    return this.db.prepare(`
      SELECT
        d.*,
        c.name AS campaign_name,
        c.message AS campaign_message,
        c.send_interval_ms,
        c.daily_limit,
        c.include_unsubscribe,
        c.failure_window,
        c.failure_threshold_percent,
        c.backoff_until,
        s.status AS subscriber_status
      FROM deliveries d
      JOIN campaigns c ON c.id = d.campaign_id
      JOIN subscribers s ON s.chat_id = d.chat_id
      WHERE c.status = 'running'
        AND s.status = 'active'
        AND d.status IN ('queued','retry')
        AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?)
        AND (c.backoff_until IS NULL OR c.backoff_until <= ?)
      ORDER BY COALESCE(d.next_attempt_at, d.created_at) ASC, d.created_at ASC
      LIMIT 1
    `).get(now, now);
  }

  markDeliverySending(deliveryId) {
    const now = nowIso();
    const result = this.db.prepare(`
      UPDATE deliveries
      SET status = 'sending', attempts = attempts + 1, updated_at = ?
      WHERE id = ? AND status IN ('queued','retry')
    `).run(now, deliveryId);
    return Number(result.changes) === 1;
  }

  markDeliverySent(deliveryId, telegramMessageId) {
    const now = nowIso();
    this.db.prepare(`
      UPDATE deliveries
      SET status = 'sent', telegram_message_id = ?, last_error = '',
          next_attempt_at = NULL, sent_at = ?, updated_at = ?
      WHERE id = ? AND status = 'sending'
    `).run(String(telegramMessageId ?? ''), now, now, deliveryId);
  }

  markDeliveryRetry(deliveryId, nextAttemptAt, errorMessage) {
    this.db.prepare(`
      UPDATE deliveries
      SET status = 'retry', next_attempt_at = ?, last_error = ?, updated_at = ?
      WHERE id = ? AND status = 'sending'
    `).run(nextAttemptAt, cleanText(errorMessage, 1000), nowIso(), deliveryId);
  }

  markDeliveryFailed(deliveryId, errorMessage) {
    this.db.prepare(`
      UPDATE deliveries
      SET status = 'failed', next_attempt_at = NULL, last_error = ?, updated_at = ?
      WHERE id = ? AND status = 'sending'
    `).run(cleanText(errorMessage, 1000), nowIso(), deliveryId);
  }

  setCampaignBackoff(campaignId, untilIso, reason) {
    this.db.prepare(`
      UPDATE campaigns
      SET backoff_until = ?, pause_reason = ?, updated_at = ?
      WHERE id = ?
    `).run(untilIso, cleanText(reason, 1000), nowIso(), campaignId);
  }

  clearCampaignBackoff(campaignId) {
    this.db.prepare(`
      UPDATE campaigns
      SET backoff_until = NULL,
          pause_reason = CASE WHEN status = 'running' THEN '' ELSE pause_reason END,
          updated_at = ?
      WHERE id = ?
    `).run(nowIso(), campaignId);
  }

  sentTodayGlobal() {
    return Number(this.db.prepare(`
      SELECT COUNT(*) AS count
      FROM deliveries
      WHERE status = 'sent'
        AND date(sent_at, 'localtime') = date('now', 'localtime')
    `).get().count);
  }

  sentTodayForCampaign(campaignId) {
    return Number(this.db.prepare(`
      SELECT COUNT(*) AS count
      FROM deliveries
      WHERE campaign_id = ? AND status = 'sent'
        AND date(sent_at, 'localtime') = date('now', 'localtime')
    `).get(campaignId).count);
  }

  recentCampaignOutcomes(campaignId, windowSize) {
    return this.db.prepare(`
      SELECT status
      FROM deliveries
      WHERE campaign_id = ? AND status IN ('sent','failed')
      ORDER BY updated_at DESC
      LIMIT ?
    `).all(campaignId, clampInteger(windowSize, 5, 200, 20));
  }

  completeCampaignIfFinished(campaignId) {
    const campaign = this.getCampaign(campaignId);
    if (!campaign || campaign.status !== 'running') return campaign;
    if (Number(campaign.pending_count) > 0) return campaign;
    const now = nowIso();
    this.db.prepare(`
      UPDATE campaigns
      SET status = 'completed', completed_at = ?, updated_at = ?, pause_reason = ''
      WHERE id = ? AND status = 'running'
    `).run(now, now, campaignId);
    const completed = this.getCampaign(campaignId);
    this.log('info', 'campaign', `Campaign completed: ${completed.name}`, {
      campaignId,
      sent: completed.sent_count,
      failed: completed.failed_count,
      skipped: completed.skipped_count,
      uncertain: completed.uncertain_count,
    });
    return completed;
  }

  listDeliveries({ campaignId = '', status = '', search = '', limit = 500 } = {}) {
    limit = clampInteger(limit, 1, 2000, 500);
    const clauses = [];
    const params = [];
    if (campaignId) {
      clauses.push('d.campaign_id = ?');
      params.push(campaignId);
    }
    const validStatuses = new Set(['queued','sending','retry','sent','failed','skipped','uncertain']);
    if (validStatuses.has(status)) {
      clauses.push('d.status = ?');
      params.push(status);
    }
    if (search) {
      const pattern = `%${cleanText(search, 200)}%`;
      clauses.push(`(
        d.chat_id LIKE ? OR s.username LIKE ? OR s.first_name LIKE ? OR
        s.last_name LIKE ? OR c.name LIKE ? OR d.last_error LIKE ?
      )`);
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT d.*, c.name AS campaign_name, s.username, s.first_name, s.last_name
      FROM deliveries d
      JOIN campaigns c ON c.id = d.campaign_id
      JOIN subscribers s ON s.chat_id = d.chat_id
      ${where}
      ORDER BY d.updated_at DESC
      LIMIT ?
    `).all(...params, limit);
  }

  resolveUncertain(deliveryId, action) {
    const delivery = this.db.prepare('SELECT * FROM deliveries WHERE id = ?').get(deliveryId);
    if (!delivery) throw new Error('Delivery was not found.');
    if (delivery.status !== 'uncertain') throw new Error('Only uncertain deliveries can be resolved.');
    const now = nowIso();
    if (action === 'mark_sent') {
      this.db.prepare(`
        UPDATE deliveries SET status = 'sent', sent_at = ?, updated_at = ?,
          last_error = 'Manually marked sent after an interrupted delivery.'
        WHERE id = ?
      `).run(now, now, deliveryId);
    } else if (action === 'requeue') {
      this.db.prepare(`
        UPDATE deliveries SET status = 'queued', next_attempt_at = NULL, updated_at = ?,
          last_error = 'Manually requeued; operator accepted possible duplicate risk.'
        WHERE id = ?
      `).run(now, deliveryId);
    } else if (action === 'mark_failed') {
      this.db.prepare(`
        UPDATE deliveries SET status = 'failed', updated_at = ?,
          last_error = 'Manually marked failed after an interrupted delivery.'
        WHERE id = ?
      `).run(now, deliveryId);
    } else {
      throw new Error('Unknown uncertain-delivery action.');
    }
    this.log('warn', 'delivery', `Uncertain delivery resolved: ${action}`, { deliveryId });
    return this.db.prepare('SELECT * FROM deliveries WHERE id = ?').get(deliveryId);
  }

  dashboardSummary() {
    return {
      subscribers: this.subscriberCounts(),
      campaigns: this.campaignCounts(),
      sentToday: this.sentTodayGlobal(),
      recentLogs: this.getLogs({ limit: 20 }),
    };
  }

  exportSubscribers() {
    return this.db.prepare(`
      SELECT chat_id, telegram_user_id, username, first_name, last_name,
             language_code, status, consent_source, start_parameter,
             consent_text_version, consent_requested_at, consent_at,
             opted_out_at, blocked_at, invalid_at, last_seen_at,
             created_at, updated_at, note
      FROM subscribers
      ORDER BY created_at ASC
    `).all();
  }

  exportDeliveries() {
    return this.db.prepare(`
      SELECT d.id, d.campaign_id, c.name AS campaign_name, d.chat_id,
             s.username, s.first_name, s.last_name, d.status, d.attempts,
             d.telegram_message_id, d.last_error, d.created_at, d.updated_at,
             d.sent_at
      FROM deliveries d
      JOIN campaigns c ON c.id = d.campaign_id
      JOIN subscribers s ON s.chat_id = d.chat_id
      ORDER BY d.created_at ASC
    `).all();
  }
}

module.exports = {
  AppDatabase,
  DEFAULT_SETTINGS,
  SUBSCRIBER_STATUSES,
  CAMPAIGN_STATUSES,
};
