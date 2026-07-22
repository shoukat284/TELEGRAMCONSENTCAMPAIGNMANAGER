'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AppDatabase } = require('../lib/database');
const { installDatabaseExtensions } = require('../lib/database-extensions');
const { BotService } = require('../lib/bot-service');
const { CampaignEngine } = require('../lib/campaign-engine');
const { TokenStore } = require('../lib/token-store');
const { isAllowedTelegramUrl, sleep } = require('../lib/utils');
const {
  parseCsvText,
  normalizeVerifiedSubscriberRows,
  normalizeProspectRows,
} = require('../lib/csv-import');

class MockTelegramApi {
  constructor() {
    this.messages = [];
    this.edits = [];
    this.answers = [];
    this.nextMessageId = 1;
  }

  async getMe() {
    return { id: 999, username: 'ConsentTestBot', first_name: 'Consent Test' };
  }

  async deleteWebhook() { return true; }
  async call() { return true; }
  async getUpdates() { return []; }

  async sendMessage(chatId, text, options = {}) {
    const result = { message_id: this.nextMessageId++, chat: { id: String(chatId) }, text };
    this.messages.push({ chatId: String(chatId), text, options, result });
    return result;
  }

  async answerCallbackQuery(id, text) {
    this.answers.push({ id, text });
    return true;
  }

  async editMessageText(chatId, messageId, text, options = {}) {
    this.edits.push({ chatId: String(chatId), messageId, text, options });
    return true;
  }
}

class AbortAwareMockTelegramApi extends MockTelegramApi {
  constructor() {
    super();
    this.activePolls = 0;
    this.maxActivePolls = 0;
  }

