// @ts-check
// Pure helpers for the linkedin-alerts-fastmail plugin: no network, no fs, so
// test/parse.test.mjs can exercise them against a saved alert.

// Fastmail's MX hosts stamp Authentication-Results with their own hostname as
// the authserv-id (seen: `phl-mx-05.messagingengine.com`). A receiver prepends
// its headers, so Fastmail's verdicts are the leading run; anything below that
// run arrived with the message and is the sender grading their own homework.
const FASTMAIL_AUTHSERV_ID = /^(?:[a-z0-9-]+\.)*messagingengine\.com$/i;

/**
 * Split an Authentication-Results value into clauses, dropping (nested)
 * comments and keeping `;` inside quoted strings, so a sender cannot forge a
 * clause boundary through a quoted local-part.
 * @param {string} value
 * @returns {string[]}
 */
export function authResultsClauses(value) {
  const clauses = [];
  let current = '';
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && (quoted || depth > 0) && i + 1 < value.length) {
      if (depth === 0) current += ch + value[i + 1];
      i++;
      continue;
    }
    if (quoted) {
      current += ch;
      if (ch === '"') quoted = false;
      continue;
    }
    if (depth > 0) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      continue;
    }
    if (ch === '(') { depth = 1; continue; }
    if (ch === '"') quoted = true;
    if (ch === ';') { clauses.push(current.replace(/\s+/g, ' ').trim()); current = ''; continue; }
    current += ch;
  }
  clauses.push(current.replace(/\s+/g, ' ').trim());
  return clauses.filter(Boolean);
}

/**
 * True when Fastmail's own verdict says DMARC passed for header.from=linkedin.com,
 * and no Fastmail DMARC verdict says otherwise. Only the leading run of headers
 * from the one Fastmail host that received the message counts, so a header the
 * sender wrote under another messagingengine.com name is ignored.
 * @param {string[]} headers  Authentication-Results values, top of message first.
 */
export function isAuthenticLinkedIn(headers) {
  const dmarc = [];
  let receiver = '';
  for (const h of headers || []) {
    const [id, ...rest] = authResultsClauses(String(h));
    // The authserv-id may carry an RFC 8601 version number after it.
    const host = (id || '').split(' ')[0].toLowerCase();
    if (!FASTMAIL_AUTHSERV_ID.test(host) || (receiver && host !== receiver)) break;
    receiver = host;
    dmarc.push(...rest.filter(c => /^dmarc=/i.test(c)));
  }
  return dmarc.length > 0 && dmarc.every(c =>
    /^dmarc=pass\b/i.test(c) && /(?:^|\s)header\.from=linkedin\.com(?:\s|$)/i.test(c));
}

/**
 * A sender-controlled string made safe to log: control and format characters
 * (ANSI escapes, newlines, bidi overrides) become spaces, and it is cut to
 * `max` characters.
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function printable(value, max = 80) {
  const s = String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
}

// Lines LinkedIn prints under a card's location. Seen in 2026 alerts: "Top
// applicant", "Apply with resume & profile", "This company is actively hiring",
// "Fast growing". The rest are guesses at siblings, harmless when absent.
const BADGE = /^(top applicant|apply with resume|easy apply|this company is actively hiring|actively recruiting|fast growing|promoted|be an early applicant|\d[\d,]* (?:connections?|school alumni|company alumni)\b|.*\bconnections? work here\b|(?:CA|US|A)?\$[\d.,]+K?)/i;
const HEADER = [/^your job alert for\b/i, /\bjobs? matches? your preferences\.?$/i, /\bjobs? match your preferences\.?$/i];

/**
 * The saved search an alert email was sent for, from its "Your job alert for
 * <keywords> in <location>" header line, or '' when the line is missing.
 * @param {string} text
 * @returns {string}
 */
export function parseAlertName(text) {
  const m = String(text || '').match(/^\s*your job alert for\s+(.+?)\s*$/im);
  return m ? m[1] : '';
}

