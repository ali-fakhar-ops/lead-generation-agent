/**
 * LEAD GENERATION AGENT  (Google Apps Script, bound to a Google Sheet)
 * Author: Ali Fakhar (OpsAnchor) - https://opsanchorhq.com
 * Administrative / Virtual Assistant with an automation specialty
 *
 * What it does, every day:
 *   1. Takes the next batch of search queries from the "Config" sheet (hiring signals, Simpro users, etc.)
 *   2. Runs them through the Serper.dev Google search API (worldwide, per-country)
 *   3. Sends the new results to Gemini in batches; Gemini decides which are real small-business
 *      leads, scores the fit, and drafts a short personalised outreach email
 *   4. For the best leads, researches WHO runs the business (owner / director / operations manager)
 *      from public search snippets and the company's own About/Team page, then looks up that person's
 *      work email with an email-finder API (optional) - never by guessing addresses
 *   5. Saves good leads to the "Leads" sheet (no duplicates) and emails you a digest
 *
 * The outreach emails pitch your services (admin support + automation). They never mention a job
 * ad, vacancy or role the business may have posted.
 *
 * It only reads public web search results and the company's own public pages. It does not scrape
 * LinkedIn and does not guess or harvest email addresses. Person-level lookups are limited to
 * AU / NZ / US / CA; for other countries (UK / Ireland etc.) only the generic business address the
 * company itself publishes is used. You review each lead and send the outreach yourself.
 *
 * SETUP (once):  run setup() from the editor, then add your keys as Script properties.
 *
 * SCRIPT PROPERTIES (Project Settings > Script properties):
 *   GEMINI_API_KEY   required   key from https://aistudio.google.com/apikey
 *   SERPER_API_KEY   required   key from https://serper.dev (free credits on sign-up)
 *   PROSPEO_API_KEY  optional   key from https://app.prospeo.io/api (free plan: 75 emails/month, 50 lookups/day).
 *                               Used first, with the decision-maker's name, verified emails only.
 *   HUNTER_API_KEY   optional   second choice; key from https://hunter.io (free plan: 50 credits/month). Without it you
 *                               still get the decision-maker's name, title and LinkedIn link; the email
 *                               falls back to the company's published address (marked Generic).
 *   NOTIFY_EMAIL     optional   where digests go; defaults to the script owner's Google account
 *   GEMINI_MODEL     optional   force one model name; leave empty for auto-discovery
 *   MIN_SCORE        optional   minimum fit score 1-10 to keep a lead (default 6)
 *   QUERIES_PER_RUN  optional   default 10
 *   CONTACT_MIN_SCORE optional  only leads with at least this score get the decision-maker research (default 7)
 *   CONTACTS_PER_RUN optional   max leads researched per run (default 10)
 *   HUNTER_MAX_PER_RUN optional max Hunter lookups per run (default 8)
 *   PROSPEO_MAX_PER_RUN optional max Prospeo lookups per run (default 8)
 *
 * EDITOR FUNCTIONS: setup, checkSetup, testRun, runLeadAgent,
 *   fillMissingEmails (research contacts for leads already in the sheet),
 *   redraftEmails (rewrite old drafts that mention a job opening).
 */

/* ======================= SETTINGS ======================= */

