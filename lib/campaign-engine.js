'use strict';

const { EventEmitter } = require('node:events');
const { nowIso, sleep, nextLocalMidnightIso } = require('./utils');
const { TelegramApiError } = require('./telegram-api');

class CampaignEngine extends EventEmitter {
  constructor({ database, botService }) {
    super();
    this.database = database;
    this.botService = botService;
    this.running = false;
    this.busy = false;
    this.timer = null;
    this.nextSendAt = 0;
    this.lastScheduledCheck = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      this.tick().catch(error => {
        this.database.log('error', 'campaign-engine', error.message || String(error));
        this.emit('error', error);
      });
    }, 500);
    this.database.log('info', 'campaign-engine', 'Campaign engine started.');
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.database.log('info', 'campaign-engine', 'Campaign engine stopped.');
  }

  async tick() {
    if (!this.running || this.busy) return;
    this.busy = true;
    try {
      await this.startDueCampaigns();
      if (Date.now() < this.nextSendAt) return;
      const delivery = this.database.getNextDelivery();
      if (!delivery) return;
      await this.processDelivery(delivery);
    } finally {
      this.busy = false;
    }
  }

  async startDueCampaigns() {
    if (Date.now() - this.lastScheduledCheck < 5000) return;
    this.lastScheduledCheck = Date.now();
    const settings = this.database.getSettings();

    for (const campaign of this.database.resumeDueLimitPausedCampaigns()) {
      this.emit('campaign', campaign);
    }

    if (!settings.autoStartScheduledCampaigns) return;

    for (const campaign of this.database.dueScheduledCampaigns()) {
      try {
        this.database.queueAndStartCampaign(campaign.id);
        this.emit('campaign', this.database.getCampaign(campaign.id));
      } catch (error) {
        this.database.log('error', 'campaign-schedule', `Could not start ${campaign.name}: ${error.message}`);
        try {
          this.database.pauseCampaign(campaign.id, `Scheduled start failed: ${error.message}`);
        } catch {
          // Preserve original scheduled-start error in logs.
        }
      }
    }
  }

  async processDelivery(delivery) {
    const settings = this.database.getSettings();
    const campaign = this.database.getCampaign(delivery.campaign_id);
    if (!campaign || campaign.status !== 'running') return;

    const globalSentToday = this.database.sentTodayGlobal();
    if (globalSentToday >= settings.globalDailyLimit) {
      const resumeAt = nextLocalMidnightIso();
      this.database.pauseCampaignUntil(
        campaign.id,
        `Global daily limit reached (${globalSentToday}/${settings.globalDailyLimit}). Automatic resume at the next local day.`,
        resumeAt
      );
      this.emit('campaign', this.database.getCampaign(campaign.id));
      return;
    }

    if (campaign.daily_limit > 0) {
      const campaignSentToday = this.database.sentTodayForCampaign(campaign.id);
      if (campaignSentToday >= campaign.daily_limit) {
        const resumeAt = nextLocalMidnightIso();
        this.database.pauseCampaignUntil(
          campaign.id,
          `Campaign daily limit reached (${campaignSentToday}/${campaign.daily_limit}). Automatic resume at the next local day.`,
          resumeAt
        );
        this.emit('campaign', this.database.getCampaign(campaign.id));
        return;
      }
    }

    if (!this.database.markDeliverySending(delivery.id)) return;

    try {
      const sent = await this.botService.sendCampaignMessage(
        delivery.chat_id,
        delivery.campaign_message,
        Boolean(delivery.include_unsubscribe)
      );
      this.database.markDeliverySent(delivery.id, sent.message_id);
      this.database.log('info', 'delivery', `Message sent to ${delivery.chat_id}.`, {
        campaignId: delivery.campaign_id,
        deliveryId: delivery.id,
        telegramMessageId: sent.message_id,
      });
      this.nextSendAt = Date.now() + Number(delivery.send_interval_ms || 1500);
    } catch (error) {
      await this.handleDeliveryError(delivery, error, settings);
    }

    this.checkFailurePause(delivery.campaign_id);
    const updatedCampaign = this.database.completeCampaignIfFinished(delivery.campaign_id);
    this.emit('campaign', updatedCampaign);
    this.emit('delivery', { campaignId: delivery.campaign_id, deliveryId: delivery.id });
  }

  async handleDeliveryError(delivery, error, settings) {
    const attemptsAfterMark = Number(delivery.attempts || 0) + 1;
    const message = error.message || String(error);

    if (error instanceof TelegramApiError && error.isRateLimit) {
      const waitSeconds = Math.max(1, error.retryAfterSeconds || 5);
      const retryAt = new Date(Date.now() + (waitSeconds + 1) * 1000).toISOString();
      this.database.markDeliveryRetry(delivery.id, retryAt, message);
      this.database.setCampaignBackoff(
        delivery.campaign_id,
        retryAt,
        `Telegram rate limit: waiting ${waitSeconds + 1} seconds.`
      );
      this.nextSendAt = new Date(retryAt).getTime();
      this.database.log('warn', 'delivery', `Telegram rate limit; retry scheduled.`, {
        campaignId: delivery.campaign_id,
        chatId: delivery.chat_id,
        retryAt,
      });
      return;
    }

    if (error instanceof TelegramApiError && error.isBlocked) {
      this.database.markDeliveryFailed(delivery.id, message);
      this.database.markSubscriberBlocked(delivery.chat_id, message);
      this.database.log('warn', 'delivery', `Subscriber blocked the bot: ${delivery.chat_id}.`, {
        campaignId: delivery.campaign_id,
      });
      this.nextSendAt = Date.now() + Number(delivery.send_interval_ms || 1500);
      return;
    }

    if (error instanceof TelegramApiError && error.isInvalidChat) {
      this.database.markDeliveryFailed(delivery.id, message);
      this.database.markSubscriberInvalid(delivery.chat_id, message);
      this.database.log('warn', 'delivery', `Invalid subscriber chat: ${delivery.chat_id}.`, {
        campaignId: delivery.campaign_id,
      });
      this.nextSendAt = Date.now() + Number(delivery.send_interval_ms || 1500);
      return;
    }

    const transient = error instanceof TelegramApiError ? error.isTransient : /network|timeout|fetch/i.test(message);
    if (transient && attemptsAfterMark <= settings.maxRetries) {
      const delays = [5, 15, 45, 120, 300, 600];
      const delaySeconds = delays[Math.min(attemptsAfterMark - 1, delays.length - 1)];
      const retryAt = new Date(Date.now() + delaySeconds * 1000).toISOString();
      this.database.markDeliveryRetry(delivery.id, retryAt, message);
      this.database.log('warn', 'delivery', `Temporary delivery error; retry scheduled.`, {
        campaignId: delivery.campaign_id,
        chatId: delivery.chat_id,
        attempt: attemptsAfterMark,
        retryAt,
        error: message,
      });
      this.nextSendAt = Date.now() + Number(delivery.send_interval_ms || 1500);
      return;
    }

    this.database.markDeliveryFailed(delivery.id, message);
    this.database.log('error', 'delivery', `Delivery failed permanently for ${delivery.chat_id}.`, {
      campaignId: delivery.campaign_id,
      attempt: attemptsAfterMark,
      error: message,
    });
    this.nextSendAt = Date.now() + Number(delivery.send_interval_ms || 1500);
  }

  checkFailurePause(campaignId) {
    const campaign = this.database.getCampaign(campaignId);
    if (!campaign || campaign.status !== 'running') return;
    const outcomes = this.database.recentCampaignOutcomes(
      campaignId,
      Number(campaign.failure_window)
    );
    if (outcomes.length < Number(campaign.failure_window)) return;
    const failures = outcomes.filter(row => row.status === 'failed').length;
    const percentage = (failures / outcomes.length) * 100;
    if (percentage >= Number(campaign.failure_threshold_percent)) {
      this.database.pauseCampaign(
        campaignId,
        `Automatic safety pause: ${failures}/${outcomes.length} recent deliveries failed (${percentage.toFixed(1)}%).`
      );
      this.database.log('warn', 'campaign', 'Campaign automatically paused for high failure rate.', {
        campaignId,
        failures,
        window: outcomes.length,
        percentage,
      });
    }
  }

  async waitForIdle(timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (this.busy && Date.now() < deadline) await sleep(50);
  }
}

module.exports = { CampaignEngine };