  async getUpdates(_offset, _timeout, { signal } = {}) {
    this.activePolls += 1;
    this.maxActivePolls = Math.max(this.maxActivePolls, this.activePolls);
    try {
      await new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error('cancelled'));
        const onAbort = () => reject(new Error('cancelled'));
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      return [];
    } finally {
      this.activePolls -= 1;
    }
  }
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-consent-test-'));
  const database = installDatabaseExtensions(new AppDatabase(path.join(tempDir, 'test.sqlite')));
  const api = new MockTelegramApi();
  const bot = new BotService({ database, api });
  const engine = new CampaignEngine({ database, botService: bot });

  const user = {
    id: 123456,
    username: 'opted_in_user',
    first_name: 'Opted',
    last_name: 'In',
    language_code: 'en',
  };

  await bot.handleMessage({
    chat: { id: 123456, type: 'private' },
    from: user,
    text: '/start website',
  });
  assert.equal(database.getSubscriber('123456').status, 'pending');
  assert.equal(database.getSubscriber('123456').consent_source, 'website');
  assert.equal(api.messages.length, 1);

  await bot.handleCallback({
    id: 'callback-1',
    data: 'consent_yes:v1',
    from: user,
    message: { chat: { id: 123456, type: 'private' }, message_id: 1 },
  });
  assert.equal(database.getSubscriber('123456').status, 'active');
  assert.ok(database.getSubscriber('123456').consent_at);

  const campaign = database.createCampaign({
    name: 'Consent test campaign',
    message: 'Hello opted-in subscriber',
    sendIntervalMs: 1000,
    campaignLimit: 0,
    dailyLimit: 0,
    includeUnsubscribe: true,
  });
  database.queueAndStartCampaign(campaign.id);
  const delivery = database.getNextDelivery();
  assert.ok(delivery);
  await engine.processDelivery(delivery);
  const completed = database.getCampaign(campaign.id);
  assert.equal(completed.status, 'completed');
  assert.equal(Number(completed.sent_count), 1);

  await bot.handleMessage({
    chat: { id: 123456, type: 'private' },
    from: user,
    text: '/stop',
  });
  assert.equal(database.getSubscriber('123456').status, 'opted_out');

  const prospectCsv = [
    'UserID,Username,FirstName,LastName,PhoneIfVisible,TargetTitle,TargetID',
    '777001,@future_optin,Future,User,+12025550111,Example Group,10001',
    ',,No,Identity,,Example Group,10002',
  ].join('\n');
  const prospectRows = normalizeProspectRows(parseCsvText(prospectCsv));
  const prospectResult = database.importProspects(prospectRows, 'exported_members.csv');
  assert.equal(prospectResult.imported, 1);
  assert.equal(prospectResult.rejected, 1);
  assert.equal(database.prospectCounts().unmatched, 1);
  assert.equal(database.getSubscriber('777001'), undefined);

  const prospectUser = {
    id: 777001,
    username: 'future_optin',
    first_name: 'Future',
    last_name: 'User',
    language_code: 'en',
  };
  await bot.handleMessage({
    chat: { id: 777001, type: 'private' },
    from: prospectUser,
    text: '/start',
  });
  assert.equal(database.getSubscriber('777001').status, 'pending');
  assert.equal(database.getSubscriber('777001').consent_source, 'imported_prospect');
  assert.equal(database.prospectCounts().started, 1);

  const verifiedCsv = [
    'chat_id,telegram_user_id,username,status,consent_source,consent_text_version,consent_at',
    '888001,888001,verified_user,active,old_install,v1,2026-07-20T12:00:00.000Z',
    '888002,888002,missing_consent,active,old_install,v1,',
  ].join('\n');
  const verifiedRows = normalizeVerifiedSubscriberRows(parseCsvText(verifiedCsv));
  const verifiedResult = database.importVerifiedSubscribers(verifiedRows);
  assert.equal(verifiedResult.imported, 1);
  assert.equal(verifiedResult.rejected, 1);
  assert.equal(database.getSubscriber('888001').status, 'active');

  database.optOutSubscriber('888001', 'test suppression');
  const reimportResult = database.importVerifiedSubscribers([verifiedRows[0]]);
  assert.equal(reimportResult.suppressedSkipped, 1);
  assert.equal(database.getSubscriber('888001').status, 'opted_out');

  await bot.handleCallback({
    id: 'callback-2',
    data: 'consent_yes:v1',
    from: prospectUser,
    message: { chat: { id: 777001, type: 'private' }, message_id: 2 },
  });
  const resumeCampaign = database.createCampaign({
    name: 'Daily resume test',
    message: 'Resume me',
    sendIntervalMs: 1000,
    campaignLimit: 1,
    dailyLimit: 1,
  });
  database.queueAndStartCampaign(resumeCampaign.id);
  database.pauseCampaignUntil(
    resumeCampaign.id,
    'Campaign daily limit reached (1/1). Automatic resume at the next local day.',
    new Date(Date.now() - 1000).toISOString()
  );
  const resumed = database.resumeDueLimitPausedCampaigns();
  assert.equal(resumed.length, 1);
  assert.equal(database.getCampaign(resumeCampaign.id).status, 'running');
  database.cancelCampaign(resumeCampaign.id);

  const pollApi = new AbortAwareMockTelegramApi();
  const pollBot = new BotService({ database, api: pollApi });
  await pollBot.start();
  await sleep(20);
  await pollBot.stop();
  assert.equal(pollApi.activePolls, 0);
  await pollBot.start();
  await sleep(20);
  await pollBot.stop();
  assert.equal(pollApi.activePolls, 0);
  assert.equal(pollApi.maxActivePolls, 1);

  assert.equal(isAllowedTelegramUrl('https://t.me/ConsentTestBot'), true);
  assert.equal(isAllowedTelegramUrl('https://telegram.me/ConsentTestBot'), true);
  assert.equal(isAllowedTelegramUrl('https://example.com'), false);
  assert.equal(isAllowedTelegramUrl('javascript:alert(1)'), false);

  const unavailableStorage = {
    isEncryptionAvailable: () => false,
    encryptString: () => { throw new Error('should not run'); },
    decryptString: () => { throw new Error('should not run'); },
  };
  const tokenStore = new TokenStore(path.join(tempDir, 'token.json'), unavailableStorage);
  assert.throws(
    () => tokenStore.save('123456789:abcdefghijklmnopqrstuvwxyzABCDE'),
    /Secure operating-system storage is unavailable/
  );
  assert.equal(fs.existsSync(path.join(tempDir, 'token.json')), false);

  database.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.log('All consent, import, queue, restart, security and opt-out tests passed.');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