const CFG = {
  SHEET_LEADS: 'Leads',
  SHEET_CONFIG: 'Config',
  SHEET_SEEN: 'Seen',
  SHEET_LOG: 'Log',
  QUERIES_PER_RUN: 10,
  RESULTS_PER_QUERY: 10,
  BATCH_SIZE: 8,            // search results judged per Gemini call
  MIN_SCORE: 6,
  MAX_RUNTIME_MS: 5 * 60 * 1000,   // Apps Script hard limit is 6 minutes
  GEMINI_PAUSE_MS: 4500,    // stays under free-tier requests per minute
  FOLLOW_UP_DAYS: 5,
  TRIGGER_HOUR: 3,          // daily run hour (script time zone)
  MODEL_CACHE_DAYS: 7,
  MAX_LOG_ROWS: 600,
  // Decision-maker research
  PERSON_REGIONS: ['au', 'nz', 'us', 'ca'],   // person-level lookups only here (privacy rules differ elsewhere)
  CONTACT_MIN_SCORE: 7,
  CONTACTS_PER_RUN: 10,
  CONTACTS_PER_MANUAL: 25,
  WEBSITE_LOOKUPS_PER_RUN: 15,   // Serper searches used to find a lead's own website when it is missing
  WEBSITE_LOOKUPS_MANUAL: 40,
  HUNTER_MAX_PER_RUN: 8,
  PROSPEO_MAX_PER_RUN: 8,   // free plan allows 50 enrich requests per day
  HUNTER_MIN_CONFIDENCE: 70,
  TEAM_PATHS: ['/about', '/about-us', '/team', '/our-team', '/meet-the-team', '/who-we-are', '/our-story'],
  // Words that must never appear in a pitch email (it must not read like a job application)
  HIRING_RE: /\b(hiring|hire|vacanc\w*|job\s*(ad|advert|post|posting|listing|opening)s?|openings?|position|role|roles|applying|apply|application|recruit\w*|candidate|seeking|looking\s+(?:for|to)|adverts?|advertis\w*|you(?:'|’)re\s+after)\b/i,
  // Finding a business contact email on the company's OWN website (contact / about pages)
  ENRICH_PATHS: ['', '/contact', '/contact-us', '/contact-us/', '/about', '/about-us'],
  ENRICH_SKIP_DOMAINS: [
    'linkedin.com', 'facebook.com', 'instagram.com', 'indeed.com', 'seek.com.au', 'seek.co.nz', 'jora.com',
    'glassdoor.com', 'gumtree.com', 'gumtree.com.au', 'simprogroup.com', 'google.com', 'youtube.com',
    'yellowpages.com.au', 'truelocal.com.au', 'hipages.com.au', 'oneflare.com.au', 'startlocal.com.au', 'localsearch.com.au',
    'hotfrog.com.au', 'cylex.com.au', 'whitepages.com.au', 'yelp.com', 'bbb.org', 'mapquest.com', 'angi.com', 'homeadvisor.com',
    'productreview.com.au', 'abr.business.gov.au', 'dnb.com', 'zoominfo.com', 'crunchbase.com', 'rocketreach.co', 'apollo.io',
    'talent.com', 'jobrapido.com', 'jobsora.com', 'trovit.com', 'careerone.com.au', 'trademe.co.nz', 'checkmybuilder.co.nz',
    'builderscrack.co.nz', 'localsearch.co.nz', 'ziprecruiter.com', 'careerjet.com', 'jooble.org', 'adzuna.com.au', 'neuvoo.com', 'workable.com', 'lever.co', 'smartrecruiters.com'
  ],
  GENERIC_PREFIXES: ['info', 'office', 'admin', 'enquiries', 'enquiry', 'contact', 'hello', 'service', 'services',
    'sales', 'reception', 'mail', 'team', 'support', 'accounts', 'bookings', 'jobs', 'careers'],
  FREE_MAIL: ['gmail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com', 'live.com', 'yahoo.com.au', 'bigpond.com'],
  BLOCKED_DOMAINS: [
    'youtube.com', 'reddit.com', 'quora.com', 'pinterest.com', 'wikipedia.org',
    'medium.com', 'glassdoor.com', 'tiktok.com', 'x.com', 'twitter.com'
  ]
};

const LEAD_HEADERS = [
  'Date found', 'Score', 'Company', 'Website', 'Country', 'Industry', 'Signal (why now)',
  'Why a fit', 'Source URL', 'Suggested contact role', 'Email subject', 'Email draft',
  'Status', 'Follow-up date', 'Notes', 'Contact email', 'Contact page',
  'Contact name', 'Contact title', 'Email type', 'LinkedIn profile'
];
const CONFIG_HEADERS = ['Query', 'Country (2-letter)', 'Recency (d/w/m/y or blank)', 'Enabled (Y/N)'];

/* My profile. Gemini uses it to judge fit and write the emails. If you reuse the script, replace it with yours. */
const MY_PROFILE = [
  'Name: Ali Fakhar. Remote administrative assistant / virtual assistant with a specialty in workflow automation.',
  'Strengths: organised, detail-oriented, quick to learn new systems, reliable with deadlines.',
  'Services: admin support (inbox, scheduling, data entry, job/order entry), Excel and Google Sheets reporting, CRM management,',
  'workflow automation and integrations with Make.com, Zapier and n8n, Simpro integrations (Shopify orders to Simpro jobs,',
  'purchase orders to Simpro jobs), AI-assisted workflows.',
  'Proof I can truthfully mention: 5.0 rating on Freelancer.com, 100% on-time delivery; admin support for the same',
  'client since 2019, automation work since July 2024; earlier 9 years in marketing operations at a bank.',
  'Profile: linkedin.com/in/ali-fakhar  |  freelancer.com/u/silverrock',
  'Never invent numbers, clients, or results beyond the proof above.'
].join('\n');

/* Rules for every outreach email. The search "signal" (for example a job ad) only tells Gemini which
 * kind of business this is. It must never show up in the email. */
const PITCH_RULES = [
  'EMAIL RULES (strict):',
  '- This is a cold pitch of my SERVICES to the business owner or manager. It is NOT a job application.',
  '- NEVER mention, hint at or react to any job ad, vacancy, opening, role, position, hiring, recruiting or "looking for" anything.',
  '  Do not write "I saw you are hiring", "your advert", "the role", "apply" or "application". The signal is private background only.',
  '- Pitch: I help small businesses in their industry take repeating admin work off their plate (inbox, job and order entry, reporting,',
  '  CRM upkeep) and automate the repetitive parts so fewer things are typed twice.',
  '- Open with one short, honest line about the kind of business they run or the tools such businesses use (for example Simpro, Xero,',
  '  Shopify, spreadsheets). Do not claim to know their internal problems.',
  '- Offer one low-pressure next step: I look at one repeating task and tell them honestly whether it is worth automating.',
  '- Under 110 words, plain text, first person as Ali, no flattery, no hype, no invented numbers or clients.',
  '- Mention only proof from the profile above, and at most one proof point.',
  '- Start with the placeholder greeting "Hi [Name],". Subject: short and specific, never mentioning jobs or roles.',
  '- End with "Ali Fakhar" and a last line: "If this is not relevant, just reply no and I will not follow up."'
].join('\n');

/* Starter search queries, copied into the Config sheet by setup(). Add, edit or switch them off in the sheet. */
const SEED_QUERIES = [
  // Hiring signals: small businesses paying for manual admin work
  ['"hiring" "office administrator" Simpro', 'au', 'm'],
  ['"hiring" "job coordinator" plumbing OR electrical OR HVAC', 'au', 'm'],
  ['"hiring" "dispatcher" OR "service coordinator" HVAC OR plumbing small business', 'us', 'm'],
  ['"hiring" "office administrator" OR "service coordinator" HVAC OR plumbing OR electrical', 'ca', 'm'],
  ['"hiring" "office administrator" plumbing OR electrical OR HVAC', 'nz', 'm'],
  // Tools they already use (a sign of manual double-entry)
  ['"ServiceM8" OR "Tradify" OR "Jobber" admin hiring small trades business', 'au', 'm'],
  ['"Jobber" OR "Housecall Pro" OR "ServiceTitan" office manager hiring small business', 'us', 'm'],
  ['Simpro customer story small business', 'au', 'y'],
  // General: small businesses wanting an admin who can also automate
  ['"hiring" "administrative assistant" "Zapier" OR "Make.com" OR "automation"', 'us', 'm'],
  ['"hiring" "virtual assistant" real estate agency "CRM"', 'au', 'm'],
  ['"hiring" "virtual assistant" accounting OR bookkeeping practice small "Xero" OR "QuickBooks"', 'au', 'm'],
  ['"hiring" "virtual assistant" "QuickBooks" small business', 'us', 'm']
];

/* ======================= ENTRY POINTS ======================= */

/** Run once from the editor: creates the sheets, seeds the queries and installs the daily trigger. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet_(ss, CFG.SHEET_LEADS, LEAD_HEADERS, true);
  const cfg = ensureSheet_(ss, CFG.SHEET_CONFIG, CONFIG_HEADERS, true);
  ensureSheet_(ss, CFG.SHEET_SEEN, ['URL', 'Date seen'], false);
  ensureSheet_(ss, CFG.SHEET_LOG, ['Time', 'Level', 'Message'], false);
  if (cfg.getLastRow() < 2) {
    const rows = SEED_QUERIES.map(function (q) { return [q[0], q[1], q[2], 'Y']; });
    cfg.getRange(2, 1, rows.length, 4).setValues(rows);
  }
  installTrigger();
  checkSetup();
}

/** Installs (or reinstalls) the daily triggers: runLeadAgent, plus fillMissingEmails 2 hours later. */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    const h = t.getHandlerFunction();
    if (h === 'runLeadAgent' || h === 'fillMissingEmails') ScriptApp.deleteTrigger(t);
  });
  // Main run, then a catch-up run two hours later that researches contacts for any leads the main run ran out of time for
  ScriptApp.newTrigger('runLeadAgent').timeBased().everyDays(1).atHour(CFG.TRIGGER_HOUR).create();
  ScriptApp.newTrigger('fillMissingEmails').timeBased().everyDays(1).atHour((CFG.TRIGGER_HOUR + 2) % 24).create();
}

/** Shows what is still missing. Run it any time; read the result in View > Logs. */
function checkSetup() {
  const missing = [];
  if (!prop_('GEMINI_API_KEY')) missing.push('GEMINI_API_KEY');
  if (!prop_('SERPER_API_KEY')) missing.push('SERPER_API_KEY');
  const msg = missing.length
    ? 'Missing script properties: ' + missing.join(', ') + '. Add them in Project Settings > Script properties.'
    : 'Setup looks complete. Run testRun() next.';
  console.log(msg);
  return msg;
}

/** Small safe test: 2 queries only. Check the Leads and Log sheets afterwards. */
function testRun() {
  return runLeadAgent({ limit: 2 });
}

