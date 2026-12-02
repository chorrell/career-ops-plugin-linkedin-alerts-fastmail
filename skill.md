---
name: career-ops-plugin-linkedin-alerts-fastmail
description: How to pull LinkedIn job-alert leads from a Fastmail mailbox into the career-ops pipeline.
license: MIT
---

# linkedin-alerts-fastmail

Reads LinkedIn job-alert emails (`jobalerts-noreply@linkedin.com`) from the
user's Fastmail account over JMAP, parses each job card, and returns the jobs as
leads. The engine applies the blacklist and `portals.yml` title/location filters,
dedups against the tracker, pipeline and scan history, and writes the rest to
`data/pipeline.md`. It never contacts linkedin.com.

## How to run it

- `node plugins.mjs run linkedin-alerts-fastmail --dry-run`: list what it would add.
- `node plugins.mjs run linkedin-alerts-fastmail`: add the leads to the pipeline.

A plain `node scan.mjs` doesn't run this plugin, because scans load only
provider plugins. If the user wants alerts included in every scan, see
`docs/scan.md` in the plugin's repository for the house rule.

## Setup

`FASTMAIL_API_TOKEN` in `.env`: a Fastmail API token of type "Read-only access"
with the "Email" scope. Enable it with
`node plugins.mjs enable linkedin-alerts-fastmail --confirm`. Settings in
`config/plugins.yml`:

```yaml
plugins:
  linkedin-alerts-fastmail: { enabled: true, days_back: 7 }
```

Optional `sender` overrides the alert address. It has to be a `linkedin.com`
address, because the DMARC check only accepts mail from `linkedin.com`.

## What it produces

`Job[]` of `{ title, company, location, url }`, where `url` is the canonical
`https://www.linkedin.com/jobs/view/{id}/`. These are aggregator leads: before
evaluating one, confirm the role on the employer's own careers page (the
career-ops rule "Aggregator Listings -- Confirm at the Employer"). State is kept
in `data/linkedin-alerts-fastmail-state.json` under the data root:
`processed_email_ids` (alerts none of whose jobs career-ops still counts as new,
recorded on the run after they were added) and `job_alerts` (LinkedIn job id →
the saved searches that surfaced it).

Either of these log lines means LinkedIn changed its alert layout and
`_helpers.mjs` → `parseAlertText` needs updating:

- "had jobs found only by their link": the jobs were added, but their titles
  are a best guess from the lines above each link and the company may be blank.
  Tell the user which rows to check.
- "yielded no jobs": no job link was found at all.

Either way those alerts stay unread, so the first run after the fix reads them
again.
