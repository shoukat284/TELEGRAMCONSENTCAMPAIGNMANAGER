'use strict';

const { nowIso, cleanText, clampInteger } = require('./utils');

const PROSPECT_STATUSES = new Set(['unmatched', 'started', 'subscribed', 'suppressed']);

function prospectKey(row) {
  const userId = cleanText(row.telegramUserId, 100);
  const username = cleanText(row.username, 100).replace(/^@/, '').toLowerCase();
  if (userId) return `id:${userId}`;
  if (username) return `username:${username}`;
  return '';
}

function installDatabaseExtensions(database) {
  if (database.__v11ExtensionsInstalled) return database;
  database.__v11ExtensionsInstalled = true;

  database.db.exec(`
    CREATE TABLE IF NOT EXISTS prospects (
      prospect_key TEXT PRIMARY KEY,
      telegram_user_id TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      first_name TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL DEFAULT '',
      phone_if_visible TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      target_title TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('unmatched','started','subscribed','suppressed')),
      matched_chat_id TEXT NOT NULL DEFAULT '',
      imported_at TEXT NOT NULL,
      started_at TEXT,
      subscribed_at TEXT,
      updated_at TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_prospects_status ON prospects(status, imported_at);
    CREATE INDEX IF NOT EXISTS idx_prospects_user_id ON prospects(telegram_user_id);
    CREATE INDEX IF NOT EXISTS idx_prospects_username ON prospects(username);
  `);

  database.importProspects = function importProspects(rows, source = 'telegram_exporter') {
    const summary = { total: rows.length, imported: 0, updated: 0, rejected: 0, rejectedRows: [] };
    const now = nowIso();
    const select = this.db.prepare('SELECT status FROM prospects WHERE prospect_key = ?');
    const upsert = this.db.prepare(`
      INSERT INTO prospects(
        prospect_key, telegram_user_id, username, first_name, last_name,
        phone_if_visible, source, target_title, target_id, status,
        matched_chat_id, imported_at, started_at, subscribed_at, updated_at, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', '', ?, NULL, NULL, ?, '')
      ON CONFLICT(prospect_key) DO UPDATE SET
        telegram_user_id = CASE WHEN excluded.telegram_user_id <> '' THEN excluded.telegram_user_id ELSE prospects.telegram_user_id END,
        username = CASE WHEN excluded.username <> '' THEN excluded.username ELSE prospects.username END,
        first_name = CASE WHEN excluded.first_name <> '' THEN excluded.first_name ELSE prospects.first_name END,
        last_name = CASE WHEN excluded.last_name <> '' THEN excluded.last_name ELSE prospects.last_name END,
        phone_if_visible = CASE WHEN excluded.phone_if_visible <> '' THEN excluded.phone_if_visible ELSE prospects.phone_if_visible END,
        source = excluded.source,
        target_title = CASE WHEN excluded.target_title <> '' THEN excluded.target_title ELSE prospects.target_title END,
        target_id = CASE WHEN excluded.target_id <> '' THEN excluded.target_id ELSE prospects.target_id END,
        updated_at = excluded.updated_at
    `);

    this.transaction(() => {
      for (const row of rows) {
        const key = prospectKey(row);
        if (!key) {
          summary.rejected += 1;
          summary.rejectedRows.push({ rowNumber: row.rowNumber, reason: 'Missing Telegram user ID and username.' });
          continue;
        }
        const existed = Boolean(select.get(key));
        upsert.run(
          key,
          cleanText(row.telegramUserId, 100),
          cleanText(row.username, 100).replace(/^@/, '').toLowerCase(),
          cleanText(row.firstName, 200),
          cleanText(row.lastName, 200),
          cleanText(row.phoneIfVisible, 40),
          cleanText(source, 100) || 'telegram_exporter',
          cleanText(row.targetTitle, 300),
          cleanText(row.targetId, 100),
          now,
          now
        );
        if (existed) summary.updated += 1;
        else summary.imported += 1;
      }
    });
    this.log('info', 'prospect-import', 'Telegram exporter prospects imported.', summary);
    return summary;
  };

  database.importVerifiedSubscribers = function importVerifiedSubscribers(rows) {
    const summary = { total: rows.length, imported: 0, updated: 0, rejected: 0, suppressedSkipped: 0, rejectedRows: [] };
    const now = nowIso();
    const find = this.db.prepare('SELECT status FROM subscribers WHERE chat_id = ?');
    const insert = this.db.prepare(`
      INSERT INTO subscribers(
        chat_id, telegram_user_id, username, first_name, last_name, language_code,
        status, consent_source, start_parameter, consent_text_version,
        consent_requested_at, consent_at, opted_out_at, blocked_at, invalid_at,
        last_seen_at, created_at, updated_at, note
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)
      ON CONFLICT(chat_id) DO UPDATE SET
        telegram_user_id = excluded.telegram_user_id,
        username = excluded.username,
        first_name = excluded.first_name,
        last_name = excluded.last_name,
        language_code = excluded.language_code,
        status = 'active',
        consent_source = excluded.consent_source,
        start_parameter = excluded.start_parameter,
        consent_text_version = excluded.consent_text_version,
        consent_requested_at = excluded.consent_requested_at,
        consent_at = excluded.consent_at,
        last_seen_at = excluded.last_seen_at,
        updated_at = excluded.updated_at,
        note = excluded.note
    `);

    this.transaction(() => {
      for (const row of rows) {
        const errors = [];
        if (!/^-?\d+$/.test(row.chatId || '')) errors.push('valid chat_id');
        if (!/^\d+$/.test(row.telegramUserId || '')) errors.push('valid telegram_user_id');
        if (row.status !== 'active') errors.push('status=active');
        if (!row.consentAt) errors.push('consent_at');
        if (!row.consentTextVersion) errors.push('consent_text_version');
        if (errors.length) {
          summary.rejected += 1;
          summary.rejectedRows.push({ rowNumber: row.rowNumber, reason: `Missing or invalid ${errors.join(', ')}.` });
          continue;
        }
        const existing = find.get(String(row.chatId));
        if (existing && ['opted_out', 'blocked', 'invalid'].includes(existing.status)) {
          summary.suppressedSkipped += 1;
          continue;
        }
        insert.run(
          String(row.chatId), String(row.telegramUserId), cleanText(row.username, 100),
          cleanText(row.firstName, 200), cleanText(row.lastName, 200), cleanText(row.languageCode, 20),
          cleanText(row.consentSource, 100) || 'verified_import', cleanText(row.startParameter, 64),
          cleanText(row.consentTextVersion, 32), row.consentRequestedAt || row.consentAt,
          row.consentAt, row.lastSeenAt || now, row.createdAt || now, now,
          cleanText(row.note, 500) || 'Imported with verified consent evidence.'
        );
        if (existing) summary.updated += 1;
        else summary.imported += 1;
      }
    });
    this.log('info', 'subscriber-import', 'Verified subscribers imported.', summary);
    return summary;
  };

  database.markProspectStarted = function markProspectStarted(user, chatId) {
    const userId = cleanText(user?.id, 100);
    const username = cleanText(user?.username, 100).replace(/^@/, '').toLowerCase();
    if (!userId && !username) return 0;
    const now = nowIso();
    const result = this.db.prepare(`
      UPDATE prospects
      SET status = CASE WHEN status = 'unmatched' THEN 'started' ELSE status END,
          matched_chat_id = ?, started_at = COALESCE(started_at, ?), updated_at = ?
      WHERE status <> 'suppressed'
        AND ((telegram_user_id <> '' AND telegram_user_id = ?)
          OR (username <> '' AND lower(username) = ?))
    `).run(String(chatId), now, now, userId, username);
    return Number(result.changes);
  };

  database.markProspectSubscribed = function markProspectSubscribed(chatId) {
    const now = nowIso();
    return Number(this.db.prepare(`
      UPDATE prospects SET status = 'subscribed', subscribed_at = COALESCE(subscribed_at, ?), updated_at = ?
      WHERE matched_chat_id = ? AND status <> 'suppressed'
    `).run(now, now, String(chatId)).changes);
  };

  database.suppressMatchedProspects = function suppressMatchedProspects(chatId, reason) {
    return Number(this.db.prepare(`
      UPDATE prospects SET status = 'suppressed', updated_at = ?, note = ?
      WHERE matched_chat_id = ? AND status <> 'subscribed'
    `).run(nowIso(), cleanText(reason, 500), String(chatId)).changes);
  };

  database.listProspects = function listProspects({ status = '', search = '', limit = 500, offset = 0 } = {}) {
    limit = clampInteger(limit, 1, 2000, 500);
    offset = clampInteger(offset, 0, 10_000_000, 0);
    const clauses = [];
    const params = [];
    if (PROSPECT_STATUSES.has(status)) { clauses.push('status = ?'); params.push(status); }
    if (search) {
      const pattern = `%${cleanText(search, 200)}%`;
      clauses.push('(telegram_user_id LIKE ? OR username LIKE ? OR first_name LIKE ? OR last_name LIKE ? OR target_title LIKE ?)');
      params.push(pattern, pattern, pattern, pattern, pattern);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM prospects ${where} ORDER BY imported_at DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  };

  database.prospectCounts = function prospectCounts() {
    const counts = { total: 0, unmatched: 0, started: 0, subscribed: 0, suppressed: 0 };
    for (const row of this.db.prepare('SELECT status, COUNT(*) AS count FROM prospects GROUP BY status').all()) {
      counts[row.status] = Number(row.count);
      counts.total += Number(row.count);
    }
    return counts;
  };

  database.exportProspects = function exportProspects() {
    return this.db.prepare(`
      SELECT prospect_key, telegram_user_id, username, first_name, last_name,
             phone_if_visible, source, target_title, target_id, status,
             matched_chat_id, imported_at, started_at, subscribed_at, updated_at, note
      FROM prospects ORDER BY imported_at ASC
    `).all();
  };

  database.pauseCampaignUntil = function pauseCampaignUntil(id, reason, untilIso) {
    const result = this.db.prepare(`
      UPDATE campaigns SET status = 'paused', pause_reason = ?, backoff_until = ?, updated_at = ?
      WHERE id = ? AND status = 'running'
    `).run(cleanText(reason, 1000), untilIso, nowIso(), id);
    if (Number(result.changes) === 0) throw new Error('Campaign is not running.');
    this.log('warn', 'campaign', `Campaign paused until ${untilIso}: ${id}`, { reason });
    return this.getCampaign(id);
  };

  database.resumeDueLimitPausedCampaigns = function resumeDueLimitPausedCampaigns() {
    const due = this.db.prepare(`
      SELECT id FROM campaigns
      WHERE status = 'paused' AND backoff_until IS NOT NULL AND backoff_until <= ?
        AND lower(pause_reason) LIKE '%daily limit reached%'
    `).all(nowIso());
    const resumed = [];
    for (const row of due) {
      this.db.prepare(`UPDATE campaigns SET status = 'running', pause_reason = '', backoff_until = NULL, updated_at = ? WHERE id = ?`).run(nowIso(), row.id);
      this.log('info', 'campaign', `Campaign automatically resumed after daily limit: ${row.id}`);
      resumed.push(this.getCampaign(row.id));
    }
    return resumed;
  };

  const originalStart = database.upsertSubscriberFromStart.bind(database);
  database.upsertSubscriberFromStart = function wrappedStart(user, chatId, source, startParameter) {
    let result = originalStart(user, chatId, source, startParameter);
    const matched = this.markProspectStarted(user, chatId);
    if (matched > 0 && source === 'direct' && result.status !== 'active') {
      this.db.prepare('UPDATE subscribers SET consent_source = ?, updated_at = ? WHERE chat_id = ?')
        .run('imported_prospect', nowIso(), String(chatId));
      result = this.getSubscriber(String(chatId));
    }
    return result;
  };

  const originalActivate = database.activateSubscriber.bind(database);
  database.activateSubscriber = function wrappedActivate(chatId, consentVersion) {
    const result = originalActivate(chatId, consentVersion);
    this.markProspectSubscribed(chatId);
    return result;
  };

  const originalOptOut = database.optOutSubscriber.bind(database);
  database.optOutSubscriber = function wrappedOptOut(chatId, reason) {
    const result = originalOptOut(chatId, reason);
    this.suppressMatchedProspects(chatId, reason);
    return result;
  };

  const originalDashboard = database.dashboardSummary.bind(database);
  database.dashboardSummary = function wrappedDashboard() {
    return { ...originalDashboard(), prospects: this.prospectCounts() };
  };

  return database;
}

module.exports = { installDatabaseExtensions, PROSPECT_STATUSES };