/** The daily job. */
function runLeadAgent(opts) {
  opts = opts || {};
  const started = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const summary = { queries: 0, results: 0, newResults: 0, judged: 0, leads: 0 };
  try {
    if (!prop_('GEMINI_API_KEY') || !prop_('SERPER_API_KEY')) throw new Error(checkSetup());
    ensureSheet_(ss, CFG.SHEET_LEADS, LEAD_HEADERS, true);
    ensureSheet_(ss, CFG.SHEET_SEEN, ['URL', 'Date seen'], false);
    ensureSheet_(ss, CFG.SHEET_LOG, ['Time', 'Level', 'Message'], false);

    const limit = opts.limit || Number(prop_('QUERIES_PER_RUN')) || CFG.QUERIES_PER_RUN;
    const minScore = Number(prop_('MIN_SCORE')) || CFG.MIN_SCORE;
    const queries = pickQueries_(ss, limit);
    if (!queries.length) throw new Error('No enabled queries in the Config sheet.');

    const seen = loadSeen_(ss);
    const known = loadLeadKeys_(ss);

    // 1. Search
    let candidates = [];
    const inRun = {};
    for (let i = 0; i < queries.length; i++) {
      if (Date.now() - started > CFG.MAX_RUNTIME_MS * 0.4) { log_(ss, 'WARN', 'Stopped searching early (time budget).'); break; }
      const q = queries[i];
      let found = [];
      try {
        found = serperSearch_(q);
        summary.queries++;
      } catch (e) {
        log_(ss, 'ERROR', 'Search failed for "' + q.query + '" (' + q.gl + '): ' + e.message);
        if (/401|403|credit|quota|429/i.test(e.message)) break; // account problem: stop wasting calls
        continue;
      }
      found.forEach(function (r) {
        summary.results++;
        const url = String(r.link || '');
        if (!url || seen[url] || inRun[url]) return;
        if (isBlocked_(url)) return;
        inRun[url] = true;
        candidates.push({ title: r.title || '', snippet: r.snippet || '', url: url, query: q.query, gl: q.gl, date: r.date || '' });
      });
    }
    summary.newResults = candidates.length;

    // 2. Judge with Gemini in batches
    const newLeads = [];
    const seenRows = [];
    for (let i = 0; i < candidates.length; i += CFG.BATCH_SIZE) {
      if (Date.now() - started > CFG.MAX_RUNTIME_MS) { log_(ss, 'WARN', 'Stopped judging early (time budget). Rest will be handled next run.'); break; }
      const batch = candidates.slice(i, i + CFG.BATCH_SIZE);
      let verdicts;
      try {
        verdicts = qualifyBatch_(batch);
      } catch (e) {
        log_(ss, 'ERROR', 'Gemini failed for a batch of ' + batch.length + ': ' + e.message + ' (will retry next run)');
        continue; // not marked as seen, so it is retried later
      }
      const today = isoDate_(new Date(), ss);
      batch.forEach(function (c, idx) {
        summary.judged++;
        seenRows.push([c.url, today]);
        const v = verdicts[idx];
        if (!v || !v.is_lead) return;
        const score = Number(v.fit_score) || 0;
        if (score < minScore) return;
        const key = leadKey_(v);
        if (!key || known[key]) return;
        known[key] = true;
        newLeads.push({ c: c, v: v, score: score });
      });
      Utilities.sleep(CFG.GEMINI_PAUSE_MS);
    }

    // 3. Make sure no draft reads like a job application, then research who to contact
    newLeads.sort(function (a, b) { return b.score - a.score; });
    fixHiringDrafts_(ss, newLeads);
    const ctx = newEnrichCtx_(ss, Number(prop_('CONTACTS_PER_RUN')) || CFG.CONTACTS_PER_RUN);
    newLeads.forEach(function (x) {
      x.contact = emptyContact_();
      if (Date.now() - started > CFG.MAX_RUNTIME_MS) return;
      const lead = { company: x.v.company, website: x.v.website, industry: x.v.industry, country: countryCode_(x.v.country) || x.c.gl, score: x.score };
      try { x.contact = enrichLead_(lead, ctx); } catch (e) { log_(ss, 'WARN', 'Contact research failed for ' + x.v.company + ': ' + e.message); }
    });
    if (seenRows.length) appendRows_(ss.getSheetByName(CFG.SHEET_SEEN), seenRows);
    if (newLeads.length) {
      const today = new Date();
      const followUp = new Date(today.getTime() + CFG.FOLLOW_UP_DAYS * 86400000);
      const rows = newLeads.map(function (x) {
        const v = x.v;
        return [isoDate_(today, ss), x.score, v.company || '', x.contact.website || v.website || '', v.country || x.c.gl.toUpperCase(),
          v.industry || '', v.signal || '', v.reason || '', x.c.url, v.contact_role || '',
          v.email_subject || '', greeting_(v.email_body, x.contact), 'New', isoDate_(followUp, ss), x.note || '',
          x.contact.email || '', x.contact.page || '', x.contact.name || '', x.contact.title || '',
          x.contact.type || '', x.contact.profile || ''];
      });
      appendRows_(ss.getSheetByName(CFG.SHEET_LEADS), rows);
      summary.leads = rows.length;
      sendDigest_(ss, newLeads);
    }
    log_(ss, 'INFO', 'Run done: ' + JSON.stringify(summary));
    trimLog_(ss);
    return summary;
  } catch (e) {
    log_(ss, 'ERROR', 'Run failed: ' + e.message);
    notify_('Lead agent problem', '<p>The lead agent hit a problem:</p><pre>' + esc_(e.message) + '</pre><p>See the Log sheet: ' + ss.getUrl() + '</p>');
    throw e;
  }
}

/* ======================= SEARCH (Serper.dev) ======================= */

function serperSearch_(q) {
  const body = { q: q.query, gl: q.gl || 'us', num: q.num || CFG.RESULTS_PER_QUERY };
  if (q.recency && /^[dwmy]$/.test(q.recency)) body.tbs = 'qdr:' + q.recency;
  const resp = UrlFetchApp.fetch('https://google.serper.dev/search', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-API-KEY': prop_('SERPER_API_KEY') },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  if (code !== 200) throw new Error('Serper HTTP ' + code + ': ' + String(resp.getContentText()).slice(0, 200));
  const data = JSON.parse(resp.getContentText());
  return data.organic || [];
}

/* ======================= GEMINI ======================= */

function qualifyBatch_(batch) {
  const items = batch.map(function (c, i) {
    return '### CANDIDATE ' + i + '\nSearch query: ' + c.query + '\nCountry: ' + c.gl + '\nTitle: ' + c.title +
      '\nSnippet: ' + c.snippet + '\nURL: ' + c.url + (c.date ? '\nDate: ' + c.date : '');
  }).join('\n\n');

  const prompt = [
    'You are a lead-qualification assistant for this freelancer:',
    MY_PROFILE,
    '',
    'Below are web search results. For EACH candidate decide whether it points to a real SMALL business (roughly under 100 staff)',
    'that plausibly needs administrative support, a virtual assistant, or workflow automation.',
    'Good signals: the business is hiring for admin / office / coordinator / virtual-assistant roles; it uses tools like Simpro, ServiceM8,',
    'Jobber, Shopify, Xero, QuickBooks, a CRM or spreadsheets with obvious manual double entry; a customer story describing paper or manual processes.',
    'NOT leads: recruiters and staffing agencies (unless the real hiring business is named), job boards, large corporations, software vendors,',
    'virtual-assistant or automation agencies and other freelancers (competitors), courses, news, blogs, directories.',
    'The business must be identifiable from the result. If you cannot tell which business it is, set is_lead=false.',
    '',
    'Return ONLY a JSON array with exactly one object per candidate, in order, each with:',
    '  "idx": number,',
    '  "is_lead": boolean,',
    '  "company": string,',
    '  "website": string (domain or URL if you can tell, else ""),',
    '  "country": string,',
    '  "industry": string,',
    '  "signal": string (one line: what shows they need help now),',
    '  "fit_score": integer 1-10 (10 = strong, specific need that matches my services),',
    '  "reason": string (one line why this is a fit),',
    '  "contact_role": string (e.g. "Owner", "Operations Manager", "Office Manager"),',
    '  "email_subject": string,',
    '  "email_body": string',
    'For is_lead=false, only idx, is_lead and reason are needed (use "" or 0 elsewhere).',
    'For is_lead=true AND fit_score >= 6, ALSO write the outreach email.',
    PITCH_RULES,
    '',
    items
  ].join('\n');

  const parsed = geminiJson_(prompt);
  const arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.results) ? parsed.results : null);
  if (!arr) throw new Error('Gemini returned JSON that is not an array.');
  const byIdx = {};
  arr.forEach(function (o, pos) {
    const i = (o && typeof o.idx === 'number') ? o.idx : pos;
    byIdx[i] = o;
  });
  return batch.map(function (c, i) { return byIdx[i] || null; });
}

