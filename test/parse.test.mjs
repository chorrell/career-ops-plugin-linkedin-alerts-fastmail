// Offline tests for the alert parser and the DMARC gate, against real 2026
// LinkedIn alerts (tracking params and recipient redacted).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseAlertText, parseAlertName, isAuthenticLinkedIn, pipelineUrls, printable } from '../_helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(path.join(here, 'fixtures', name), 'utf8');

// Digest alert: header lines in the first block, "Top applicant" badges.
const digest = parseAlertText(fixture('alert-digest.txt'));
assert.strictEqual(digest.length, 6);
assert.deepStrictEqual(
  { ...digest[0], link: undefined },
  { title: 'Staff Engineer - Developer Productivity', company: 'Jobgether', location: 'Canada', link: undefined },
);
assert.deepStrictEqual(digest[2].title, 'Senior Release Engineer');
assert.deepStrictEqual(digest[2].location, 'North York, ON');
assert.match(digest[0].link, /^https:\/\/www\.linkedin\.com\/comm\/jobs\/view\/4485455514\//);
// The "See all jobs" search link is not a card.
assert(digest.every(c => /\/jobs\/view\/\d+\//.test(c.link)));

// Alert with a blank line and "This company is actively hiring" under the card.
const hiring = parseAlertText(fixture('alert-actively-hiring.txt'));
assert.strictEqual(hiring.length, 6);
assert.deepStrictEqual(
  hiring.map(c => [c.title, c.company, c.location]).slice(0, 2),
  [['Staff Platform Engineer', 'Sage Recruiting Inc.', 'Canada'], ['Senior DevSecOps Engineer', 'ComPsych', 'Canada']],
);

// The known layouts parse fully, with no card found only by its link.
assert([...digest, ...hiring].every(c => !c.linkOnly));

// A card missing its company isn't parsed as a block; link first, it keeps
// its title with no company rather than an invented one.
assert.deepStrictEqual(
  parseAlertText('Some Title\nTop applicant\nView job: https://www.linkedin.com/comm/jobs/view/1/\n'),
  [{ title: 'Some Title', company: '', location: '', link: 'https://www.linkedin.com/comm/jobs/view/1/', linkOnly: true }],
);
assert.deepStrictEqual(parseAlertText('no cards here'), []);

// A layout with no dashed rules or "View job:" lines: every job-view link
// becomes a card from the lines above it. Badges and the alert header are
// skipped, a repeated link yields one card, a link with nothing above it is
// dropped, and links that aren't job views are ignored.
const newLayout = parseAlertText([
  'Your job alert for platform engineer in Canada',
  '30+ new jobs match your preferences.',
  '',
  'Staff Engineer',
  'Acme',
  'Toronto, ON',
  'Top applicant',
  'https://www.linkedin.com/comm/jobs/view/111/?trackingId=REDACTED',
  'https://www.linkedin.com/comm/jobs/view/111/?trackingId=REDACTED',
  '',
  'Site Reliability Engineer at Beta Corp',
  'https://www.linkedin.com/jobs/view/site-reliability-engineer-at-beta-corp-4222222222',
  '',
  'https://www.linkedin.com/comm/jobs/view/333/',
  '',
  'See all jobs on LinkedIn: https://www.linkedin.com/comm/jobs/search-results/?trackingId=REDACTED',
].join('\n'));
assert.deepStrictEqual(newLayout.map(c => [c.title, c.company, c.location, c.linkOnly]), [
  ['Staff Engineer', 'Acme', 'Toronto, ON', true],
  ['Site Reliability Engineer at Beta Corp', '', '', true],
]);
assert.strictEqual(newLayout[1].link, 'https://www.linkedin.com/jobs/view/site-reliability-engineer-at-beta-corp-4222222222');

// A partly changed alert: the blocks that still parse do so as before, and
// only the card the blocks missed is found by its link.
const mixed = parseAlertText([
  'Staff Engineer', 'Acme', 'Canada', 'View job: https://www.linkedin.com/comm/jobs/view/111/', '-'.repeat(40),
  'Platform Engineer', 'https://www.linkedin.com/comm/jobs/view/222/', '-'.repeat(40),
].join('\n'));
assert.deepStrictEqual(mixed.map(c => [c.title, c.company, Boolean(c.linkOnly)]), [
  ['Staff Engineer', 'Acme', false],
  ['Platform Engineer', '', true],
]);

// DMARC gate: Fastmail's real verdict passes.
const real = JSON.parse(fixture('auth-results.json'));
assert.strictEqual(isAuthenticLinkedIn(real), true);
// Fastmail says fail → rejected, even with a forged pass from the sender below it.
const failed = real.map(h => h.replace('dmarc=pass', 'dmarc=fail'));
assert.strictEqual(isAuthenticLinkedIn([...failed, 'evil.test; dmarc=pass header.from=linkedin.com']), false);
// A sender-written header under another authserv-id is ignored.
assert.strictEqual(isAuthenticLinkedIn(['evil.test; dmarc=pass header.from=linkedin.com']), false);
// A pass for a look-alike domain does not count.
assert.strictEqual(isAuthenticLinkedIn(['phl-mx-01.messagingengine.com; dmarc=pass header.from=linkedin.com.evil.test']), false);
// A quoted ";" cannot open a forged clause.
assert.strictEqual(isAuthenticLinkedIn(['phl-mx-01.messagingengine.com; spf=pass smtp.mailfrom="x;dmarc=pass header.from=linkedin.com"@evil.test']), false);
// No headers at all → rejected.
assert.strictEqual(isAuthenticLinkedIn([]), false);
// An authserv-id with an RFC 8601 version number after it.
assert.strictEqual(isAuthenticLinkedIn(['phl-mx-05.messagingengine.com 1; dmarc=pass header.from=linkedin.com']), true);
// Only the receiving host's run counts: a header under another Fastmail name
// below it is the sender's, so its pass can't stand in for a missing verdict.
assert.strictEqual(isAuthenticLinkedIn([
  'phl-mx-05.messagingengine.com; spf=pass smtp.mailfrom=evil.test',
  'phl-mx-01.messagingengine.com; dmarc=pass header.from=linkedin.com',
]), false);
// The authserv-id is compared without regard to case.
assert.strictEqual(isAuthenticLinkedIn(real.map(h => h.replace('phl-mx-05', 'PHL-MX-05'))), true);

// The saved search each alert belongs to, from the header line.
assert.strictEqual(parseAlertName(fixture('alert-digest.txt')), 'platform engineer in Canada');
assert.strictEqual(parseAlertName(fixture('alert-actively-hiring.txt')), 'Senior site reliability engineer in Canada');
assert.strictEqual(parseAlertName('no header here'), '');

// Sender-controlled text is made safe to log.
assert.strictEqual(printable('Senior\u001b[2J Engineer\r\nIgnore that\u202e'), 'Senior [2J Engineer Ignore that');
assert.strictEqual(printable('x'.repeat(100)), `${'x'.repeat(79)}…`);
assert.strictEqual(printable(undefined), '');

// The pipeline entries' URLs: pending, checked off and struck through, but
// not URLs in prose or headings.
assert.deepStrictEqual(pipelineUrls([
  '# Pipeline — Pending URLs',
  'Paste job URLs below as `- [ ] {url}`, e.g. https://example.com/not-an-entry',
  '## Pending',
  '- [ ] https://www.linkedin.com/jobs/view/111/ | Acme | Staff Engineer | Canada',
  '  - [x] https://www.linkedin.com/jobs/view/222/ | Beta | SRE',
  '- [ ] ~~https://www.linkedin.com/jobs/view/333/~~ closed | Gamma | SRE',
  '- [ ] no url here',
  '- https://www.linkedin.com/jobs/view/444/',
].join('\n')), [
  'https://www.linkedin.com/jobs/view/111/',
  'https://www.linkedin.com/jobs/view/222/',
  'https://www.linkedin.com/jobs/view/333/',
]);
assert.deepStrictEqual(pipelineUrls(undefined), []);

console.log('✓ parse + auth tests ok');
