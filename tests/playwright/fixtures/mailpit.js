// @ts-check
const { config } = require('./config');

/**
 * @typedef {Object} Email
 * @property {string} id       Mailpit message ID
 * @property {string} subject
 * @property {string} from     sender address
 * @property {string} fromName sender display name
 * @property {string[]} to     recipient addresses
 * @property {string} html     HTML body
 * @property {string} text     plain-text body (Mailpit derives it from the HTML when the message has none)
 * @property {string[]} links  every href found in the HTML body, HTML-decoded
 * @property {Date} date
 */

/**
 * Small client for the Mailpit REST API. The REDCap container sends all of its email
 * to Mailpit, which lets the tests read account-creation links, password-reset links
 * and MFA codes without a real mailbox.
 */
class Mailpit {
    /** @param {string} [baseUrl] */
    constructor(baseUrl = config.mailpitUrl) {
        this.baseUrl = baseUrl;
    }

    /**
     * @param {string} path
     * @param {RequestInit} [init]
     */
    async request(path, init) {
        const response = await fetch(`${this.baseUrl}${path}`, init);
        if (!response.ok) {
            throw new Error(`Mailpit ${init?.method || 'GET'} ${path} failed: ${response.status} ${await response.text()}`);
        }
        return response;
    }

    /** Delete every captured message */
    async deleteAll() {
        await this.request('/api/v1/messages', { method: 'DELETE' });
    }

    /**
     * Delete the messages sent to one address
     * @param {string} address
     */
    async deleteTo(address) {
        await this.request(`/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`, { method: 'DELETE' });
    }

    /**
     * List message summaries, newest first.
     * @param {Object} [filter]
     * @param {string} [filter.to]       recipient address (exact, case-insensitive)
     * @param {string|RegExp} [filter.subject] substring or pattern the subject has to match
     * @param {Date|number} [filter.since]   only messages received at or after this time
     * @returns {Promise<any[]>}
     */
    async list(filter = {}) {
        const query = filter.to ? `to:"${filter.to}"` : '';
        const path = query
            ? `/api/v1/search?limit=200&query=${encodeURIComponent(query)}`
            : '/api/v1/messages?limit=200';
        const body = await (await this.request(path)).json();
        const since = filter.since === undefined ? 0 : new Date(filter.since).getTime();
        return (body.messages || []).filter((/** @type {any} */ message) => {
            if (filter.to && !message.To.some((/** @type {any} */ t) => t.Address.toLowerCase() === filter.to?.toLowerCase())) {
                return false;
            }
            if (filter.subject instanceof RegExp && !filter.subject.test(message.Subject)) return false;
            if (typeof filter.subject === 'string' && !message.Subject.includes(filter.subject)) return false;
            // Mailpit timestamps have millisecond precision; allow for a second of clock rounding
            return new Date(message.Created).getTime() >= since - 1000;
        });
    }

    /**
     * Fetch one message in full
     * @param {string} id
     * @returns {Promise<Email>}
     */
    async get(id) {
        const message = await (await this.request(`/api/v1/message/${id}`)).json();
        const html = message.HTML || '';
        const links = [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((match) => decodeEntities(match[1]));
        return {
            id: message.ID,
            subject: message.Subject,
            from: message.From?.Address || '',
            fromName: message.From?.Name || '',
            to: (message.To || []).map((/** @type {any} */ t) => t.Address),
            html,
            text: message.Text || '',
            links,
            date: new Date(message.Date || message.Created),
        };
    }

    /**
     * Wait for a message that matches the filter and return the newest one.
     * @param {Object} filter
     * @param {string} [filter.to]
     * @param {string|RegExp} [filter.subject]
     * @param {Date|number} [filter.since]
     * @param {number} [filter.timeout] milliseconds to keep polling (default 20000)
     * @returns {Promise<Email>}
     */
    async waitForEmail(filter) {
        const timeout = filter.timeout ?? 20000;
        const deadline = Date.now() + timeout;
        for (;;) {
            const messages = await this.list(filter);
            if (messages.length > 0) {
                return this.get(messages[0].ID);
            }
            if (Date.now() > deadline) {
                const all = await this.list({});
                const seen = all.slice(0, 10).map((m) => `"${m.Subject}" -> ${m.To.map((/** @type {any} */ t) => t.Address).join(',')}`).join('\n  ');
                throw new Error(
                    `No email matching ${JSON.stringify({ ...filter, subject: String(filter.subject ?? '') })} arrived within ${timeout} ms.` +
                    `\nMost recent messages in Mailpit:\n  ${seen || '(none)'}`
                );
            }
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }

    /**
     * Assert that no matching message arrives during the given time.
     * @param {Object} filter
     * @param {string} [filter.to]
     * @param {string|RegExp} [filter.subject]
     * @param {Date|number} [filter.since]
     * @param {number} [waitMs] how long to watch (default 3000)
     */
    async expectNoEmail(filter, waitMs = 3000) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        const messages = await this.list(filter);
        if (messages.length > 0) {
            throw new Error(`Expected no email matching ${JSON.stringify(filter)} but found "${messages[0].Subject}"`);
        }
    }
}

/**
 * @param {string} value
 */
function decodeEntities(value) {
    return value
        .replace(/&amp;/g, '&')
        .replace(/&#0?38;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
}

module.exports = { Mailpit };