/** Calls Gemini with retries; tries other available models if one is unavailable. */
function geminiJson_(prompt) {
  const key = prop_('GEMINI_API_KEY');
  const models = getModels_(false);
  let lastErr = 'no model available';
  for (let m = 0; m < Math.min(models.length, 3); m++) {
    const model = models[m];
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent';
    for (let attempt = 1; attempt <= 4; attempt++) {
      let resp;
      try {
        resp = UrlFetchApp.fetch(url, {
          method: 'post',
          contentType: 'application/json',
          headers: { 'x-goog-api-key': key },
          payload: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
          }),
          muteHttpExceptions: true
        });
      } catch (e) {
        lastErr = model + ': ' + e.message;
        Utilities.sleep(attempt * 4000);
        continue;
      }
      const code = resp.getResponseCode();
      const text = String(resp.getContentText());
      if (code === 200) {
        try {
          const data = JSON.parse(text);
          const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
          const out = parts.map(function (p) { return p.text || ''; }).join('');
          if (!out) { lastErr = model + ': empty answer (' + (data.promptFeedback ? JSON.stringify(data.promptFeedback) : 'no feedback') + ')'; Utilities.sleep(attempt * 3000); continue; }
          return parseJson_(out);
        } catch (e) {
          lastErr = model + ': could not read answer (' + e.message + ')';
          Utilities.sleep(attempt * 3000);
          continue;
        }
      }
      lastErr = model + ' HTTP ' + code + ': ' + text.slice(0, 180);
      if (code === 429 && /limit:\s*0|not available|free tier/i.test(text)) break;   // this model has no free quota
      if (code === 404 || code === 400 || code === 403) break;                         // model unusable: try the next one
      Utilities.sleep(attempt * 8000);                                                  // 429 / 5xx: back off and retry
    }
  }
  getModels_(true); // refresh the model list for next time
  throw new Error('Gemini unavailable. Last error: ' + lastErr);
}

/** Returns an ordered list of usable Gemini model names (cached). */
function getModels_(forceRefresh) {
  const forced = prop_('GEMINI_MODEL');
  if (forced) return [forced];
  const props = PropertiesService.getScriptProperties();
  if (!forceRefresh) {
    try {
      const cached = JSON.parse(props.getProperty('GEMINI_MODEL_CACHE') || 'null');
      if (cached && cached.models && cached.models.length && (Date.now() - cached.at) < CFG.MODEL_CACHE_DAYS * 86400000) return cached.models;
    } catch (e) { /* ignore bad cache */ }
  }
  let models = [];
  try {
    const resp = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
      headers: { 'x-goog-api-key': prop_('GEMINI_API_KEY') },
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() === 200) {
      const list = (JSON.parse(resp.getContentText()).models || [])
        .filter(function (m) { return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0; })
        .map(function (m) { return String(m.name).replace(/^models\//, ''); });
      models = rankModels_(list);
    }
  } catch (e) { /* fall through to defaults */ }
  if (!models.length) models = ['gemini-flash-lite-latest', 'gemini-flash-latest'];
  props.setProperty('GEMINI_MODEL_CACHE', JSON.stringify({ at: Date.now(), models: models }));
  return models;
}

/** Picks text-capable Flash / Flash-Lite models, newest first, Lite first (best free quota). */
function rankModels_(names) {
  const bad = /image|live|tts|audio|embed|robotics|computer|native|exp|vision|aqa|imagen|veo|gemma|learnlm|thinking/i;
  const good = names.filter(function (n) { return /^gemini-/.test(n) && /flash/i.test(n) && !bad.test(n); });
  function version(n) { const m = n.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; }
  function score(n) {
    return (/flash-lite/i.test(n) ? 1000 : 0) + version(n) * 10 + (/preview/i.test(n) ? 0 : 5) + (/latest/i.test(n) ? 1 : 0);
  }
  return good.sort(function (a, b) { return score(b) - score(a); });
}

function parseJson_(text) {
  let t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch (e) { /* try to cut out the JSON part */ }
  const a = Math.min.apply(null, [t.indexOf('['), t.indexOf('{')].filter(function (x) { return x >= 0; }));
  const b = Math.max(t.lastIndexOf(']'), t.lastIndexOf('}'));
  if (isFinite(a) && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('No JSON found in the model answer.');
}

/* ======================= SHEETS & HELPERS ======================= */

function ensureSheet_(ss, name, headers, bold) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    if (bold) sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (name === CFG.SHEET_LEADS) {
    // Older sheets: add any newer header columns (e.g. Contact email) without touching existing data
    const have = sh.getRange(1, 1, 1, headers.length).getValues()[0];
    for (let i = 0; i < headers.length; i++) {
      if (String(have[i] || '') === '') {
        sh.getRange(1, i + 1, 1, 1).setValues([[headers[i]]]);
        sh.getRange(1, i + 1, 1, 1).setFontWeight('bold');
      }
    }
  }
  return sh;
}

function pickQueries_(ss, limit) {
  const sh = ss.getSheetByName(CFG.SHEET_CONFIG);
  if (!sh || sh.getLastRow() < 2) return [];
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();
  const active = [];
  rows.forEach(function (r) {
    const q = String(r[0] || '').trim();
    if (q && String(r[3] || 'Y').trim().toUpperCase() !== 'N') {
      active.push({ query: q, gl: String(r[1] || 'us').trim().toLowerCase(), recency: String(r[2] || '').trim().toLowerCase() });
    }
  });
  if (!active.length) return [];
  const props = PropertiesService.getScriptProperties();
  let cursor = Number(props.getProperty('QUERY_CURSOR')) || 0;
  const picked = [];
  const n = Math.min(limit, active.length);
  for (let i = 0; i < n; i++) picked.push(active[(cursor + i) % active.length]);
  props.setProperty('QUERY_CURSOR', String((cursor + n) % active.length));
  return picked;
}

function loadSeen_(ss) {
  const sh = ss.getSheetByName(CFG.SHEET_SEEN);
  const out = {};
  if (sh && sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { if (r[0]) out[String(r[0])] = true; });
  }
  return out;
}

function loadLeadKeys_(ss) {
  const sh = ss.getSheetByName(CFG.SHEET_LEADS);
  const out = {};
  if (sh && sh.getLastRow() > 1) {
    sh.getRange(2, 3, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
      const k = leadKey_({ company: r[0], website: r[1] });
      if (k) out[k] = true;
      const nameKey = normName_(r[0]);
      if (nameKey) out['n:' + nameKey] = true;
    });
  }
  return out;
}

function leadKey_(v) {
  const d = domainOf_(v.website);
  if (d) return 'd:' + d;
  const n = normName_(v.company);
  return n ? 'n:' + n : '';
}

