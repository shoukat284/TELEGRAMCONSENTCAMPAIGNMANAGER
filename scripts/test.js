'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AppDatabase } = require('../lib/database');
const { BotService } = require('../lib/bot-service');
const { CampaignEngine } = require('../lib/campaign-engine');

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

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-consent-test-'));
  const database = new AppDatabase(path.join(tempDir, 'test.sqlite'));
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

  database.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.log('All consent, queue, delivery and opt-out tests passed.');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
