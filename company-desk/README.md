# GK Company Desk

A userscript for Torn PDA and Tampermonkey. Only verified Grassy Knoll [14821] directors see private tools, and only for their own company. Everything is read through the official Torn API. Nothing is clicked, bought, moved, trained or paid by the script.

## Install

- **Tampermonkey (desktop):** open the [raw script](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/gk-company-desk.user.js) and accept the install. Updates arrive automatically from this repository.
- **Torn PDA:** copy the raw script into a new userscript entry, set injection to END, save and reload. If you already have Company Desk 4.0.0, replace that entry's text instead (back up the train ledger first). `npm run build` also makes a copy-and-install page in `company-desk/dist/`.

Directors: read the [director guide](GUIDE.md).

## Files

- `../gk-company-desk.user.js`: the script (source of truth; the update URL points here)
- `company-desk/tests/`: `npm test` runs offline unit tests (invented data) and Torn PDA compatibility checks; CI runs them on pull requests
- `npm run ui`: drives the real script in Chromium at phone width against simulated API responses, as director and as member (needs Playwright)
- `npm run upgrade-check`: records a train sale with 4.0.0, opens the same browser profile with the current script, and checks the debt and payment are unchanged

Offline tests prove the logic does what it says. They do not prove every Torn industry returns the fields we expect. Use **Reports → Diagnostics** on a live company for that. It lists which fields arrived, with no names, IDs or money, so it is safe to paste in faction chat.

## 4.7.3 changes

- Bug reports cap the **What happened?** note at 1,000 characters and diagnostics at 8,000 characters so Discord accepts the payload.

## 4.7.2 changes

- **Report a bug** can send redacted diagnostics to Discord in one tap. Copy and Torn Mail remain as fallbacks. Company field diagnostics in Reports are unchanged.

## 4.7.1 changes

- **Report a bug** copies redacted diagnostics, shows the report, and can prefill Torn Mail to OGChigs [2133812]. Company field diagnostics in Reports are unchanged.

## 4.7.0 changes

Cleaner screens, better estimates, and records that survive a lost phone.

- **Back up everything.** Reports, *Backup and exports* writes one file with the train ledger, recorded closes, profit tracker, company news, forecast record, trials and preferences. *Load a backup* merges into what is already on the device (matched by IDs and dates; reversals stay reversed), so it restores a device and also joins a phone and a PC. Train-only backups from earlier versions still load. Today reminds you weekly.
- **Stock cover and overstock.** The Stock table shows days of stock (in hand plus on its way). Over 30 days of sales (or 4× your coverage setting) is marked as too much, with the cash tied up beyond your coverage. When storage is full and a product is running out, Today says so first.
- **Buyer reminders on Today.** Money unpaid for 2+ days, and weekly or monthly deals ending within 3 days, each with a *Message* button (renewal message for ending deals).
- **Wages on the Team tab.** Wage per day and wage per effectiveness point for each employee, plus wages as a share of daily sales. For comparison only.
- **Better estimates.**
  - Customers at the next close now use Torn's daily reports (kept 120 days) and the usual weekday pattern, so the price forecast can start after a couple of closes instead of waiting for many.
  - Next star: weekly sales come from Torn's daily reports, so the trend is known from the first read; growth is the slope over up to 8 weeks, so one odd week moves it less. It gives the days to the lower range and to the middle of the next star, and a table of typical weekly sales and customers at each star for your type, read live from Torn once a week (one call).
  - A price above the retail price is flagged, with the education that allows it.
- **Removed or moved.** Break-even calculator (the forecast covers it); separate same-type comparison (now the star table); closed-reports table (now a CSV in Backup and exports); source-tag paragraph, help and company specials moved from Today into Reports, *Help and company reference*; Operating picture cut to the numbers you act on; Trains' daily activity folded away.

What the research found (Torn Stats guides and live analytics; the Torn wiki and forums block automated reading): stars are reviewed weekly on Sunday around 18:00 TCT, one star at a time, against companies of the same type, with a widely reported but unpublished lifetime-sales requirement; trains are one per star per day plus Trainer bonus; pricing below the retail price gains customers and loyalty slowly, and BUS2700/BUS2900 allow +10%/+5% without losing customers; popularity does not affect income; low environment can cut income by up to a third. No published per-star income figures exist, which is why the desk reads them live from Torn.

## 4.6.0 changes

- **Training a buyer counts as their delivery.** When company news shows the director trained someone who is the buyer on an open train sale, the trains are logged on that sale as a delivery (marked *from company news*), not as training on your own staff.
  - The buyer is matched by Torn ID, or by exact name when the sale has no Torn ID. The sale must be booked on or before the training day; the oldest open sale is filled first.
  - Trains beyond what the buyer is owed stay as staff training, and are picked up if you book another sale for that buyer.
  - Recording a sale also picks up training already read from news, so you can book the sale after the training.
  - If you logged a delivery to that buyer by hand on the same day, the news entry is dropped so nothing is counted twice.
  - Reversing a delivery that came from news moves it back to staff training, and it is not matched again.
  - Staff training entries now show who was trained.
