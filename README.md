# Lead Generation Agent

An AI agent that finds small businesses likely to need admin support or automation, works out who runs each one, and drafts a short, personal outreach email for every good lead. Everything lands in a Google Sheet for review, and a daily digest email summarises the best finds.

Built with **Google Apps Script**, **Google Sheets**, the **Serper.dev** search API, **Google Gemini** and the **Prospeo** email-finder API, all on free plans.

![Sample Leads sheet and email draft](sample-leads.png)
*Sample output (demo data, fictional businesses).*

## The problem

Finding the right small businesses to approach takes hours of searching, reading websites and guessing who the decision-maker is. Then every email has to be written from scratch, and generic templates get ignored.

## What it does

Every day, with no one touching it:

1. **Searches.** It runs the next batch of search queries from the `Config` tab through Google search (via Serper), country by country. The queries look for signals such as a business adding office admin capacity or using job-management tools like Simpro, Jobber or ServiceM8.
2. **Qualifies.** Gemini reviews the results in batches. It keeps only real small businesses, scores each one's fit from 1 to 10 and notes *why now*. It drops recruiters, job boards, large companies and competitors.
3. **Finds the decision-maker.** For the strongest leads it identifies the owner, director or operations manager, using only public search snippets and the company's own About/Team page. It then looks up that person's verified work email. If none is found, it falls back to the address the company publishes on its own website.
4. **Drafts the email.** It writes a short, specific pitch for each lead, under 110 words, with no hype and no invented claims.
5. **Saves and reports.** New leads go into the `Leads` tab with duplicates removed, and a digest email lists the top ones.

## How it works

```
Daily trigger
  └─▶ Config tab ─ next batch of search queries
        └─▶ Serper (Google search) ─ fresh results, already-seen URLs skipped
              └─▶ Gemini ─ is it a real small-business lead? fit score, signal, email draft
                    └─▶ Contact research ─ company site + public snippets ─▶ Prospeo verified email
                          └─▶ Leads tab + daily digest email
A second trigger two hours later finishes contact research for any leads the main run ran out of time for.
```

## Responsible by design

- **A person reviews every lead.** The agent never sends anything. Every lead and draft is reviewed and sent by hand.
- **No guessed addresses.** Emails come only from a verified email-finder result or from the company's own published contact page.
- **No scraping of LinkedIn.** The agent reads only public search snippets and the company's own website.
- **Privacy-aware.** Person-level lookups run only in AU, NZ, US and CA. Elsewhere, only the business's published address is used.
- **Easy opt-out.** Every draft ends with a line inviting the reader to reply "no" to stop any follow-up.
- **No made-up claims.** Gemini can only use a fixed list of true profile facts. A second check catches any draft that reads like a job application and rewrites it as a services pitch.

## Built to run on free tiers

- Search queries rotate through the `Config` tab, so each daily run uses only a small slice of the free search credits.
- Gemini calls are batched (8 results per call) and paced, and the script picks the best available model automatically, falling back if one is busy.
- Each run works within Apps Script's 6-minute limit. Unfinished work is picked up by the next run, never lost.
- Email-finder lookups are capped per run to stay inside the free plan.

## Sheet layout

| Tab | Purpose |
|---|---|
| `Leads` | One row per lead: score, company, country, signal, contact, email draft, status and follow-up date |
| `Config` | Search queries, with country, recency and an on/off switch |
| `Seen` | URLs already reviewed, so nothing is processed twice |
| `Log` | Run history and any warnings |

## Setup

1. Create a Google Sheet, open **Extensions → Apps Script** and paste in `Code.gs`.
2. Edit `MY_PROFILE` and `PITCH_RULES` to describe your own services.
3. Go to **Project Settings → Script Properties** and add:
   - `GEMINI_API_KEY` (required) from [aistudio.google.com](https://aistudio.google.com/apikey)
   - `SERPER_API_KEY` (required) from [serper.dev](https://serper.dev)
   - `PROSPEO_API_KEY` (optional) from [prospeo.io](https://prospeo.io), for verified decision-maker emails
   - `NOTIFY_EMAIL` (optional), where digests go; defaults to your Google account
4. Run `setup()`. It creates the tabs, adds starter queries and installs the daily triggers.
5. Run `testRun()` for a small two-query test, then check the `Leads` and `Log` tabs.

Other helpers: `fillMissingEmails()` researches contacts for leads already in the sheet, and `redraftEmails()` rewrites any older drafts that read like a job application.

## Tech

Google Apps Script (JavaScript) · Google Sheets · Serper.dev API · Google Gemini API · Prospeo API · Hunter.io API (optional) · Apps Script triggers and Properties service

## Want something like this for your business?

I build automations like this for small businesses: lead and enquiry pipelines, inbox triage, CRM updates and self-updating reports. Book a free 20-minute call at **[opsanchorhq.com](https://opsanchorhq.com)**.
