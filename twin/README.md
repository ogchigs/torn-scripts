# Angler — Torn Warrants & Arrests

Angler is a Deepwater Services userscript for Torn that estimates a player's **Detective Agency wanted reward** (the warrant paid when a Deputized Detective Agency employee chooses **Arrest**). It shows the estimate on three pages:

- **Advanced Search / User List** (`page.php?sid=UserList`, `loader.php?sid=UserList`): scan the visible players, then filter and sort them by estimated warrant.
- **Player profiles** (`profiles.php?XID=...`): a card with the full estimate, crime-skill clues, and any regular player bounties (listed separately from the arrest warrant).
- **Attack page** (`page.php?sid=attack&user2ID=...`, `loader.php?sid=attack&user2ID=...`): a small banner with the estimated warrant range, so you can decide between Arrest and Leave / Hospitalize / Mug. The banner mounts in Torn's content column as a compact horizontal bar.

Angler only displays information. It never clicks, attacks, or submits anything on Torn.

## Install

- **Tampermonkey / Violentmonkey (desktop):** open the [raw script](https://raw.githubusercontent.com/ogchigs/torn-scripts/main/twin.user.js) and accept the install. Updates arrive automatically from this repository. Click **API Key** or **Set Torn API Key** in the Angler panel, or use the Tampermonkey menu item **Set Torn API Key**. Paste your own **Public** Torn API key, then Save. If no key is saved, Angler also shows a **Set Torn API Key** prompt on Torn pages.
- **Torn PDA (phone):** go to **Settings → Advanced Browser Settings → Manage Scripts → +**, paste `twin.user.js` (or the raw script text) and save. Leave the key field in Angler's Settings blank. If Torn PDA fills in its API key placeholder, Angler uses that key. Otherwise, paste a key in Settings.

Your key is stored only in your browser or Torn PDA (userscript storage, or localStorage as a fallback). It is sent only to `api.torn.com`. The script has no external dependencies and loads nothing from a CDN.

Angler is the Deepwater Services name for this script. The file stays `twin.user.js`, and existing TWIN storage keys are unchanged, so saved API keys, settings, cache, and saved targets carry over. If you tried an earlier build under a still older name, Angler copies those saved settings, cache, and key over the first time it runs.

## User List features

- **Scan Visible / Pause / Stop**, with progress such as `Scanned 6/6 · Skipped 2 non-Okay · Skipped 2 Jail/Fed · 18/90 req/min · Cache hits: 0 · Deep-checked 3`. Auto-scan progress says **Auto-scanning**; a background tab shows **Paused (tab in background)**.
- **Auto-scan** (on by default): a checkbox next to Scan Visible, and the same setting in ⚙ Settings. Changing either saves immediately. When it is on, a Public key is set, and this tab is focused, Angler scans the visible User List after the list first attaches and whenever pagination or search filters change the set of player IDs. It reuses Scan Visible, so cached rows cost 0 calls. Turning Auto-scan off stops an auto-started scan and starts nothing new. Auto-scan never runs on profile or attack pages.
- **Focus rule:** if the tab is in the background (`document.hidden`), Angler does not start Auto-scan and does not send API calls. Work pauses until the tab is focused again. Angler does not send notifications, play sounds, flash the title, or focus the window.
- **Stop** during Auto-scan (or a manual scan) blocks Auto-scan for the current list. It starts again after **Scan Visible**, or when the list changes to a new page or filter (a new set of player IDs), or on reload. **Pause** holds Auto-scan the same way it holds a manual scan.
- Slider, sort, and filter changes never start API calls. Angler's own re-sort of the same player IDs does not retrigger Auto-scan.
- **Fast Scan** (default) uses 2 API calls per Crimes 2.0 player. Uncheck it for a Full Scan, which uses 4 calls per Crimes 2.0 player. **Skip <1d Jail** uses only 1 call for Crimes 2.0 players jailed within the last day. Crimes 1.0 Fast Scan stays at 1 call.
- **Warrant range slider** with two handles and stepped stops: $0, $50k, $100k, $150k, $200k, $250k, $350k, $500k, $750k, $1M, $1.5M, $2M, $3M, $5M, $7.5M, $10M, Any. For example, you can set **$500k – $1M** or **$750k – $2M**. A live readout shows the current range, and **Reset** returns it to Any. Players you haven't scanned yet stay visible while a range is set. Scanned Crimes 1.0 players with a mid estimate take part in the slider. Players in Jail or Federal are hidden while a range is set. On phones, a tap or drag anywhere on the slider track moves the nearest handle. If both handles sit on the same stop, drag direction chooses which handle moves.
- **Sort**: Original order, Est. Warrant (high to low or low to high), Days Since Jail, Offenses Since Jail. Crimes 1.0 rows with a mid estimate sort with everyone else.
- **Filters ▾**: a compact toolbar button opens a mobile-friendly dropdown. The button shows **Filters (N)** when N filters are active. The panel is placed inside the viewport, including when the button wraps to the left on a narrow phone screen. The panel closes when you tap **Filters ▾** again or click outside it. Changing a filter never starts API calls.
- Inside **Filters**: **Okay Only**, **Hide Traveling / Abroad** (default on), **Hide Not Worth It**, **Hide Crimes 1.0**, **Hide Recently Arrested** (default on), **Time since last jail**, **Hide inactive over 30 days** (default on), and **Hide under 50 crimes in 7 days** (default on). Hide Not Worth It uses the tier, including Crimes 1.0 recent-jail rows. **Reset Filters** restores the defaults in one tap. Filter choices are saved in Settings and combine with the warrant slider.
- **Hide under 50 crimes in 7 days**: on/off, default on. The saved on/off choice is kept. For Crimes 2.0 players, Angler requests historical `criminaloffenses` and `vandalism` at now minus 7 days. The value returned for that timestamp is the value as of then. Each stat's `timestamp` is the day that stat last changed, not a snapshot date, so a very old stamp still counts. The figure is the rise in `criminaloffenses` minus the rise in `vandalism`, so graffiti and arson do not count. A figure under 50 hides the player. Exactly 50 stays visible. Torn omits a stat when its value is 0. If a successful response has `criminaloffenses` and no `vandalism` entry, vandalism is 0 on both the current and historical side. A missing snapshot, failed request, `personalstats` null, or missing `criminaloffenses` stays visible. Crimes 1.0 players are exempt. Cached results from the old rule are recomputed. The extra call uses the existing API queue. It is skipped when the toggle is off or another filter already hides the player. Turning the toggle off shows those players again without a new search. The lookup is reused for the rest of that UTC day unless the current counts change.
- **Hide Recently Arrested**: a script cannot see another player's warrant, but an arrest resets it. When you tap **Arrest** on an attack page, Angler remembers that target id on this device and hides the player from search for the same window as before (until two UTC midnights after the tap, plus 2 hours, and never longer than 48 hours). It only watches the tap. It never clicks, submits, or changes the attack page. It only knows arrests made on that device after this version is installed. Faction arrests and arrests made on another device are not included. Turn the filter off to see the arrest note on the row instead.
- **Time since last jail**: Any, 2+, 7+, 14+, 30+, 60+, 90+, or Never jailed only. It uses days since the last jail reset from Torn's jailed snapshot. Never-jailed players pass every day minimum. Unscanned rows stay visible until scanned. Currently jailed players drop out when a day minimum or Never jailed only is set.
- **Hide inactive over 30 days**: on/off, default on. It hides only scanned players whose freshly fetched Torn `last_action` is more than 30 days ago. It never hides active players. A cached `last_action` timestamp is still shown, with **(cached)** when the fetch is older than 15 minutes. A stale value is not used to hide anyone. If the cache has no timestamp, or the fetch is older than 15 minutes, Angler makes one Public `profile` call to refresh it. If last activity is still unknown, the badge says **Last active: unknown** and the filter does not hide that player.
- **Pre-filter before API calls**: players shown as Jail or Federal are never called (their warrant has reset). When **Hide Traveling / Abroad** is on, Traveling and Abroad rows are skipped before any API call and hidden from the list, even if Okay Only is off. When **Okay Only** is checked, Hospital, Traveling, Abroad, Jail, Federal, Fallen, and other non-Okay rows are also skipped before any API call, and the skipped counts appear in the progress line. Click a skipped row's badge to scan it anyway.
- **Auto-Deep-Check hits** (on by default): during Fast Scan, when a Crimes 2.0 player's first estimate falls inside the slider range (or is at least $100k when the slider is Any), Angler automatically makes the 2 extra calls. These load the reset-day crimes and all 13 Crimes 2.0 skill levels. The estimate is then recomputed with the skill tiebreakers, and the list is filtered and sorted again. For example, a player whose Vandalism is really Graffiti can drop out of the range. Crimes 1.0 rows are never queued for Auto-Deep-Check.
- **Saved Targets**: each scanned row, and the profile card, has a ☆/★ button. The **★ Saved Targets (N)** drawer in the toolbar lists saved players across search pages and reloads. Each entry shows the tier, a **C1.0 est.** marker for Crimes 1.0, name (linked to the profile), an **Attack** link (`page.php?sid=attack&user2ID=...`), the estimated range, days since jail, offenses since jail, and when it was saved. Each entry has a × to remove it, and **Clear All** empties the list. Entries are sorted by estimated warrant, highest first.
- Each row's badge shows the tier, the range and mid estimate, days since jail, offenses since jail, and last-active age. Crimes 1.0 badges also show **C1.0 est.** Click a row to open the breakdown and use **Deep Check** or **Rescan**. On a Crimes 1.0 row, Deep Check / Rescan loads the live Crimes 1.0 lifetime category totals.
- **Feedback** and **Copy Diag** sit in the User List toolbar header, on profile and attack cards, and in ⚙ Settings. Feedback copies a sanitized JSON snapshot to the clipboard, flashes **Diag copied!**, and opens Torn mail compose to `OGChigs [2133812]` in a new tab. Copy Diag copies the same snapshot without opening mail and flashes **Copied!**; the snapshot is never shown on screen. The Torn API key is never included.

## How the estimate works

The Crimes 2.0 model was calibrated on real warrants, then re-checked against a 69-arrest calibration backtest.

1. The `jailed` personal stat carries the date of the daily snapshot (00:00 UTC) when it last changed. That gives the last-jail snapshot **J**, accurate to about ±1 day.
2. **Same-day UTC jail-snapshot guard:** if the newest `jailed` increment falls on the current UTC day and the player is **not** currently in Jail or Federal, Angler steps back to the previous jail date before estimating. That avoids a false `<2d` recent-jail / **NOT WORTH IT** ($0) reset. If the player **is** currently in Jail or Federal, the warrant is still **RESET** at $0.
3. Offenses since jail, per category: `n_c = max(0, now_c − J_c) + 0.5 × max(0, J_c − (J−1 day)_c)`. Fast Scan leaves out the reset-day half.
4. Mid estimate: `0.20 × Σ n_c × P_c`, with profit per offense of Vandalism $15,875, Theft $10,215, Counterfeiting $10,325, Fraud $47,365, Illicit Services $6,666, and Cybercrime $23,310. The flat fallback is `0.20 × $17,761 × total offenses`.
5. Range: **low = 0.55 × mid**, **high = 2.0 × mid**. Those multipliers match the cross-validated 10th–90th percentile across 69 real arrests.
6. Skill tiebreakers, once skills are loaded. Public data for another player does **not** give per-crime offense counts. `personalstats` and `personalstats?cat=crimes` give category totals (Vandalism, Theft, and so on) plus skill levels 1–100. Skills are not counts. Fast Scan has no skills, so it still uses the category averages until Deep Check, Auto-Deep-Check, or a profile load.
   - **Graffiti** sits inside Vandalism with Arson. When Arson skill is ≤ 5, those Vandalism offenses are left out of the warrant ($0). The official [Graffiti](https://wiki.torn.com/wiki/Graffiti) page says East, West, and North Side successes below reputation level 2 only add reputation. Higher reputation can pay cash, including wiki figures from $30,000 up to a $500,000 City Center unique. The API cannot see reputation or graffiti counts, so this is an inference. A high-reputation graffiti player with low Arson skill can be undervalued. Missing Arson skill is not treated as graffiti.
   - **Search for Cash** sits inside Theft with Shoplifting, Pickpocketing, and Burglary. When all three of those skills are present and ≤ 10, Theft offenses are left out of the warrant ($0). This replaces the old $2,650 Search-for-Cash theft tier. The official [Search For Cash](https://wiki.torn.com/wiki/Search_For_Cash) page lists typical cash from a few dollars up to about $4,820, plus items, and rare uniques up to about $198,000. Skill ≤ 10 is not proof that every theft offense was Search for Cash. If any of the three skills is missing, Theft keeps the $10,215 average. Any of those skills above 10 also keeps that average.
   - Counterfeiting with Forgery ≥ 20 and Bootlegging ≤ 10 uses Forgery ($20,000). Forgery ≤ 5 and Bootlegging ≥ 20 uses Bootlegging ($800). Bootlegging is **not** excluded: the wiki does not publish a cash range that shows it pays little or nothing.
   - Fraud with Scamming ≤ 5 is lowered to $6,000. That is not treated as a no-money crime.
   - Cached rows are re-estimated from the stored raw stats, so an old Graffiti or Search-for-Cash rating is not reused. A low or $0 estimate sorts to the bottom. **Hide Not Worth It** can hide it. There is no separate hide for these crimes.

**Crimes 1.0:** if call 1 has no Crimes 2.0 categories (`criminaloffenses` / v2 stats), Angler treats the player as Crimes 1.0. The same-day jail guard runs first. Days since jail then uses live now minus the resolved jail timestamp. Jail or Federal is RESET at $0. Jailed less than 2 days ago is **RECENT JAIL** with mid $0. Angler also reads the Public `criminalrecord` total. If that total is readable and **0**, the estimate is **$0**, the badge says **No crimes / no warrant**, and warrant sort puts the row at the bottom. A missing or unreadable crime record is **not** treated as zero. Otherwise the mid is the typical warrant of Crimes 1.0 players listed on Most Wanted: **$2,342,926**, with low **$1,569,760** (0.67×) and high **$4,053,268** (1.73×). That mid lands in **HIGH VALUE**. The badge shows **C1.0 est.** Crimes 1.0 players who do have crimes still use this prior, because they can hold warrants. Cached Crimes 1.0 rows from before this check are not reused until the crime total is known.

On a profile, or after you click Deep Check / Rescan on a Crimes 1.0 row, Angler also calls `GET /v2/user/{id}/personalstats?cat=crimes` (1 Public call) and shows lifetime totals as pills: `total`, `sell_illegal_goods`, `theft`, `auto_theft`, `drug_deals`, `computer`, `fraud`, `murder`, `other`, `organized_crimes`. A non-zero lifetime total does not change the warrant prior.

**Tiers:** RESET (in Jail or Federal), NOT WORTH IT (mid under $100k, or jailed less than 2 days ago), MAYBE ($100k–$500k), WORTH IT ($500k–$2M), HIGH VALUE (over $2M). A warning appears when a Crimes 2.0 player hasn't been jailed for more than 90 days.

## API usage and limits

- Fast Scan: 2 calls per Crimes 2.0 player. The first of those calls also requests `profile` so Angler can read `last_action` without an extra per-player call. Crimes 1.0 Fast Scan stays at 1 call when the combined request can also read `criminalrecord`; if that combined call fails, Angler falls back and may use 1 extra Public `criminalrecord` call. Jail/Federal rows use 0 calls. Auto-Deep-Check adds 2 calls, only for Crimes 2.0 hits that are still visible under the current filters.
- Hide Recently Arrested: no extra API calls. It uses Arrest taps remembered on this device.
- Full Scan: up to 4 calls per Crimes 2.0 player. Crimes 1.0 stays at 1 call unless you click Deep Check or Rescan.
- Deep Check / Rescan on Crimes 1.0: 1 extra `cat=crimes` call for the lifetime breakdown.
- Profiles: Crimes 2.0 up to 4 calls, plus 1 call for bounties, plus 1 `cat=crimes` call. Crimes 1.0 profiles use the jail snapshot call, the `cat=crimes` breakdown, and bounties.
- Attack page: same Crimes 1.0 estimate as the list (live Jail/Federal status still RESETS). Crimes 2.0 uses up to 4 calls. A same-day jail snapshot on a player who is not currently jailed adds 1 lookup call so Angler can step back to the previous jail date.
- Optional arrest telemetry: off by default. When enabled, a fire-and-forget POST runs only after an arrest payout is detected on the attack result page.
- Auto-scan uses the same Fast/Deep setting, 6h cache, Hide Traveling / Okay Only / Jail-Federal pre-filter, Auto-Deep-Check rules, and the shared cross-tab rolling-minute limiter (max 3 in flight).
- Requests use a rolling 60-second window shared across tabs, with 2–3 calls in flight, capped by the configured rate (45 requests/min by default, adjustable from 10 to 90). If Torn returns error code 5, Angler retries inside the same task with bounded backoff. Fatal API codes stop the scan. No request is dispatched while the tab is in the background.
- The API key is sent in the `Authorization: ApiKey` header. A query-string fallback is used only if the transport rejects the header. The key is never logged.
- Results are cached locally for 6 hours by default. Cached Crimes 1.0 rows are re-estimated from the stored call-1 raw stats with no extra calls. Cache writes are batched. **Clear Cache** is in Settings.
- Moving the warrant slider only filters and sorts rows already on the page. It never starts Auto-Deep-Check, Auto-scan, or clears Stop.

## Torn API Terms of Service

| Topic | Angler |
| --- | --- |
| Data Storage | Local by default (browser/Torn PDA storage for cache & saved targets). If you opt in and set a collector URL, anonymized arrest calibration payloads are stored on that collector. |
| Data Sharing | Nobody by default. Optional anonymous arrest telemetry only if you turn sharing on. |
| Purpose | Personal use — estimating Detective Agency warrant rewards. Optional telemetry is used solely to calibrate Angler warrant accuracy. Angler may automatically scan the visible User List; you can turn Auto-scan off. |
| Key Storage | Stored locally only; sent only to `api.torn.com` |
| Key Access Level | Public |

The same table is shown in Angler Settings, where the API key is entered.

**Optional anonymous telemetry (off by default):** Settings includes `shareTelemetry` (default off) and `telemetryEndpoint` (default empty). The disclosure next to the toggle states:

- **Data shared:** only anonymized arrest calibration payloads (`target_id`, `arrest_ts`, `actual_payout`, `pre_arrest_crime_deltas`, `days_since_jail`, `skills`, `crime_version`, `script_version`). Never the user's API key, username, or private logs.
- **Data storage & purpose:** used solely to calibrate Angler warrant accuracy.

Angler calls `api.torn.com` for Torn data. It does not click, attack, or submit anything on Torn. **Feedback** opens Torn's in-game mail compose page in a new tab when you click it. A collector template for the optional telemetry endpoint is in `twin/collector/`.

## Caveats

- These are **estimates**. The Arrest option also depends on a hidden eligibility check, so a high estimate doesn't guarantee that Arrest will appear.
- Crimes 1.0 estimates are **low confidence**. Torn's API has no Crimes 1.0 crime history for the warrant model, so Okay players jailed at least 2 days ago get the typical Most Wanted Crimes 1.0 warrant ($2.34M mid, leave-one-out median error 26%, range 0.67×–1.73×). That number is not based on this player's crimes. Lifetime `cat=crimes` totals, when loaded, are display-only.
- A long stretch without jail can hide warrant resets from critical failures (claimed but unconfirmed), which would make the Crimes 2.0 estimate too high.
- "Latest" stats come from the last daily snapshot, so crimes from roughly the last day may be missing.
- Calibration used high-value listed targets ($1.5M–$10.7M). Accuracy for small warrants is unknown.
- Status detection on the User List relies on Torn's status icons. Check it on live Torn, including touch-dragging the slider in Torn PDA.
- Angler matches every `torn.com` page so desktop Tampermonkey can still inject when query-string `@match` rules fail, and so in-page navigation can start the panel. Outside Advanced Search, profiles, and attack pages it shows nothing and makes no API calls.
- Hide Recently Arrested only knows Arrest taps on this device after install. Real attack-page markup was not available to verify, so detection looks for a short **Arrest** label on the tapped control and ignores result text such as Arrested.
- Graffiti and Search for Cash cannot be counted from Public data. The skill inference can miss a mixed record, and it can undervalue a high-reputation graffiti player. Crimes 1.0 records do not separate these crimes, so the Crimes 1.0 prior is unchanged.

## Report a bug and Copy Diagnostics

**Report a bug** copies a redacted plain-text diagnostics report, shows that report in a dialog, and lets you type an optional **What happened?** note. **Send to Discord** posts the redacted report. **Copy diagnostics** and **Open Torn Mail to OGChigs** at `https://www.torn.com/messages.php#/p=compose&XID=2133812` stay available if send fails. If Torn Mail compose to that ID opens within 3 minutes, Angler fills the subject and body. **Copy Diag** still copies the older JSON snapshot without opening mail. `hasApiKey` / `key_configured` are booleans only. The key value, `key=` query parameters, tokens, cookies, and webhook URLs are stripped before copy or send.

## 1.9.6 changes

- Bug reports cap the **What happened?** note at 1,000 characters and diagnostics at 8,000 characters so Discord accepts the payload.

## 1.9.5 changes

- Saved-target **Attack** links use Torn's current `page.php?sid=attack&user2ID=` address.

## 1.9.4 changes

- **Report a bug** can send the redacted diagnostics to Discord in one tap. Copy and Torn Mail remain as fallbacks.

## 1.9.3 changes

- Attack-page warrant banner mounts in `.content-wrapper` instead of `#mainContainer`, so it stays a compact horizontal bar and does not stretch into a full-height left column on `page.php?sid=attack`.
- Banner CSS keeps a content-sized height on desktop and Torn PDA, and **Report a bug**, **Copy Diag**, and **API Key** stay on the bar.

## 1.9.2 changes

- **Report a bug** replaces the old Feedback link. It copies redacted diagnostics, shows the report, and can prefill Torn Mail to OGChigs [2133812].

## 1.9.1 changes

- Tampermonkey and Violentmonkey installs can save a Public Torn API key from the Angler panel, a **Set Torn API Key** prompt, or the userscript menu.
- An unreplaced Torn PDA placeholder is treated as empty, so desktop installs are not treated as already keyed.
- Torn PDA still uses the injected key when no manual key is saved.

## 1.9.0 changes

- Renamed from TWIN to **Angler** by Deepwater Services, matching the ocean theme used by Orca, Barracuda, and Shark.
- The userscript file stays `twin.user.js`, and `@updateURL` / `@downloadURL` still point at that file, so Tampermonkey and Torn PDA installs keep auto-updating.
- Panel titles, Settings, menu commands, status text, and diagnostics now say Angler.
- Existing `twin_*` storage keys are unchanged, so the saved API key, settings, cache, and saved targets stay in place.

## 1.8.1 changes

- **Hide under 50 crimes in 7 days** uses the rise in `criminaloffenses` minus the rise in `vandalism`. A figure under 50 hides the player. Exactly 50 stays visible. If Torn omits `vandalism` because the count is 0, Angler treats that as 0. The value returned for now minus 7 days is used as-is, even when a stat's last-change timestamp is old. Old cached 7-day results are recomputed.

## 1.8.0 changes

- **Hide under 85 crimes in last 7 days** (default on) hides Crimes 2.0 players whose `criminaloffenses` rose by fewer than 85 since the daily snapshot about 7 days ago. An older snapshot still hides a rise under 85. Unknown values and Crimes 1.0 players stay visible. The snapshot is not refetched again on the same UTC day unless the current count changes.

## 1.7.2 changes

- Filters panel stays fully inside the screen on a narrow phone and on desktop, wherever the Filters button sits. Header text wraps instead of splitting the title.
- Scanned rows show last-active age from a cached `last_action` timestamp. A cache hit with no timestamp, or a fetch older than 15 minutes, refreshes `profile` with one Public call. Hide inactive over 30 days still ignores stale values, so an active player is not hidden on old data.

## 1.7.1 changes

- **Hide Recently Arrested** (default on) hides players you arrested on this device recently. It remembers Arrest taps on the attack page and makes no attack-history API calls. A Public key is enough.
- Warrant slider: the whole track accepts touch and mouse drags, not only the 28px handles. Stacked handles pick a direction from the drag, so a phone drag is less likely to stick.
- Desktop search-page load: the script matches all `torn.com` pages, routes by the current URL, follows in-page URL changes, falls back to alternate User List markup, and puts the toolbar back if the page removes it. Off search, profile, and attack pages it stays inert.
- **Hide inactive over 30 days** (default on) hides only scanned players inactive for more than 30 days. Last-active age is shown on scanned rows. Unknown or stale cached last-action values are not treated as current and are not silently hidden.
- Crimes 1.0 players with a readable lifetime crime total of 0 are estimated at $0 and labeled **No crimes / no warrant**. Missing crime records keep the prior. Old cached Crimes 1.0 ratings are refreshed until that total is known.
- Once Crimes 2.0 skills are loaded, Vandalism that looks like Graffiti and Theft that looks like Search for Cash add $0 to the warrant. This replaces the 1.7.0 $1,500 Graffiti and $2,650 Search-for-Cash weights. Fast Scan without skills still uses the category averages. Cached rows are re-estimated from stored raw stats.

## 1.7.0 changes

- Same-day UTC jail-snapshot guard: if the newest `jailed` increment is on the current UTC day and the player is not currently in Jail or Federal, Angler uses the previous jail date as the baseline instead of a false `<2d` / **NOT WORTH IT** ($0) reset. Currently jailed or federal players still **RESET** at $0. Crimes 1.0 applies this guard before the $2,342,926 prior.
- Search-for-Cash theft tier (replaced in 1.7.1): Crimes 2.0 players whose Shoplifting, Pickpocketing, and Burglary skills are all ≤ 10 used to value theft at $2,650 per offense. 1.7.1 leaves those theft offenses out of the warrant instead.
- Crimes 2.0 estimate band is now **0.55×–2.0×** mid, matching the 69-arrest 10th–90th percentile backtest.
- Opt-in anonymous arrest telemetry (`shareTelemetry`, default off) with a configurable collector URL, allowlisted payload sanitizer, and a Cloudflare Worker + D1 template in `twin/collector/`.

## 1.6.0 changes

- **Feedback** copies the hidden, scrubbed diagnostics snapshot and opens Torn mail compose to `OGChigs [2133812]` (`https://www.torn.com/messages.php#/p=compose&XID=2133812`) in a new tab.
- Feedback stays a real link (`target="_blank"`), so the mail tab opens from the click itself on mobile browsers and Torn PDA. Copy starts in that same click, using `navigator.clipboard.writeText` and the off-screen textarea fallback.
- **Copy Diag** remains a one-tap copy and does not open mail.
- **Hide Traveling / Abroad** (default on) hides Traveling and Abroad players and skips them before any API call, even when Okay Only is off. The setting is saved and included in the diagnostics snapshot.
- User List status detection treats Torn traveling/abroad icons, titles, and labels (`icon71`, Traveling, Abroad, Returning, in-flight, and destination labels such as In Mexico) as `Traveling` or `Abroad` instead of falling back to Okay.
- Compact **Filters ▾** dropdown replaces the scattered toolbar checkboxes. It includes status/type toggles, a **Time since last jail** selector (`minDaysSinceJail`, default Any), helper text, and **Reset Filters**. The jail-time filter is saved and included in the hidden diagnostics snapshot.

## 1.5.0 changes

- Compact **Feedback** and **Copy Diag** buttons on the User List toolbar, profile card, attack banner, and Settings.
- One-tap Copy Diag writes a sanitized diagnostics JSON snapshot to the clipboard and flashes **Copied!** for about 2 seconds. Diagnostics data is never rendered on screen.
- Clipboard write tries `navigator.clipboard.writeText`, then a silent off-screen textarea fallback for Torn PDA. A one-line **Copy failed** status appears only if both methods fail.
- Diagnostics include environment, settings, User List DOM counts, scan state, and a 10-entry error ring. The API key is never included.
- User List search and sort no longer swap rows in a loop: Angler ignores its own DOM writes, reorders only player rows around spacers, keeps tied estimates in a fixed order, and re-sorts at most about once per second while a scan is running.

## 1.4.0 changes

- Crimes 1.0 players are estimated from call 1: RESET in Jail/Federal, RECENT JAIL under 2 days, otherwise the Most Wanted Crimes 1.0 prior with a **C1.0 est.** badge.
- Crimes 1.0 rows with a mid take part in the warrant slider and warrant sort. Hide Crimes 1.0 is unchanged. Auto-Deep-Check never queues Crimes 1.0.
- Profile pages, and Deep Check / Rescan on a Crimes 1.0 row, load `personalstats?cat=crimes` and show the lifetime category pills. Fast Scan stays at 1 call per Crimes 1.0 player.
- **Auto-scan** on the User List (default on), with a toolbar checkbox and the same setting in Settings. It starts on attach and when the player-ID set changes, pauses in a background tab, and respects Stop / Pause / cache / rate limits.
- API Terms disclosure now mentions automatic scanning of the visible User List.

## 1.3.0 changes

- Code 5 retries stay on the same request task, with timeouts on every transport.
- Cached rows re-check live Jail/Federal status before reuse, and days-since-jail uses the current clock.
- Stop and Pause stay available during Auto-Deep-Check and abort in-flight calls.
- The User List re-attaches if Torn replaces the list, including after `popstate`.
- Status detection ignores Angler's own badges. Fast Scan cannot overwrite a Deep Check cache entry.
- Slider drags are animation-frame batched and never trigger API calls.

## Files

- `../twin.user.js`: the userscript (source of truth; the update URL points here).
- `twin/README.md`: this documentation.
- `twin/test-model.mjs`: Node tests for the model, filters, range slider, pre-filter, Hide Traveling, Time since last jail, Auto-Deep-Check, Saved Targets, Crimes 1.0, Auto-scan, diagnostics sanitizing, Feedback mail URL, User List sort stability, v1.3.0 scan/cache/rate-limit rules, the same-day jail guard, Graffiti and Search-for-Cash exclusion, calibrated 0.55×–2.0× band, telemetry sanitizer, Hide Recently Arrested, Hide inactive over 30 days, slider hit-testing, page routing, and attack-page banner mounting (`node twin/test-model.mjs` from the repository root). Calibration checks that need local research files skip cleanly when those files are absent. Recent-arrest tests use synthetic attack rows only.
- `twin/collector/`: optional Cloudflare Worker + D1 collector template (`worker.js`, `schema.sql`, `wrangler.toml.example`, `README.md`) for the opt-in arrest telemetry endpoint.
