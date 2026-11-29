# CampusFest Bengaluru: Attendee Growth (RISA Labs Growth APM Assignment)

**Challenge A: Attendee Growth.** Maximise the number of people who *actually attend*.

| Deliverable | Where |
|---|---|
| 3-slide strategy (PDF) | `deliverables/CampusFest-Attendee-Growth-Strategy.pdf` (source: `deck/index.html`) |
| Working product (Growth Center + AI analyst) | **Live demo (no login): https://kingp8n.github.io/risa-growth-apm-campusfest/** (GitHub Pages; edits save in your browser; offline analyst). Claude-powered version: https://claude.ai/artifact/SSueoEFHkaZrPQ7nLVspWy (claude.ai). Local: `growth-center/` (`npm start`) |
| Source code | https://github.com/Kingp8n/risa-growth-apm-campusfest |
| README | this file |

**Author:** Kinjal Sarkar · Roll No. 22144012 · IIT (BHU) Varanasi

> **Before submitting:** share the artifact link from its **Share** menu; it is private until you do.

---

## 1. Summary

- **City: Bengaluru.** It is India's #1 district by number of colleges (1,148, AISHE 2023-24), and Karnataka has the highest college density in the country (66 per lakh, AISHE 2021-22). Peer channels, which the 2025 data shows work best, are cheapest where campuses are densest.
- **Target on the same ₹3,00,000 budget: base 3,145 verified unique attendees (1.53×), stretch 4,875 (2.38×).** 2025 had 2,050. Cost per attendee falls from ₹134 to ₹84 (base) and ₹62 (stretch).
- **Thesis:** in 2025, Paid Social and Creators took **55% of spend for 27% of attendees**, with only half their registrants showing up. College partnerships, referrals and organic search delivered ₹69–81 per attendee and 78–86% show rates. So the plan moves money to peer networks and **pays only when someone walks through the gate**.
- **The five bets, ranked:**
  1. Club Squad Passes
  2. Check-in-triggered referrals
  3. Day-2 friend pass
  4. No-show recovery engine (ranked 4th but **built first**, because it is a dependency for bets 2 and 3)
  5. Ambassadors paid per attendee
- **Growth Center:** a working command center. Every number recomputes from raw records, with a date "time machine", editable data with undo and an audit log, Scale/Fix/Stop decision rules, a budget simulator, a task board, and an **AI Growth Analyst** that answers only through 17 data tools and needs user confirmation before any write.

---

## 2. Research & data sources