// A LinkedIn job-view link, with or without the /comm/ tracking prefix or a
// title slug before the id. Group 1 is the job id.
const JOB_VIEW_LINK = /https:\/\/(?:[a-z0-9-]+\.)?linkedin\.com\/(?:comm\/)?jobs\/view\/(?:[^\s/?#]*-)?(\d+)[^\s]*/gi;
const RULE = /^\s*-{20,}\s*$/;
const MAX_LINES_ABOVE = 4;

/** The LinkedIn job id in a job-view link, or '' when it isn't one. */
function jobViewId(link) {
  const m = new RegExp(JOB_VIEW_LINK.source, 'i').exec(link);
  return m ? m[1] : '';
}

/**
 * Link-only cards: every job-view link in `text` whose id is not in `known`,
 * titled from the non-badge lines just above it (title, company, location, as
 * far as they go). A link with no usable line above it is skipped, since
 * career-ops drops a job without a title.
 * @param {string} text
 * @param {Set<string>} known
 */
function linkOnlyCards(text, known) {
  const cards = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const m of lines[i].matchAll(JOB_VIEW_LINK)) {
      const id = m[1];
      if (known.has(id)) continue;
      known.add(id);
      const above = [];
      for (let j = i - 1; j >= 0 && above.length < MAX_LINES_ABOVE; j--) {
        const line = lines[j].trim();
        if (!line) {
          if (above.length) break;
          continue;
        }
        if (RULE.test(line) || /https?:\/\//i.test(line)) break;
        if (HEADER.some(re => re.test(line)) || BADGE.test(line)) continue;
        above.unshift(line);
      }
      const [title, company = '', location = ''] = above;
      if (!title) continue;
      cards.push({ title, company, location, link: m[0], linkOnly: true });
    }
  }
  return cards;
}

/**
 * Parse the plain-text part of a LinkedIn job-alert email into job cards.
 * Each card is a block between dashed rules: title, company, location, then
 * badge lines and a `View job: <url>` line. A block that does not carry at
 * least a title and a company is not parsed as a card.
 *
 * Then, link first: any job-view link the blocks did not yield becomes a card
 * of its own, titled from the lines above it and marked `linkOnly: true`, so a
 * changed layout costs accurate titles rather than the jobs. A `linkOnly` card
 * means the layout no longer matches and this parser needs updating.
 * @param {string} text
 * @returns {{ title: string, company: string, location: string, link: string, linkOnly?: true }[]}
 */
export function parseAlertText(text) {
  const body = String(text || '');
  /** @type {{ title: string, company: string, location: string, link: string, linkOnly?: true }[]} */
  const cards = [];
  const known = new Set();
  for (const block of body.split(new RegExp(RULE.source, 'm'))) {
    const m = block.match(/View job:\s*(https:\/\/\S+)/);
    if (!m) continue;
    const lines = block.slice(0, m.index).split('\n')
      .map(s => s.trim())
      .filter(s => s && !HEADER.some(re => re.test(s)));
    const [title, company, location = ''] = lines;
    if (!title || !company || BADGE.test(title) || BADGE.test(company)) continue;
    cards.push({ title, company, location: BADGE.test(location) ? '' : location, link: m[1] });
    const id = jobViewId(m[1]);
    if (id) known.add(id);
  }
  cards.push(...linkOnlyCards(body, known));
  return cards;
}

/**
 * The URLs of the entries in a career-ops pipeline.md, pending (`- [ ]`) and
 * checked off (`- [x]`) alike. A struck-through entry (`- [ ] ~~url~~ …`)
 * still names its posting, so its URL counts too.
 */
export function pipelineUrls(text) {
  const urls = [];
  for (const line of String(text ?? '').split('\n')) {
    const entry = /^\s*- \[[ xX]\]\s+(.+)$/.exec(line);
    if (!entry) continue;
    const body = entry[1].startsWith('~~') ? entry[1].slice(2).split('~~')[0] : entry[1];
    const url = /https?:\/\/[^\s|]+/.exec(body)?.[0];
    if (url) urls.push(url);
  }
  return urls;
}
