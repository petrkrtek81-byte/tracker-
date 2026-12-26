import { formatCzk } from '../../docs/shared/currency.js';

function formatDealMessage(deal) {
  const e = deal.evaluation || {};
  const lines = [];

  if (deal.mode === 'pc_flip') {
    lines.push(`Cena: ${formatCzk(e.buyPriceCzk)} | Zisk: +${formatCzk(e.netProfitCzk)} (${e.recommendation})`);
    lines.push(`Stáří: ${e.ageLabel || 'neuvedeno'}`);
    lines.push(`Celkem: ${formatCzk(e.wholePcEstimateCzk)} | Díly součet: ${formatCzk(e.partsSumCzk)}`);
  } else if (deal.mode === 'moto_cross') {
    lines.push(`Cena: ${formatCzk(e.buyPriceCzk)} | Tržní průměr: ${formatCzk(e.marketAvgCzk)}`);
    lines.push(`Stroj: ${e.model || deal.title} | r.v. ${e.year || '?'} | ${e.mth ? `${e.mth} mth` : 'mth ?'}`);
    if (Number.isFinite(e.savingsCzk)) {
      lines.push(`Rozdíl: ${e.savingsCzk >= 0 ? `úspora ${formatCzk(e.savingsCzk)}` : formatCzk(e.savingsCzk)}`);
    }
  } else {
    lines.push(`Cena: ${formatCzk(e.buyPriceCzk)} | ${e.recommendation || ''}`);
  }

  lines.push(`Zdroj: ${deal.source.toUpperCase()} (${deal.location || 'ČR'}) | Skóre: ${e.score}/100`);
  if (deal.url) lines.push(deal.url);
  return lines.join('\n');
}

export class Notifier {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.ntfyTopic = String(options.ntfyTopic ?? process.env.NTFY_TOPIC ?? '').trim();
    this.ntfyServer = (String(options.ntfyServer || process.env.NTFY_SERVER || 'https://ntfy.sh').trim() || 'https://ntfy.sh').replace(/\/+$/, '');
    this.telegramToken = options.telegramToken ?? process.env.TELEGRAM_BOT_TOKEN ?? '';
    this.telegramChatId = options.telegramChatId ?? process.env.TELEGRAM_CHAT_ID ?? '';
    this.discordWebhook = options.discordWebhook ?? process.env.DISCORD_WEBHOOK_URL ?? '';
  }

  getConfiguredChannels() {
    const channels = [];
    if (this.ntfyTopic) channels.push('ntfy');
    if (this.telegramToken && this.telegramChatId) channels.push('telegram');
    if (this.discordWebhook) channels.push('discord');
    return channels;
  }

  async postWithTimeout(url, init) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      return await this.fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async notifyDeal(deal) {
    const channels = this.getConfiguredChannels();
    if (channels.length === 0) return { sent: [], errors: [] };

    const title = `[${deal.evaluation?.score ?? '?'}b] ${deal.title}`.slice(0, 120);
    const body = formatDealMessage(deal);
    const sent = [];
    const errors = [];

    if (this.ntfyTopic) {
      try {
        const res = await this.postWithTimeout(`${this.ntfyServer}/${encodeURIComponent(this.ntfyTopic)}`, {
          method: 'POST',
          headers: {
            Title: title,
            Priority: (deal.evaluation?.score ?? 0) >= 85 ? 'high' : 'default',
            Tags: deal.mode === 'moto_cross' ? 'motorcycle,fire' : deal.mode === 'pc_flip' ? 'desktop_computer,moneybag' : 'bell',
            ...(deal.url ? { Click: deal.url } : {})
          },
          body
        });
        if (!res.ok) throw new Error(`ntfy HTTP ${res.status}`);
        sent.push('ntfy');
      } catch (err) {
        errors.push(`ntfy: ${err.message}`);
      }
    }

    if (this.telegramToken && this.telegramChatId) {
      try {
        const res = await this.postWithTimeout(`https://api.telegram.org/bot${this.telegramToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: this.telegramChatId,
            text: `*${title.replace(/[*_`[\]]/g, '')}*\n${body}`,
            parse_mode: 'Markdown',
            disable_web_page_preview: false
          })
        });
        if (!res.ok) throw new Error(`Telegram HTTP ${res.status}`);
        sent.push('telegram');
      } catch (err) {
        errors.push(`telegram: ${err.message}`);
      }
    }

    if (this.discordWebhook) {
      try {
        const score = deal.evaluation?.score ?? 50;
        const res = await this.postWithTimeout(this.discordWebhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            embeds: [
              {
                title,
                url: deal.url || undefined,
                description: body,
                color: score >= 85 ? 0x10b981 : score >= 72 ? 0xf59e0b : 0x38bdf8
              }
            ]
          })
        });
        if (!res.ok) throw new Error(`Discord HTTP ${res.status}`);
        sent.push('discord');
      } catch (err) {
        errors.push(`discord: ${err.message}`);
      }
    }

    return { sent, errors };
  }
}