### External (city choice). Sourced facts
| Fact | Source |
|---|---|
| Bengaluru Urban has the most colleges of any Indian district: 1,148 (Jaipur 742, Pune 517, Hyderabad 465), AISHE 2023-24; 1,106 in AISHE 2021-22 | AISHE (Ministry of Education), reported by [Deccan Herald](https://deccanherald.com/india/bangalore-urban-district-tops-list-with-highest-number-of-colleges-1186213.html) and [Careers360](https://news.careers360.com/up-has-highest-number-of-colleges-in-country-followed-maharashtra-karnataka-aishe-report/amp) |
| Karnataka has the highest college density: 66 colleges per lakh eligible population (AISHE 2021-22) | [Deccan Herald](https://www.deccanherald.com/education/karnataka-continues-to-record-highest-college-density-in-india-past-5-years-aishe-report-4067791) |
| Bengaluru fests draw 2,000–2,400+ students: ABBS Regalia 2026 2,000+; IIIT-B Synergy 2,400+ from 100+ colleges | [Education21](https://education21.in/abbs-bengalurus-regalia-2026-sees-an-impressive-footfall-attracts-2000-students/), [SMEStreet](https://smestreet.in/education/iiit-bangalores-annual-techno-cultural-fest-synergy-shined-with-innovation-and-collaboration-10648517) |

I could not find a reliable Bengaluru-only enrolment figure, so the plan does **not** use a top-down share-of-students target. Reach is built bottom-up (colleges × clubs × members, ambassadors × peers) and every reach number is labelled as an assumption.

### Internal: the RISA attendee dataset (`Risa labs assignment/Attendee Dataset.xlsx`)
CampusFest 2025, 12–13 April 2025, records 15 Jan – 20 Apr 2025. I followed the dataset's own *Read me* rules exactly:

| Rule | Implementation (`growth-center/js/engine.js`) |
|---|---|
| Deduplicate identical stable IDs (import retries) | `dedupe()`: removed **2** daily-spend rows, **4** status versions, **20** check-ins |
| A selected date = end of that day IST; no future leakage | All timestamps are stored as IST wall-clock ISO strings; cutoff = `YYYY-MM-DDT23:59:59` (string compare) |
| Latest eligible full-state version per registration | `statusAt()` |
| A new registration or status version is not a new person | Registrations are counted as distinct people |
| Verified attendance = admitted **and** verified, external person | `compute()`: 3,250 admission events → **2,050 unique external visitors** (staff/internal/test, denied, pending all excluded) |
| Anonymous counts are not people | The funnel shows them as a separate "events" section and never divides people by events |

**Key 2025 facts** (cross-checked twice: pandas in `growth-center/analysis/*.py`, and the JS engine in `tests/engine.test.mjs`)

| Campaign | Spend | Identified | Regs | Confirmed | Attended | Show rate | ₹/attendee |
|---|---|---|---|---|---|---|---|
| Paid Social | 93,000 | 960 | 680 | 580 | 340 | 50.0% | 274 |
| Creator Partners | 59,000 | 490 | 350 | 290 | 175 | 50.0% | 337 |
| Campus Ambassadors | 42,000 | 600 | 520 | 480 | 390 | 75.0% | 108 |
| College Partnerships | 31,000 | 500 | 450 | 420 | 385 | 85.6% | 81 |
| Student Referrals | 19,000 | 410 | 350 | 320 | 275 | 78.6% | 69 |
| Community Groups | 16,000 | 250 | 200 | 185 | 165 | 82.5% | 97 |
| Organic Search | 14,000 | 290 | 250 | 225 | 195 | 78.0% | 72 |
| **Total** | **2,74,000** | 3,500 (+125 walk-in) | **2,800** | **2,500** | **1,925 + 125 walk-ins = 2,050** | 68.8% | **134** per unique visitor |

Other findings:
- Targets were revised on 15 Mar 2025 (to 2,200 visitors and ₹3 L budget).
- **575 confirmed no-shows** (23% of confirmed).
- 183 cancelled, 88 waitlisted, 29 never confirmed.
- Show-rate lift among registrants (correlational): brochure download **+12.8 pts**, question submitted +11.4 pts, nurture email opened **+0.2 pts**.
- Day 1 had 1,430 visitors and Day 2 had 1,345; 725 people came on both days.

---

## 3. Target model & detailed calculations

Source: `growth-center/analysis/model.py` → `growth-center/data/plan.json`. Run it with `python analysis/model.py`.
**(F)** = 2025 dataset fact, **(A)** = assumption.

### Per-audience formula
`registrations = reach × sign-up rate`, `attendees = registrations × show rate`. Show rates are 2025 facts per channel. Reach and sign-up rates are assumptions.

| Audience (bet) | Reach (base) | Basis | Regs | Show | Attendees | Budget ₹ |
|---|---|---|---|---|---|---|
| Club members (Squad Passes) | 50 colleges × 3 clubs × 30 = 4,500 (A) | 25% squad sign-up (A) | 1,125 | 86% (F 85.6%) | 968 | 70,000 |
| Peers of 60 ambassadors | 9,000 | 12 regs each (A) | 720 | 78% (F 75% + 3 pts from outcome pay, A) | 562 | 50,000 |
| Fest searchers (organic) | 3,500 | 10% session→reg (A); 2025 regs 250 (F) | 350 | 78% (F) | 273 | 20,000 |
| Student communities | 3,125 | 8% (A) | 250 | 82.5% (F) | 206 | 15,000 |
| Paid retargeting only | 8,750 | ₹35k ÷ ₹136.8 cost/reg (F) | 256 | 55% (F 50% + 5 pts warm audience, A) | 141 | 35,000 |
| Creator barter (sponsor-funded) | 5,000 | 2% (A) | 100 | 50% (F) | 50 | 0 |
| Check-in referrals | 2,801 non-referral regs × 3 invites | k = 0.22 (A; 2025 k = 350/2,450 = 0.143 F) | 616 | 80% (F 78.6%) | 493 | 35,000 |
| No-show recovery | 3,051 confirmed | 30% of predicted confirmed no-shows (A) | — | — | 107 | 25,000 |
| Day-2 friend pass + walk-ins | Day-1 attendees (70% of uniques, F) | 10% bring a new friend (A) + 150 walk-ins (F 125) | — | — | 345 | 15,000 |
| **Total** | **42,278** | | **3,417** | 78.8% | **3,145** | **2,65,000** + ₹35,000 reserve |

Reconciliation: registered attendees 2,693, plus 107 recovered, plus 345 Day-2 and walk-ins, gives **3,145**. Confirmed = 3,417 × (2,500 / 2,800) = 3,051 (F confirm share 89.3%).

**Stretch (same ₹3 L, reserve released):** 60 colleges × 4 clubs, 80 ambassadors × 13 regs, k = 0.28, 45% no-show recovery, 15% Day-2 friend rate, 250 walk-ins, paid retargeting cut to ₹20k. Result: **4,875 attendees at ₹62 each**.

**Capacity:** peak day ≈ 70% of uniques (2025: 1,430 / 2,050, F). That gives base 2,194 and stretch 3,401, against an assumed venue capacity of 4,000 per day (A).

**Downside:** squad sign-up at 15% gives **2,638**. If referrals also stay at the 2025 k, it gives **2,478**. That is still +21% vs 2025.

### Prioritisation framework (RICE-style)
`score = incremental attendees (base, vs that channel's 2025 result) × confidence ÷ effort (person-weeks)`

| Rank | Bet | +Base | +Stretch | Confidence | Effort | Score | Budget ₹ per incremental attendee |
|---|---|---|---|---|---|---|---|
| 1 | Club Squad Passes | +583 | +1,199 | 0.8 | 6 | 77.7 | 120 |
| 2 | Check-in referrals | +218 | +606 | 0.8 | 3 | 58.1 | 161 |
| 3 | Day-2 friend pass + walk-ins | +220 | +563 | 0.4 | 2 | 44.0 | 68 |
| 4 | No-show recovery engine | +107 | +161 | 0.7 | 2 | 37.4 | 234 |
| 5 | Ambassadors 2.0 | +172 | +442 | 0.7 | 4 | 30.1 | 291 |

**How confidence was set:**
- 0.8 where the 2025 channel shows the mechanic working (College Partnerships, Referrals).
- 0.7 where evidence is mixed or the channel is new (WhatsApp replacing a failed email channel; ambassadors at ₹108).
- 0.4 where the behaviour was never observed (bringing a +1 friend).

Gross bet-driven gain is +1,300. Cutting paid prospecting and paid creators loses 324 attendees. Net change: 3,145 − 2,050 = **+1,095**.

**Rejected:** broad paid prospecting (₹274 per attendee), paid creator fees (₹337), email nurture (+0.2 pts), celebrity headliner (consumes the budget and can't be measured), print/OOH (no attribution path).

### Thresholds (Slide 3)
Scale/change/stop thresholds are pre-committed per bet, for example:
- Squads: ≥22 regs per college to scale, <12 to stop.
- Referrals: k ≥ 0.20 to scale, <0.12 to stop.
- No-show engine: ≥ +5 pts vs a 10% holdout to scale, < +2 pts to stop.

The Growth Center evaluates each bet against live proxy data (**Decide → Strategy bets**).

---

## 4. The Growth Center (product)

| Rubric area | What it does | Where |
|---|---|---|
| **Measure** | Full funnel: anonymous events → identified people → registrations → confirmed → verified attendees. Targets vs actuals (the target version in force at the date), budget vs spend, cost per stage, projections to event day | Overview, Campaigns |
| **Diagnose** | Cost-vs-show-rate map, stage-conversion heat table (bottleneck per campaign), weekly trends, status mix, engagement-signal lift (labelled correlational), lead-time show rate, attendance-quality checks | Diagnose, campaign drawer |
| **Decide** | Rule-based SCALE / FIX / STOP / HOLD with numeric reasons (pre-event: leading indicators; post-event: actuals), editable thresholds and assumptions, budget what-if simulator, the 5 bets against their guardrails, Bengaluru plan model | Decide, Bengaluru plan |
| **Execute** | Create/edit campaigns (status, budget, owner, dates), edit/add/delete daily spend & activity records, change registration status (appended as a new history version, so earlier snapshots don't change), edit targets, Kanban tasks with owners/deadlines/overdue flags and drag-and-drop, full audit log, undo, export/import, **import a modified workbook** | Campaigns, Tasks & actions, Data |
| **AI Growth Analyst** | See §5 | Right-hand panel |
| **Time machine** | Every view and the analyst can be replayed "as of" any date, with no future leakage | Top bar |

Persistence: a shared JSON file when running on the Node server, the `db` capability in the claude.ai Artifact, or browser storage when hosted statically. The original dataset is never modified. Edits are an "overlay" that can be undone, exported or reset.

---

## 5. AI Growth Analyst: how it avoids being decorative

- **Grounded by construction.** The model gets **17 tools** that call the same tested engine as the dashboard:
  - reading: `get_overview`, `get_campaign_metrics`, `get_funnel`, `compare_campaigns`, `get_trend`, `get_decisions`, `get_engagement_signals`, `get_strategy_bets`, `get_plan`, `count_records`, `list_tasks`, `get_data_catalog`, `get_activity_log`
  - calculation and modelling: `simulate_budget_shift`, `calculate`
  - actions: `propose_task`, `propose_campaign_update`

  The system prompt forbids stating numbers that didn't come from a tool, and all arithmetic goes through `calculate`, a safe parser with no `eval`.
- **Current data.** Tools read the live overlay, so edits, imports and the as-of date change the answers immediately.
- **Diagnosis and recommendations** use the decision rules, bottleneck detection and the simulator. Answers are structured as Evidence, then Assumption, then Recommendation.
- **Execution with confirmation.** `propose_task` and `propose_campaign_update` only render a confirmation card (Confirm / Edit / Dismiss). Confirmed actions are saved, logged with `actor: ai`, and reported back to the model so follow-ups stay coherent.
- **Uncertainty.** `get_data_catalog` lists what the data does not contain: demographics, colleges, prices or revenue, capacity, surveys, holdouts, Day-2 redemptions. The analyst says when the data can't answer and what to collect instead. Pre-event it refuses attendance-based analysis and offers leading indicators.
- **Transparency.** Each answer has a "Data used" trace showing every tool call with its inputs and outputs.
- **Providers:**
  - Claude via the claude.ai Artifact `sample` capability (the live link).
  - Claude via the server, using the official `@anthropic-ai/sdk`, model `claude-opus-5-5`, with the server-side refusal fallback enabled and the key kept server-side.
  - Gemini via the server (free Google AI Studio key).
  - An **offline analyst**: a deterministic intent and entity parser over the same tools, with follow-up memory. It keeps the product functional with no API key.

**Demonstrated workflow:** "Where is the funnel leaking?" → "Which campaign has the worst cost per attendee?" → "why?" → "create a task for that" → **Confirm** → the task appears on the board, owned by the campaign owner and logged as an AI action. Tested in the browser.

---

## 6. Testing & verification

`cd growth-center && npm test` runs **34 tests**, all passing.

- **Engine (12):** totals and per-campaign funnel equal the pandas audit; deduplication; the target switch on 15 Mar; no future leakage; edits flow into analytics; decisions; calculator safety; simulation; queries; engagement lift; weekly roll-up.
- **Analyst (22, including 6 regression tests from the ECC code review):**
  - tool totals
  - campaign resolution (including unknown names)
  - status, ranking, follow-up "why?", comparison, counts with filters, exact arithmetic
  - what-if labelled as a model
  - honest refusals (gender, colleges, revenue)
  - task proposal without a write; "create a task for that" from memory; pause proposals
  - **changed data:** +₹60k on Referrals flips its verdict
  - **time travel:** "as of 29 Mar" gives a pre-event projection
  - task listing; no hallucination on off-topic prompts

Browser QA (Chrome):
- All 7 views render with no console errors.
- A spend edit updated totals (₹2.74 L → ₹3.24 L), was saved to the server, and Undo restored it.
- Time machine at T-14.
- The full analyst workflow including Confirm.
- Static build (`dist/index.html`) in pure-browser mode.

Code was also reviewed by ECC's `security-reviewer` and `code-reviewer` agents (§7).

---

## 7. Tools, ECC components and what was reused

Built with **Claude Code (Claude Opus 5.5)** and the **Everything Claude Code (ECC) plugin v2.2.3** (`affaan-m/ECC`):

| ECC component | Used for |
|---|---|
| `product-lens` skill (ICE/RICE prioritisation) | Bet scoring framework |
| `frontend-slides` skill (viewport-fit, one-pager mode) | The 3-slide deck (fixed 16:9 canvases, PDF via Chrome) |
| `frontend-design-direction` skill | Growth Center design contract (operator tool: dense, calm, state chips) |
| `dataviz` skill + its validated palette | Chart forms, no dual axes, labelled status colours, direct labels |
| `claude-api` skill | Correct Messages API tool loop, model choice, SDK use, refusal fallback |
| `market-research` approach | Sourced city facts; assumptions labelled where sources were missing |
| `security-reviewer`, `code-reviewer` agents | Independent review of the server, escaping and engine/analyst correctness |
| `verification-loop`, `browser-qa` practices | Test suite + in-browser checks |
| GateGuard fact-forcing hook (active) | Forced stating purpose and evidence before every new file |

Libraries and assets:
- **SheetJS 0.20.3** (Apache-2.0), vendored from the official CDN for Excel import. Inside the Artifact it falls back to cdnjs 0.18.5 because of the CSP.
- **esbuild** for the single-file builds.
- **@anthropic-ai/sdk** on the server.
- IBM Plex fonts (Google Fonts).

Everything else (engine, charts, UI, analyst) was written for this project. Canva reference: the previous year's shortlisted deck. I reused its visual grammar (blue header bar, dense grids, dashed callouts, score tables, section tabs), not its content.

---

## 8. Setup

```bash
cd growth-center
npm install                      # SheetJS, esbuild, @anthropic-ai/sdk
npm test                         # 34 tests
npm start                        # http://localhost:5173 (shared workspace in data/state.json)
# AI with Claude:  ANTHROPIC_API_KEY=... npm start     (optional ANTHROPIC_MODEL, default claude-opus-5-5)
# AI with Gemini:  GEMINI_API_KEY=...   npm start     (optional GEMINI_MODEL, default gemini-2.5-flash)
# Without a key the offline analyst is used automatically.
npm run build                    # dist/index.html (standalone) + dist/artifact/ (claude.ai page)
npm run build:seed               # rebuild data/seed.json from the original workbook
python analysis/model.py         # rebuild data/plan.json (target model)
```

**Static hosting** (Vercel, Netlify, GitHub Pages): deploy `growth-center/dist/` as-is. Data then saves per browser.

**Re-export the deck PDF** (after adding your name):
```bash
"C:/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --no-pdf-header-footer --virtual-time-budget=8000 --print-to-pdf=deliverables/CampusFest-Attendee-Growth-Strategy.pdf deck/index.html
```

**Testing with changed data:** edit values in **Data** (spend, statuses, targets), or **Import modified workbook** with the same sheet names. Then ask the analyst again. Use **Reset all edits** or **Restore original** to return to the RISA data.

---

## 9. Known limitations

- **Attribution** is the dataset's own: first-touch for identified people, and the registration source for registrations and attendance. There is no multi-touch model, and correlational signals are labelled as such.
- **Projections** before the event use a run-rate plus a show-rate prior (75%) and a walk-in prior (100). Both are editable assumptions. The budget simulator uses an assumed diminishing-returns curve (outcome ∝ spend^0.7), calibrated per campaign.
- **Bengaluru plan reach and sign-up rates are assumptions.** Show rates come from 2025. The 2025 campaigns act as *proxies* for the new mechanics until the new edition produces its own data.
- **Artifact link:**
  - Viewers need at least "can interact" access to save to the shared workspace. View-only visitors' edits stay in their own session.
  - The Claude analyst asks each viewer for consent once.
  - Imported workbooks are kept in the viewer's browser, not shared.
- **Offline analyst** handles a broad but finite set of question types. For truly open-ended questions, use a Claude-backed mode.
- **Local server** listens on 127.0.0.1 only and rejects cross-site writes. It is a single-user demo server with no authentication.
- Not built: authentication or roles beyond the hosting platform's; a live ad-platform integration (the assignment says one isn't required).