function normName_(s) {
  return String(s || '').toLowerCase()
    .replace(/\b(pty|ltd|limited|llc|inc|incorporated|co|corp|company|group|services|the)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function domainOf_(u) {
  const m = String(u || '').trim().match(/^(?:https?:\/\/)?(?:www\.)?([^\/?#:\s]+)/i);
  const d = m ? m[1].toLowerCase() : '';
  return d.indexOf('.') > 0 ? d : '';
}

function isBlocked_(url) {
  const d = domainOf_(url);
  return CFG.BLOCKED_DOMAINS.some(function (b) { return d === b || d.slice(-(b.length + 1)) === '.' + b; });
}

function appendRows_(sh, rows) {
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function isoDate_(d, ss) {
  return Utilities.formatDate(d, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
}

function prop_(k) {
  return String(PropertiesService.getScriptProperties().getProperty(k) || '').trim();
}

function log_(ss, level, msg) {
  console.log(level + ' ' + msg);
  const sh = ss.getSheetByName(CFG.SHEET_LOG);
  if (sh) appendRows_(sh, [[new Date(), level, String(msg).slice(0, 900)]]);
}

function trimLog_(ss) {
  const sh = ss.getSheetByName(CFG.SHEET_LOG);
  if (sh && sh.getLastRow() > CFG.MAX_LOG_ROWS + 50) sh.deleteRows(2, sh.getLastRow() - CFG.MAX_LOG_ROWS);
}

function esc_(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function notify_(subject, html) {
  try {
    MailApp.sendEmail({ to: prop_('NOTIFY_EMAIL') || Session.getEffectiveUser().getEmail(), subject: subject, htmlBody: html });
  } catch (e) { console.log('Mail failed: ' + e.message); }
}

function sendDigest_(ss, leads) {
  const top = leads.slice(0, 15);
  const blocks = top.map(function (x) {
    const v = x.v;
    return '<div style="margin:0 0 18px;padding:12px;border:1px solid #ddd;border-radius:6px">' +
      '<b>' + esc_(v.company) + '</b> &middot; score ' + x.score + '/10 &middot; ' + esc_(v.country || x.c.gl.toUpperCase()) +
      (v.industry ? ' &middot; ' + esc_(v.industry) : '') + '<br>' +
      '<span style="color:#555">' + esc_(v.signal) + '</span><br>' +
      '<a href="' + esc_(x.c.url) + '">Source</a>' + (v.website ? ' &middot; ' + esc_(v.website) : '') +
      (v.contact_role ? ' &middot; contact: ' + esc_(v.contact_role) : '') +
      (x.contact && x.contact.name ? '<br>Contact: <b>' + esc_(x.contact.name) + '</b>' + (x.contact.title ? ' (' + esc_(x.contact.title) + ')' : '') +
        (x.contact.profile ? ' &middot; <a href="' + esc_(x.contact.profile) + '">LinkedIn</a>' : '') : '') +
      (x.contact && x.contact.email ? '<br>Email: <b>' + esc_(x.contact.email) + '</b> <span style="color:#777">(' + esc_(x.contact.type) + ')</span>' : '') +
      (v.email_body ? '<br><br><i>Draft:</i><br><pre style="white-space:pre-wrap;font-family:inherit;margin:4px 0">' +
        esc_((v.email_subject ? 'Subject: ' + v.email_subject + '\n\n' : '') + v.email_body) + '</pre>' : '') +
      '</div>';
  }).join('');
  notify_('Lead agent: ' + leads.length + ' new lead' + (leads.length === 1 ? '' : 's') + ' (top: ' + (top[0].v.company || 'n/a') + ')',
    '<p>' + leads.length + ' new leads were added to your sheet. Highest scores first' +
    (leads.length > top.length ? ' (showing ' + top.length + ')' : '') + ':</p>' + blocks +
    '<p><a href="' + esc_(ss.getUrl()) + '">Open the Leads sheet</a></p>');
}

/* ======================= CONTACT EMAIL FINDER ======================= */
/* Reads only the lead's OWN public website (home, contact, about pages) for business emails that the
 * company itself published. It never guesses addresses. (Person-level emails come only from the optional
 * email-finder APIs further down, and only verified or high-confidence results are accepted.) */

/** Returns { email: 'a@x.com, b@x.com' | '', page: 'URL where found' | '' } for a website. */
function findContact_(website) {
  const base = siteBase_(website);
  if (!base) return { email: '', page: '' };
  const domain = domainOf_(base);
  if (isSkippedForEnrich_(domain)) return { email: '', page: '' };
  const found = {};
  let firstPage = '';
  for (let i = 0; i < CFG.ENRICH_PATHS.length; i++) {
    const url = base + CFG.ENRICH_PATHS[i];
    const html = fetchPage_(url);
    if (!html) continue;
    if (!firstPage && CFG.ENRICH_PATHS[i]) firstPage = url;
    const emails = extractEmails_(html);
    if (emails.length) {
      emails.forEach(function (e) { if (!found[e]) found[e] = url; });
      if (Object.keys(found).length >= 1 && i >= 1) break; // got something on a contact-type page
    }
  }
  const ranked = rankEmails_(Object.keys(found), domain).slice(0, 2);
  return { email: ranked.join(', '), page: ranked.length ? found[ranked[0]] : (firstPage || base + '/contact') };
}

function siteBase_(website) {
  const w = String(website || '').trim();
  if (!w) return '';
  const d = domainOf_(w);
  if (!d) return '';
  const scheme = /^http:\/\//i.test(w) ? 'http://' : 'https://';
  return scheme + d;
}

function isSkippedForEnrich_(domain) {
  return CFG.ENRICH_SKIP_DOMAINS.some(function (b) { return domain === b || domain.slice(-(b.length + 1)) === '.' + b; });
}

function fetchPage_(url) {
  try {
    const resp = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LeadResearch/1.0)' }
    });
    if (resp.getResponseCode() !== 200) return '';
    return String(resp.getContentText()).slice(0, 400000);
  } catch (e) {
    return '';
  }
}

/** Pulls business emails out of page HTML: plain text, mailto: links, [at] forms and Cloudflare-protected addresses. */
function extractEmails_(html) {
  let t = String(html || '');
  const out = {};
  // Cloudflare "email protection" (data-cfemail="hex")
  const cf = t.match(/data-cfemail="([0-9a-fA-F]+)"/g) || [];
  cf.forEach(function (m) {
    const hex = m.replace(/.*="/, '').replace(/"$/, '');
    const e = decodeCfEmail_(hex);
    if (e) out[e] = true;
  });
  t = t.replace(/&#0*64;|&#x0*40;|&commat;/gi, '@')
       .replace(/\s*[\[\(]\s*at\s*[\]\)]\s*/gi, '@')
       .replace(/\s*[\[\(]\s*dot\s*[\]\)]\s*/gi, '.')
       .replace(/%40/g, '@');
  const found = t.match(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}/g) || [];
  found.forEach(function (e) { out[e.toLowerCase()] = true; });
  return Object.keys(out).map(function (e) { return e.toLowerCase(); }).filter(isUsableEmail_);
}

function decodeCfEmail_(hex) {
  try {
    const key = parseInt(hex.substr(0, 2), 16);
    let s = '';
    for (let i = 2; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.substr(i, 2), 16) ^ key);
    return s.indexOf('@') > 0 ? s.toLowerCase() : '';
  } catch (e) { return ''; }
}

function isUsableEmail_(e) {
  if (/\.(png|jpe?g|gif|svg|webp|css|js|woff2?|ico)$/i.test(e)) return false;
  if (/sentry|wixpress|example\.|yourdomain|domain\.com|email\.com|yourname|your-email|@2x|noreply|no-reply|donotreply|do-not-reply|^user@|^name@|^test@|^email@|^you@/i.test(e)) return false;
  return /^[a-z0-9._%+\-]+@[a-z0-9\-]+(\.[a-z0-9\-]+)*\.[a-z]{2,}$/.test(e);
}

/** Best first: same domain as the website, then generic business mailboxes (info@, office@...). */
function rankEmails_(emails, domain) {
  function score(e) {
    const parts = e.split('@');
    const local = parts[0], dom = parts[1];
    let s = 0;
    if (domain && (dom === domain || dom.slice(-(domain.length + 1)) === '.' + domain)) s += 10;
    else if (CFG.FREE_MAIL.indexOf(dom) >= 0) s += 1;
    else s -= 5; // some other company's address (agency, host, platform)
    if (CFG.GENERIC_PREFIXES.indexOf(local) >= 0) s += 5;
    return s;
  }
  return emails.filter(function (e) { return score(e) > -5; })
               .sort(function (a, b) { return score(b) - score(a); });
}

/** Fills the [Name] placeholder: first name when we know the person, "there" for a generic mailbox. */
function greeting_(body, contact) {
  const b = String(body || '');
  if (!b) return b;
  const c = contact || {};
  const first = String(c.first || String(c.name || '').split(' ')[0] || '').trim();
  const hasEmail = !!String(c.email || '').trim();
  const type = String(c.type || '');
  const local = String(c.email || '').split(',')[0].trim().split('@')[0].toLowerCase();
  const personEmail = /^Person - /i.test(type) ||
    (/^Person \(website\)/i.test(type) && first && local.indexOf(first.toLowerCase()) >= 0);
  if (first && (personEmail || !hasEmail)) return b.replace(/\[Name\]/g, first);
  if (hasEmail) return b.replace(/\[Name\]/g, 'there');
  return b; // nothing known: leave [Name] so you fill it in yourself
}

/* ======================= DECISION-MAKER RESEARCH ======================= */
/* Tier 1: who runs the business?  Public LinkedIn search snippets (via Serper) + the company's own
 *         About/Team page, judged by Gemini. Only a person explicitly named in those sources is accepted.
 * Tier 2: that person's work email from the Prospeo or Hunter.io API (optional keys). Never guessed.
 * Tier 3: fallback = the generic address the company itself publishes (marked "Generic (website)"). */

function emptyContact_() {
  return { email: '', page: '', name: '', first: '', title: '', type: '', profile: '', website: '' };
}

/** Country from the website's country-code domain (.com.au, .co.za ...). '' for .com / .net etc. */
const TLD_COUNTRY = { au: 'au', nz: 'nz', ca: 'ca', uk: 'gb', ie: 'ie', za: 'za', in: 'in', ph: 'ph', pg: 'pg', sg: 'sg', ae: 'ae', us: 'us' };
function tldCountry_(website) {
  const d = domainOf_(siteBase_(website));
  if (!d) return '';
  return TLD_COUNTRY[d.split('.').pop()] || '';
}

const COUNTRY_CODES = {
  au: 'au', australia: 'au', nz: 'nz', 'new zealand': 'nz', us: 'us', usa: 'us', 'united states': 'us',
  'united states of america': 'us', america: 'us', ca: 'ca', canada: 'ca', gb: 'gb', uk: 'gb',
  'united kingdom': 'gb', 'great britain': 'gb', 'south africa': 'za', 'papua new guinea': 'pg', england: 'gb', scotland: 'gb', wales: 'gb', ie: 'ie', ireland: 'ie'
};
function countryCode_(text) {
  const t = String(text || '').trim().toLowerCase();
  return COUNTRY_CODES[t] || (/^[a-z]{2}$/.test(t) ? t : '');
}

function newEnrichCtx_(ss, personLimit) {
  const ctx = {
    ss: ss,
    persons: 0,
    siteLookups: 0,
    siteMax: CFG.WEBSITE_LOOKUPS_PER_RUN,
    personLimit: personLimit,
    minScore: Number(prop_('CONTACT_MIN_SCORE')) || CFG.CONTACT_MIN_SCORE,
    prospeoOn: !!prop_('PROSPEO_API_KEY'),
    prospeoUsed: 0,
    prospeoMax: Number(prop_('PROSPEO_MAX_PER_RUN')) || CFG.PROSPEO_MAX_PER_RUN,
    hunterOn: !!prop_('HUNTER_API_KEY'),
    hunterUsed: 0,
    hunterMax: Number(prop_('HUNTER_MAX_PER_RUN')) || CFG.HUNTER_MAX_PER_RUN
  };
  if (ctx.hunterOn) {
    try {
      const left = hunterCreditsLeft_();
      if (left !== null) {
        log_(ss, 'INFO', 'Hunter credits left: ' + left);
        if (left <= 0) { ctx.hunterOn = false; log_(ss, 'WARN', 'Hunter has no credits left this month; using names only.'); }
        else ctx.hunterMax = Math.min(ctx.hunterMax, left);
      }
    } catch (e) {
      ctx.hunterOn = false;
      log_(ss, 'WARN', 'Hunter not used: ' + e.message);
    }
  }
  return ctx;
}

/**
 * lead = { company, website, country (2-letter), score }
 * Returns { email, page, name, first, title, type, profile } where type is one of
 * "Person - verified", "Person - found", "Generic (website)", "Name only", "None found".
 */
function enrichLead_(lead, ctx) {
  const res = emptyContact_();
  // Most leads arrive without their own website (or with a Facebook / job-board link): find it first
  if ((!lead.website || isSkippedForEnrich_(domainOf_(siteBase_(lead.website)))) && ctx.siteLookups < ctx.siteMax) {
    ctx.siteLookups++;
    let found = '';
    try { found = findWebsite_(lead); } catch (e) { log_(ctx.ss, 'WARN', 'Website search failed for ' + lead.company + ': ' + e.message); }
    if (found) { lead = { company: lead.company, website: found, country: lead.country, score: lead.score, industry: lead.industry }; res.website = found; }
  }
  const tld = tldCountry_(lead.website);
  if (tld && tld !== lead.country) lead = { company: lead.company, website: lead.website, country: tld, score: lead.score, industry: lead.industry };
  const domain = domainOf_(siteBase_(lead.website));
  const allowPerson = CFG.PERSON_REGIONS.indexOf(lead.country) >= 0 && lead.score >= ctx.minScore && ctx.persons < ctx.personLimit;
  if (allowPerson) {
    ctx.persons++;
    let p = null;
    try { p = findPerson_(lead); } catch (e) { log_(ctx.ss, 'WARN', 'Person search failed for ' + lead.company + ': ' + e.message); }
    if (p) { res.name = p.first + (p.last ? ' ' + p.last : ''); res.first = p.first; res.title = p.title; res.profile = p.profile || ''; }
    if (domain && !isSkippedForEnrich_(domain)) {
      let h = null;
      // 1) Prospeo (needs a name) - verified emails only
      if (!h && ctx.prospeoOn && p && p.last && ctx.prospeoUsed < ctx.prospeoMax) {
        try {
          h = prospeoFind_(domain, p.first, p.last, ctx);
          if (!h) log_(ctx.ss, 'INFO', 'Prospeo: no verified email for ' + p.first + ' ' + p.last + ' at ' + domain);
        } catch (e) {
          log_(ctx.ss, 'WARN', 'Prospeo: ' + e.message);
          if (/LIMIT|CREDITS|API_KEY|HTTP 40[13]/.test(e.message)) ctx.prospeoOn = false;
        }
      }
      // 2) Hunter (optional): by name, or senior people at the domain when no name was found
      if (!h && ctx.hunterOn && ctx.hunterUsed < ctx.hunterMax) {
        try {
          if (p && p.last) h = hunterFind_(domain, p.first, p.last, ctx);
          else if (!p) h = hunterDomain_(domain, ctx);
        } catch (e) {
          log_(ctx.ss, 'WARN', 'Hunter: ' + e.message);
          if (/LIMIT|HTTP 40[123]/.test(e.message)) ctx.hunterOn = false;
        }
      }
      if (h && h.email) {
        res.email = h.email;
        res.type = h.verified ? 'Person - verified' : 'Person - found';
        res.page = h.source || 'email finder';
        if (!p && h.first) { res.first = h.first; res.name = h.first + (h.last ? ' ' + h.last : ''); res.title = h.title || ''; }
      }
    }
  }
  if (!res.email) {
    const g = findContact_(lead.website);
    res.page = g.page || res.page;
    if (g.email) {
      res.email = g.email;
      const local = g.email.split(',')[0].trim().split('@')[0];
      const personal = CFG.GENERIC_PREFIXES.indexOf(local) < 0 && /^[a-z]{2,}([._-][a-z]{2,})?$/.test(local);
      res.type = personal ? 'Person (website)' : 'Generic (website)';   // personal = the company itself published a named mailbox
    }
  }
  if (!res.email) res.type = res.name ? 'Name only' : 'None found';
  return res;
}

/** Finds a business's own website from a web search. Accepts a result only if its name matches the company. */
function findWebsite_(lead) {
  const name = String(lead.company || '').replace(/["\n]/g, ' ').trim();
  const key = normName_(name);
  if (key.length < 5) return '';
  const hits = serperSearch_({ query: '"' + name + '" ' + (lead.industry || '') + ' official website', gl: lead.country || 'us', recency: '', num: 6 });
  for (let i = 0; i < hits.length; i++) {
    const link = String(hits[i].link || '');
    const d = domainOf_(link);
    if (!d || isBlocked_(link) || isSkippedForEnrich_(d)) continue;
    const domKey = d.replace(/^www\./, '').replace(/[^a-z0-9]/g, '');
    const titleKey = normName_(hits[i].title || '');
    const head = key.slice(0, Math.min(key.length, 10));
    // The company's own site has its name in the domain. A page that merely mentions the name in its title
    // (directory, community site, job board) is accepted only if the domain also contains the first word of the name.
    const first = String(name).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim().split(/\s+/)[0] || '';
    if (domKey.indexOf(head) >= 0 || (titleKey.indexOf(key) >= 0 && first.length >= 5 && domKey.indexOf(first) >= 0)) return siteBase_(link);
  }
  return '';
}

/** Finds the owner / director / manager of a small business, only from what the sources explicitly name. */
function findPerson_(lead) {
  const company = String(lead.company || '').replace(/["\n]/g, ' ').trim();
  if (!company) return null;
  const roles = '(owner OR founder OR director OR "managing director" OR "general manager" OR "operations manager" OR "office manager")';
  let hits = [];
  try {
    hits = serperSearch_({ query: '"' + company + '" ' + roles + ' site:linkedin.com/in', gl: lead.country, recency: '', num: 6 });
  } catch (e) { /* the site pages may still help */ }
  const profiles = hits.filter(function (h) { return /linkedin\.com\/in\//i.test(String(h.link || '')); }).slice(0, 6);
  const siteText = teamPageText_(lead.website);
  if (!profiles.length && !siteText) return null;

  const src = profiles.map(function (h, i) {
    return '[P' + i + '] ' + (h.title || '') + ' | ' + (h.snippet || '') + ' | ' + h.link;
  }).join('\n');
  const prompt = [
    'You are researching who runs a small business so a freelancer can contact the right person.',
    'Company: ' + company + '   Website: ' + (lead.website || 'unknown') + '   Country: ' + lead.country,
    '',
    'SOURCE A - public LinkedIn search snippets (one per line):',
    src || '(none)',
    '',
    'SOURCE B - text from the company\'s own About / Team page:',
    siteText || '(none)',
    '',
    'Pick the single best person to contact about administrative support and workflow automation. For a small business prefer, in order:',
    'owner / founder / managing director, then general manager or director, then operations manager or office manager.',
    'STRICT RULES: use only a person who is explicitly named in the sources AND clearly tied to THIS company (the LinkedIn snippet names the',
    'company, or the person is on the company\'s own page). Never guess, never complete a name from memory, never pick someone at a similarly named company.',
    'If you are not sure, return found=false.',
    'Return ONLY JSON: {"found": boolean, "first_name": string, "last_name": string, "title": string,',
    '"source": "P0".."P5" or "site", "confidence": "high" | "medium" | "low"}'
  ].join('\n');
  const out = geminiJson_(prompt);
  Utilities.sleep(CFG.GEMINI_PAUSE_MS);
  if (!out || out.found !== true) return null;
  if (!/^(high|medium)$/i.test(String(out.confidence || ''))) return null;
  const ok = /^[A-Za-zÀ-ɏ'’\- ]{2,40}$/;
  const first = String(out.first_name || '').trim().split(/\s+/)[0];
  const last = String(out.last_name || '').trim();
  if (!first || !ok.test(first) || (last && !ok.test(last))) return null;
  let profile = '';
  const m = String(out.source || '').match(/^P(\d)$/i);
  if (m && profiles[Number(m[1])]) profile = String(profiles[Number(m[1])].link).split('?')[0];
  return { first: first, last: last, title: String(out.title || '').slice(0, 80), profile: profile };
}

/** Plain text from up to two About/Team pages of the company's own site. */
function teamPageText_(website) {
  const base = siteBase_(website);
  if (!base || isSkippedForEnrich_(domainOf_(base))) return '';
  let got = 0, out = '';
  for (let i = 0; i < CFG.TEAM_PATHS.length && got < 2; i++) {
    const html = fetchPage_(base + CFG.TEAM_PATHS[i]);
    if (!html) continue;
    const text = htmlToText_(html);
    if (text.length < 200) continue;
    out += '[' + CFG.TEAM_PATHS[i] + '] ' + text.slice(0, 2500) + '\n';
    got++;
  }
  return out;
}

function htmlToText_(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&#0*39;|&rsquo;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ').trim();
}

/* ---------- Prospeo (optional, free plan has API access) ---------- */

/** Work email for a named person at a domain. Verified emails only; a miss costs nothing. */
function prospeoFind_(domain, first, last, ctx) {
  ctx.prospeoUsed++;
  Utilities.sleep(1100);   // free plan: 1 request per second
  const resp = UrlFetchApp.fetch('https://api.prospeo.io/enrich-person', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-KEY': prop_('PROSPEO_API_KEY') },
    payload: JSON.stringify({
      only_verified_email: true,
      data: { first_name: first, last_name: last, company_website: domain }
    }),
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  const text = String(resp.getContentText());
  if (code === 429) throw new Error('Prospeo LIMIT reached (rate limit)');
  let d = null;
  try { d = JSON.parse(text); } catch (e) { /* handled below */ }
  if (d && d.error) {
    const ec = String(d.error_code || '');
    if (ec === 'NO_MATCH' || ec === 'INVALID_DATAPOINTS') return null;
    throw new Error('Prospeo ' + (ec || ('HTTP ' + code)));      // INSUFFICIENT_CREDITS, INVALID_API_KEY ...
  }
  if (code !== 200 || !d) throw new Error('Prospeo HTTP ' + code + ': ' + text.slice(0, 150));
  const em = d.person && d.person.email;
  const addr = em && em.email ? String(em.email).toLowerCase() : '';
  if (!addr || addr.indexOf('*') >= 0 || !isUsableEmail_(addr)) return null;   // masked or unusable
  return { email: addr, verified: String(em.status || '').toUpperCase() === 'VERIFIED', source: 'prospeo.io' };
}

/* ---------- Hunter.io (optional) ---------- */

function hunterGet_(path, params) {
  const qs = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  const resp = UrlFetchApp.fetch('https://api.hunter.io/v2/' + path + (qs ? '?' + qs : ''), {
    headers: { 'X-API-KEY': prop_('HUNTER_API_KEY') },
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  if (code === 404) return null;
  if (code === 429 || code === 402) throw new Error('Hunter LIMIT reached (HTTP ' + code + ')');
  if (code !== 200) throw new Error('Hunter HTTP ' + code + ': ' + String(resp.getContentText()).slice(0, 150));
  return JSON.parse(resp.getContentText());
}

/** Credits left this month, or null if the account endpoint does not say. */
function hunterCreditsLeft_() {
  const d = hunterGet_('account', {});
  const r = d && d.data && d.data.requests;
  const c = r && (r.credits || r.searches);
  if (c && isFinite(Number(c.available)) && isFinite(Number(c.used))) return Number(c.available) - Number(c.used);
  return null;
}

/** Work email for a named person at a domain. Accepts only valid or high-score results. */
function hunterFind_(domain, first, last, ctx) {
  ctx.hunterUsed++;
  const d = hunterGet_('email-finder', { domain: domain, first_name: first, last_name: last });
  const x = d && d.data;
  if (!x || !x.email) return null;
  const verified = !!(x.verification && x.verification.status === 'valid');
  if (!verified && (Number(x.score) || 0) < CFG.HUNTER_MIN_CONFIDENCE) return null;
  return { email: String(x.email).toLowerCase(), verified: verified, source: 'hunter.io' };
}

/** When no person was found by search: ask Hunter for senior / executive people at the domain. */
function hunterDomain_(domain, ctx) {
  ctx.hunterUsed++;
  const d = hunterGet_('domain-search', { domain: domain, limit: 5, type: 'personal', seniority: 'senior,executive' });
  const list = (d && d.data && d.data.emails) || [];
  const rank = { executive: 2, senior: 1 };
  const good = list.filter(function (e) {
    return e && e.value && e.first_name && (Number(e.confidence) || 0) >= CFG.HUNTER_MIN_CONFIDENCE;
  }).sort(function (a, b) {
    return ((rank[b.seniority] || 0) - (rank[a.seniority] || 0)) || ((Number(b.confidence) || 0) - (Number(a.confidence) || 0));
  });
  if (!good.length) return null;
  const e = good[0];
  return {
    email: String(e.value).toLowerCase(),
    verified: !!(e.verification && e.verification.status === 'valid'), source: 'hunter.io',
    first: String(e.first_name), last: String(e.last_name || ''), title: String(e.position || '')
  };
}

/* ======================= DRAFT CLEAN-UP ======================= */

/** True when a draft sounds like a job application. */
function mentionsHiring_(subject, body) {
  return CFG.HIRING_RE.test(String(subject || '') + '\n' + String(body || ''));
}

/** items: [{company, industry, country, background}] -> [{email_subject, email_body} | null] */
function redraftBatch_(items) {
  const list = items.map(function (it, i) {
    return '### BUSINESS ' + i + '\nCompany: ' + it.company + '\nIndustry: ' + it.industry + '\nCountry: ' + it.country +
      '\nPrivate background (NEVER mention): ' + it.background;
  }).join('\n\n');
  const prompt = [
    'You write cold outreach emails for this freelancer:',
    MY_PROFILE,
    '',
    'Write one email per business below.',
    PITCH_RULES,
    '',
    'Return ONLY a JSON array with one object per business, in order: {"idx": number, "email_subject": string, "email_body": string}',
    '',
    list
  ].join('\n');
  const parsed = geminiJson_(prompt);
  const arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.results) ? parsed.results : []);
  const byIdx = {};
  arr.forEach(function (o, pos) { byIdx[(o && typeof o.idx === 'number') ? o.idx : pos] = o; });
  return items.map(function (it, i) {
    const o = byIdx[i];
    if (!o || !o.email_body || mentionsHiring_(o.email_subject, o.email_body)) return null;
    return { email_subject: String(o.email_subject || ''), email_body: String(o.email_body) };
  });
}

/** In a fresh run: rewrite any draft that still mentions a job opening. Leaves a note if it cannot. */
function fixHiringDrafts_(ss, leads) {
  const bad = leads.filter(function (x) { return x.v.email_body && mentionsHiring_(x.v.email_subject, x.v.email_body); });
  for (let i = 0; i < bad.length; i += 6) {
    const chunk = bad.slice(i, i + 6);
    let out = [];
    try {
      out = redraftBatch_(chunk.map(function (x) {
        return { company: x.v.company, industry: x.v.industry, country: x.v.country, background: x.v.signal + ' / ' + x.v.reason };
      }));
      Utilities.sleep(CFG.GEMINI_PAUSE_MS);
    } catch (e) { log_(ss, 'WARN', 'Draft rewrite failed: ' + e.message); }
    chunk.forEach(function (x, j) {
      if (out[j]) { x.v.email_subject = out[j].email_subject; x.v.email_body = out[j].email_body; }
      else x.note = 'Draft may mention a job opening - run redraftEmails()';
    });
  }
}

/** Run from the editor: rewrites drafts already in the Leads sheet that mention a job opening. */
function redraftEmails() {
  const started = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ensureSheet_(ss, CFG.SHEET_LEADS, LEAD_HEADERS, true);
  if (sh.getLastRow() < 2) return 0;
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, LEAD_HEADERS.length).getValues();
  const todo = [];
  rows.forEach(function (r, i) {
    if (r[11] && mentionsHiring_(r[10], r[11])) todo.push(i);
  });
  let changed = 0;
  for (let k = 0; k < todo.length; k += 6) {
    if (Date.now() - started > CFG.MAX_RUNTIME_MS) { log_(ss, 'WARN', 'redraftEmails stopped (time budget); run it again for the rest.'); break; }
    const chunk = todo.slice(k, k + 6);
    let out = [];
    try {
      out = redraftBatch_(chunk.map(function (i) {
        const r = rows[i];
        return { company: r[2], industry: r[5], country: r[4], background: r[6] + ' / ' + r[7] };
      }));
    } catch (e) { log_(ss, 'ERROR', 'redraftEmails: ' + e.message); break; }
    chunk.forEach(function (i, j) {
      if (!out[j]) return;
      const r = rows[i];
      const contact = { email: r[15], name: r[17], type: r[19] };
      sh.getRange(i + 2, 11, 1, 2).setValues([[out[j].email_subject, greeting_(out[j].email_body, contact)]]);
      changed++;
    });
    Utilities.sleep(CFG.GEMINI_PAUSE_MS);
  }
  log_(ss, 'INFO', 'redraftEmails: rewrote ' + changed + ' of ' + todo.length + ' drafts.');
  return changed;
}

/** Run from the editor: researches the contact for leads already in the sheet (blank "Email type"). */
function fillMissingEmails() {
  const started = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ensureSheet_(ss, CFG.SHEET_LEADS, LEAD_HEADERS, true);
  if (sh.getLastRow() < 2) return 0;
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, LEAD_HEADERS.length).getValues();
  const ctx = newEnrichCtx_(ss, CFG.CONTACTS_PER_MANUAL);
  ctx.siteMax = CFG.WEBSITE_LOOKUPS_MANUAL;
  let done = 0;
  for (let i = 0; i < rows.length; i++) {
    if (Date.now() - started > CFG.MAX_RUNTIME_MS) { log_(ss, 'WARN', 'fillMissingEmails stopped (time budget); run it again for the rest.'); break; }
    const r = rows[i];
    const website = r[3];
    if (String(r[19] || '').trim()) continue;   // already researched
    const before = /none found/i.test(String(r[15] || '')) ? '' : String(r[15] || '').trim();
    let c = emptyContact_();
    try {
      c = enrichLead_({ company: r[2], website: website, industry: r[5], country: countryCode_(r[4]), score: Number(r[1]) || 0 }, ctx);
    } catch (e) { log_(ss, 'WARN', 'fillMissingEmails ' + r[2] + ': ' + e.message); continue; }
    if (!c.email && before) { c.email = before; c.type = 'Generic (website)'; c.page = r[16] || c.page; }
    if (c.website) sh.getRange(i + 2, 4, 1, 1).setValues([[c.website]]);
    sh.getRange(i + 2, 16, 1, 6).setValues([[c.email, c.page, c.name, c.title, c.type, c.profile]]);
    if (r[11]) {
      const g = greeting_(r[11], c);
      if (g !== r[11]) sh.getRange(i + 2, 12, 1, 1).setValues([[g]]);
    }
    done++;
  }
  log_(ss, 'INFO', 'fillMissingEmails: researched ' + done + ' leads.');
  return done;
}