- **Message buyer** replaces *Copy status message for buyer*. Torn's API cannot send mail, and the script must not send it for you. The button copies the message, opens Torn's compose page addressed to the buyer's Torn ID, and fills in the subject and text. You check it and tap Send. If Torn's page changes and the text box stays empty, paste: the message is on your clipboard.

## 4.5.0 changes

- **Company news** (read-only, Torn API v2 `company/news`, needs a Limited key). Read a few seconds after the desk opens, at most every 3 hours, and right after each close. Torn keeps news with the company, so it covers days before the current director.
  - *Daily reports* ("Sunday report: … customers … gross income …") fill the profit tracker for days before tracking began and gaps in the current week. They give sales only, so gross profit and net stay *Unknown* for those days. The first read pages back up to 400 entries.
  - *Training* ("… has been trained by the director") is logged in the train ledger per person per day. A day you already logged by hand is left alone, and a day logged from news cannot be logged again by hand, so nothing is counted twice.
  - *Staff changes* (joined, left, fired with reason, new director) from the last 3 days appear on Today, with the 72-hour recruit hold for new hires.
  - *Deposits and withdrawals* are listed in Reports, apart from profit, and never counted as sales or profit.
  - Diagnostics shows when news was read, which categories came back, and how far back the daily reports go.
- **Price forecast (Estimate)** on the Stock tab, shown next to the existing advice:
  - customers at the next close, from closes with similar efficiency, environment and ads (popularity does not affect income in Torn);
  - units per customer for each product at each price you actually charged; price response is fitted only across prices you used, and used no further than 10% outside them;
  - forecast units and sales (or gross profit in Profit mode) at today's price, and the best forecast price.
  - Each forecast is saved and scored against the close it predicted. Closes where a price changed are not scored.
  - After 5 scored closes with a typical miss of 10% or less, the forecast may suggest one price test at a time, at most 5% from today's price, through the existing controlled trial. The trial is still judged on completed reports. Until then the forecast is for comparison only, and the Stock table's *suggested* column keeps following completed-report evidence.

## 4.4.0 changes

- **Gross profit** in the Operating picture: sales minus the stock replacement cost of what sold. It shows *Unknown* when a product's cost is unknown (for example manufactured or service lines), rather than assuming zero.
- **Profit tracker** (Reports), with a toggle:
  - *Week · by day*: each close this week (Monday to Sunday, by TCT close date), the week total, and last week's total;
  - *Month · by week*: each week of this month, the month total, and last month's total;
  - *Year · by month*: each month of this calendar year, the year total, and last year's total; earlier years are listed as totals.
  - Columns: sales, gross profit, net (after wages and advertising), train $ received, and net + trains.
  - Missing closes are shown as *not recorded*, and totals say how many closes they cover. A total that includes a close with unknown cost says so.
  - *Export this view (CSV)*.
- **Next star (estimate)** in Reports, with a one-line summary on Today. Your weekly sales are compared with the lower range (25th percentile) of companies of your type one star higher, from Torn's daily company snapshot. If you are already there, it gives the next Sunday review. If not, it shows the gap per week and per day, and gives a date only when the tracker holds 3 complete weeks of growth. From the Torn wiki: stars change only on Sundays, and ranking follows performance against others of your type. Torn does not publish the rule, so this is labelled an estimate. Benchmarks are reused for up to 7 days.
- **Compact storage.** Only this week is stored day by day. Finished weeks are folded into week totals, kept for this month and last month. A week that crosses a month boundary is split, so each month adds up exactly. Older weeks are folded into month totals, kept for this calendar year and last year. Older months are folded into year totals, kept for 10 years. Train money is not stored again; it is read from the train ledger, which keeps every payment. The tracker is seeded once from the closes already saved on the device.

## 4.3.0 changes

- **Operating picture includes train sales** (Reports), from the train ledger on this device:
  - payments received over the last 7 and 30 days;
  - sales booked over the last 7 days, with units;
  - receipts per day;
  - company net plus train receipts per day, and company net plus train sales booked per day (alternatives, never added together);
  - still unpaid by buyers, and trains still owed.
- The closed-reports history and its CSV gain *Train $ received* (payments logged on that TCT date) and *Net + trains* columns.
- Train money is not company income in Torn, so it never affects stars or popularity; the desk says so.
- **Closes kept as evidence.** 4.0–4.2 kept the *last* reading of each close and set the day aside if settings differed between two openings, so acting on advice and reopening threw the day away (a live company showed "0 closes recorded"). The desk now keeps the *first* settled reading after each close, which is the one taken under the settings that produced it; a later reading replaces it only if the first could not be reconciled. Days already set aside by older versions stay set aside.
- Diagnostics and Today separate closes **saved** from closes **usable as price evidence**, with the reason any were set aside.

## 4.2.0 changes

- **Working-stat basis from the Torn wiki.** Live data showed Torn scoring every employee 1–4 points above the formula, which paused all staffing suggestions. The Torn wiki (Company page, reference 3) gives the same formula, plus a worked example that multiplies stats by 1.2 for a director with the BUS2110 education course and removes that day's stat gain. That is exactly a 1–4 point lift. The desk now:
  - first tries the documented variants (wiki formula, with or without BUS2110 ×1.2, with or without today's daily gain removed) and uses one that matches Torn within 1 point for everyone, labelled *Torn wiki*;
  - otherwise searches one company-wide stat multiplier and rounding rule that reproduces Torn for everyone, and uses it, labelled *Estimate*;
  - otherwise, if Torn is never below the formula, treats the formula as a minimum: moves must beat the employee's current Torn score by more than 2;
  - otherwise pauses and names who doesn't match, as before.
- **Diagnostics** adds the Torn − formula gap by position, which basis is in use, the sales-check breakdown (close window, lines where value = units × price, product sales as a % of daily income), stock held as a % of the storage figure, the train-bank reading against the 20 cap, and the per-train gain basis. Still no names, IDs or money.
- **Background daily close.** With a remembered (or PDA) key, the desk records the settled close once per TCT day while a Torn tab is in front, without being opened (about 4 reads). It stops as soon as you open the desk, which then takes over. Opt out in Reports, Planning preferences. The desk's own request cap rose from 6 to 12 per minute (Torn allows 100).
- **Measured, not assumed:**
  - Per-train gain is measured from close-to-close stats of an employee you trained (picked in the staff-training log), minus Torn's catalogue daily gains. It is used after 3 samples agreeing within 20%.
  - A train bank above 20 is reported as evidence against the 20 cap.
  - If you hold more stock than Torn's storage figure, the figure is read as free space instead of capacity.
- **Hiring help.** Torn API v2 `company/applications` (Limited key) gives each applicant's working stats. The Team tab scores them in every position with the same basis as your staff and compares them with your weakest current employee there, on request only (1 read).
- **Train ledger.** Today reminds you weekly to back up the ledger, and each sale has **Copy status message for buyer**.
- Tested additionally as a Law Firm director (no stock lines): `SERVICE=1` in `npm run ui`.

## 4.1.1 changes

- **No more signing in each time.** The key is typed once. With **Remember my key on this device** ticked (the default), it is saved in the userscript manager's storage (Tampermonkey) or the page's own storage if the manager has none, and the desk signs in by itself whenever it opens. On Torn PDA the desk uses PDA's key directly and stores nothing of its own.
- The 10-minute data session now refreshes itself quietly and stays on the tab you were using, instead of returning to the key screen.
- **Forget key** removes the saved key and stops automatic sign-in. A saved key that Torn rejects (incorrect or disabled), or that belongs to a player who has left GK, is removed automatically.
- The key is not encrypted on the device; it is never exported and never sent anywhere except api.torn.com. The key-storage disclosure on the key screen says so.
- `npm run key-check` drives the real script in Chromium to check: type once, reload, reopen without typing; renewal keeps the tab; Forget; rejected key dropped; Remember unticked stores nothing; PDA key signs in with nothing stored.

## 4.1.0 changes

**Today** now opens with a ranked list headed "N things to do today" or "Keep your current setup today". Each item is tagged with its source:
- **Reported**: Torn's figure.
- **Your ledger / Your reports**: recorded on this device.
- **Estimate**: this desk's model.

Items cover cash shortfalls, out-of-stock lines, a full train bank, owed deliveries (oldest booking first), staffing, addiction and inactivity penalties, the stock order, prices, advertising, any running trial, and how many closes were recorded this week. Items with nothing to change are folded into "Checked and unchanged".

**Fixes**
- **Director access:** decided only by the company profile's `director` field. Profile job text is ignored, because when it was missing a real director was shown member view.
- **Repeat trials:** a price or advertising step that was trialled within 90 days is not suggested again, whatever the outcome (inconclusive, interrupted or archived). 4.0.0 only remembered trials that finished "complete", and only for 30 days.
- **Staffing messages:** suggestions pause by naming the employee and the reason: Unassigned, unknown position, missing stats, or "Torn 82 / model 79". The table marks gaps over 1 point with ⚠.
- **Equal-requirement positions:** a position whose two required stats are equal is now scored instead of blocking the whole team. It is excluded from training only, because the +50/+25 split is ambiguous there.
- **Service industries:** a company with no purchasable stock says "nothing to order" instead of "unverified".
- **Native form autofill removed.** It set values without the page noticing, so what Torn submitted could differ from what the director saw. "Copy order list" remains.
- **Key passing:** v1 calls send the key as `key=` (the only form Torn documents for v1). v2 calls use the `Authorization: ApiKey` header (documented for v2).
- **Catalogue shapes:** the catalogue loader accepts both the v1 and v2 layouts.
- **Phone layout:** the header Close button was clipped at phone width, and table headers broke mid-word. Members' bottom bar no longer has empty slots.
- **Preferences:** saving no longer resets the advertising cap. The cap is now editable.

**New**
- **Torn API terms disclosure** on the key screen: data storage, data sharing, purpose, key storage and key access level.
- **Plain-language Torn API errors** (for example, a key whose access level is too low says a Limited key is needed).
- **How to use this desk** guide on Today, and a Pricing Strategy education setting in Planning preferences.
- **Update URL**: Tampermonkey installs update automatically from this repository.
- **Storage limit:** the order respects Torn's reported storage figure.
- **Train bank tracking:**
  - "Bank now" = last Torn reading minus deliveries and staff training logged since.
  - A full-bank warning (20/20).
  - A "deliver now" list.
  - A staff-training log, used to measure real generation per close from bank readings on either side of a close.
  - The measured figure replaces the estimate once available.
- **Training opportunity cost:** shows what the free trains would sell for, based on your own sales from the last 60 days.
- **Peer benchmarks** add 25th and 75th percentiles and one sentence placing your weekly sales. They show the next star level's median as what those companies earn, never as a promotion threshold.
- **Diagnostics panel.**

## What we know, assume, or don't know

| Topic | Status | Source |
|---|---|---|
| v2 `Authorization: ApiKey` header; `key=` query | Documented | Torn v2 OpenAPI spec; api.html |
| v1 accepts the header | Unknown, so not used | Not in any doc we could read |
| `/v2/company/snapshot` CSV with `type, rating, weekly_income` | Documented | v2 spec |
| Rate limit 100 requests/min per user | Documented | api.html (desk self-limits to 12/min) |
| `v2/company/applications` with applicant `stats` (manual_labor, intelligence, endurance) | Documented, Limited key | v2 spec |
| v2 employee `effectiveness` parts: working_stats, settled_in, book, merits, director_education, management, wrong_gender, addiction, inactivity, total | Documented field names | v2 spec (no descriptions) |
| v1 field names (`trains_available`, `advertising_budget`, `effectiveness.working_stats`…) | Long-standing, not confirmed in docs | Same names used by other published director scripts; check with Diagnostics |
| Catalogue per-position gains | Documented as **daily** gains from working | v2 spec `daily_gains`; not per-train gains |
| +50 main / +25 second stat per train | **Torn wiki** | Your own measurement (3+ agreeing samples) replaces it if it differs |
| No training for a new hire for 72 hours ("Recruit" status) | **Torn wiki**; GK keeps the 3-day hold | Patch #187 changed the 3-day restriction to 72 hours |
| Working-stat score formula: per stat FLOOR(MIN(45, 45/req×stat) + MAX(0, 5×log2(stat/req))) | **Torn wiki** | The desk's code reproduces the wiki's worked example (104) in a test |
| BUS2110 multiplies employee working stats by 1.2; Torn scores stats from before the day's gain | **Torn wiki** worked example | Detected automatically when it matches all staff |
| Trains per close = stars + round(sum of Trainers' effectiveness / 100) | **Torn wiki** (0.1 train per 10 effectiveness) | Measured generation is still shown when available |
| 20-train bank cap | **Torn wiki** ("can now save up to 20 trains") | A reading above 20 is still flagged |
| Company day closes about 18:00 TCT, results can take up to 15 minutes | **Torn wiki** (Closing Hour) | Desk ignores readings 17:45–18:20 |
| Storage figure = total capacity | **Assumption**, checked | v2 names it `upgrades.storage_capacity` (no description). Read as free space if stock held exceeds it |
| Peer income → star promotion | **Unknown**; Torn does not publish it | Shown as a benchmark only |

## Ideas taken from published director scripts, and what we left out

We read two Greasy Fork director scripts for ideas. No code was copied: one is "All Rights Reserved", and we rewrote everything in our own style either way.

- **Pythagoras Project CIS** (all rights reserved; ideas only).
  - Ideas adopted: storage-capped ordering, a 3-day new-hire hold, flagging addiction and inactivity penalties, and nudging directors to sync daily.
  - Different by design: that tool syncs through its author's own server. GK Desk keeps the key on the director's own device and never contacts any server but api.torn.com.
- **Assistant Director** (MIT).
  - Confirmed v1 key passing via `key=`.
  - Left out its retail advisor. It raises or lowers prices from one day's sell-through using a fixed "elasticity", which is the evidence-free price-raising GK has ruled out.
