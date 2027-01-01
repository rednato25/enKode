# DESIGN.md: enKode

This document describes the first shell; where the current one differs, the pictures in `docs/images` are right. Mode: Operate. This is a desktop tool used at the keyboard for planning, test runs, and comparisons.

## Visual world: dark editing bay

A graphite desktop window with near-black chrome and charcoal cards. One periwinkle accent marks selection and the primary action. Green means OK or done. Amber means in progress. Red means stop or danger. Small technical badges, tabular monospace figures for numbers, and Segoe UI Variable for text. The look is quiet and dense. There is no illustration. Content surfaces have no gradients, only a subtle panel or top-edge sheen. The v2 refinement raised the values for `--muted` and `--dim` to reach AA contrast.

| Token | Value | Use |
|---|---|---|
| `--bg` | `#07080b` | page behind the window (mockup only) |
| `--win` | `#0b0d11` | window body, title bar base |
| `--panel` / `--panel2` | `#0f1218` / `#12161d` | sidebar, modal body |
| `--raised` | `#161b24` | raised surfaces |
| `--line` / `--line2` | `rgba(255,255,255,.065)` / `.11` | hairlines, stronger borders |
| `--text` / `--muted` / `--dim` | `#eaeef5` / `#a5afc0` / `#8792a5` | primary / secondary / tertiary text |
| `--accent` | `#7f9dff` | selection, active tab, primary button, progress, links |
| `--accent2` | `#a78bfa` | second stop of progress and selection gradients only |
| `--accent-soft` | `rgba(127,157,255,.13)` | selected row and pill fills |
| `--green` | `#5bd39c` | done, OK, verified |
| `--amber` | `#efb25c` | running, warning, in progress |
| `--red` | `#ff7d7d` | stop, danger |
| `--focus` | `#a9baff` | keyboard focus ring |
| text | Segoe UI Variable Display, Segoe UI, Inter, system-ui | UI |
| mono | Cascadia Mono, JetBrains Mono, SF Mono, Consolas | filenames, numbers, logs, release names |

Token values match `src/styles/tokens.css`.

Type scale: title 27 / year 15; stat value 23; card title 13.5; body 12.5 to 13.5; tabs 12.5; table 12.5 mono; labels 10 to 11 uppercase with 0.1em tracking; badges 11; log 11 mono. Radii: 6 badge, 8 button and small control, 9 input and segmented control, 12 card and table, 14 window, 16 modal. Shadows: window 0 34px 90px rgba(0,0,0,.62); modal 0 40px 110px rgba(0,0,0,.75); primary button 0 6px 20px rgba(94,118,255,.32). Spacing uses a 4/8 rhythm.

## Shell and layout

- Window 1400×882, minimum 1120×720 (reference capture 1500×980 including page padding). The title bar is 46 px: a 24 px mark (gradient tile with a film-strip icon), `enKode`, context title (`Film name (Year)`), toolchain pills (`x265 Patman 4.3` and `VSView` with a green dot), settings gear, and min/max/close on the far right.
- Sidebar 306 px (296 px below 1400 px): header `Films` and white `Create film` button; search field (`Search films`, `Ctrl K`); sections `In progress (n)` and `Encoded (n)`; film items (title, year, codec tag; sub line `group, CRF x, source`; 7-segment step bar; status line in green, amber, or muted); footer with the configured work folder path. The active item has an accent-tinted card and a 3 px accent bar at the left.
- Main pane: film header (H1 and year, mono release name, badges, right-aligned status pill such as `Encoded` or `In progress`, plus `Open folder`), tab row (`Overview`, `Video`, `Tests`, `Audio n`, `Subtitles n`, `Mux`, `Encode`, `Final`: the tracks come before the encode, which runs audio and mux by itself), then screen content.
- The MOCKUP switcher bar above the window (Film Tests, Film Encode, Create film, Queue) is prototype navigation only. It does not exist in the app.
- Busy state: fields and Save remain editable while a job runs for another film. Run actions wait for the active job and show the reason. The selected film's own job locks its fields. Jobs outside the configured work folder are ignored. When the engine is not ready, editing and actions are blocked.

## The four mockup states

1. Tests: four stat cards (Recommendation CRF 18.9; Full film ~18,811 kb/s; Slope 0.1 CRF = 423 kb/s; VMAF, 5% low 87.54). Test bar with CRF input `18.5, 18.9, 19.5`, primary `Run tests`, `Add variant`, and ghost `Open in VSView`. Table `Test / kb/s / QP I / QP P / QP B / Ratio / VMAF / 5% low / Verdict` with the recommended row tinted and starred. Two cards: `Encode result, encode.json` and `Sample & files` (file chips).
2. Encode: six-step stepper (Preparation, Measure CLL, x265, RPU + inject, Audio, Mux + verify; done = accent check, active = glowing accent orb, pending = outline). Progress card (title and tech subtitle, 62.0%, bar, 3×2 stats: Frames, Speed, Average bitrate, Size, Elapsed, Remaining; tune chips and max-cll). Mono log tail. Right `Encode settings` card with a setrow list and `View full log` / `Stop`.
3. Create film: modal 850 px over a blurred backdrop with header and close; dashed dropzone with file name, detected meta line, and `Change file` link; 2-column form (Codec segmented, Tier / group segmented, Starting CRF for Transparent or Starting bitrate (kb/s) for Compact, Preset, full-width Release name); plan summary (video, audio, next step); footer with two checkboxes and `Cancel` / `Create film`. The command preview uses `--crf` for Transparent and `--bitrate` for Compact.
4. Queue: H1 and mono `queue.txt` path; `Pause after current film` and `+ Add film`; list of queue rows (index, title, sub line, thin progress bar, right-aligned ETA and state; running row amber-tinted); two explanatory cards (`How it works`, `After each film`).

## Current app labels and behavior (enKode 0.7.2)

App-owned UI copy is English. New engine, plan, state, log, helper, and compare output is English; legacy Romanian film data is accepted and translated for display where possible.

Sidebar labels are `Films`, `Create film`, `Search films`, `Compare sources`, `In progress (n)`, and `Encoded (n)`. Tabs are `Overview`, `Video`, `Tests`, `Audio n`, `Subtitles n`, `Mux`, `Encode`, and `Final`. The Create film dialog has `Codec`, `Tier / group`, `Starting CRF` (Transparent) or `Starting bitrate (kb/s)` (Compact), `Preset`, and `Release name (optional)`. **Compare sources** sits under the film search and opens a film-free dialog (`Compare sources`, `Choose videos or drop them here`, labels, `Offset`, `Name and frame on image`, `Tonemap HDR to SDR`, `Interleaved COMPARE tab`, `More options` → `Crop`, `Open in VSView`). It calls `compare_tool.py` in the configured tools folder and opens the result with the configured VSView path; it writes nothing to the film list or `film.json`.

Current app labels include `Plan step`, `Engine`, `Format`, `Bitrate (kb/s)`, `Track name`, `Track name preset`, `Language`, `Downmix`, `Done`, `Details`, `Hide`, `FLAC`, `DEE`, `Copy`, `Atmos`, `Standard`, `SDH`, `Select`, `Move up`, `Move down`, `Clear`, `Audio defaults`, `Import from source`, `Run mux`, `Mux preflight`, `Re-encode`, `Continue to encode`, `CLL mode` (`Full measure`, `Source metadata (fast)`, `Off`), `Bitrate (kb/s)` in Tests, `Apply bitrate`, and `Bitrate … applied`. The titlebar has `Tracker`, `Queue`, `Jobs`, and `Commands` controls before the Settings gear. `Jobs` opens the job-history dialog and shows an amber dot while a job is running. `Commands` opens the command palette (Ctrl+Shift+P), which searches commands and film names. The film header shows a `Next: …` button when the next workflow tab differs from the current tab. The local release database is in Tracker. Its detail view uses `Description`, `Mark uploaded`, `Clear uploaded date`, `Created`, `Encoded`, `Muxed`, `Uploaded`, `Slow.pics`, and `Folder missing`. The Overview checklist opens its tab and has a next-step button. The Subtitles row shows as done after mux with the included count. A root `compare.vpy` advances the Final next step. The Tests tab has a `Test log` bar with `View test log`. The Encode tab has `View full log`; its title shows `pass 1/2` or `pass 2/2` during 2-pass encodes, and the log follows the active pass. While a job started by the app runs for the selected film, the Audio and Mux headers show `Audio running` or `Mux running` with a `Show log` button. Queue add/remove/move/pause/resume/start remain usable during an encode. Outside the Queue page, a queue bar shows the count, current film/position/phase, live encode percent, `Open queue`, and `Pause after current`/`Resume`. A failed app-started action shows a failure bar with `Show log`, `Dismiss`, and a recovery action such as `Retry audio`, `Retry mux`, or `Open Encode`/`Open Final`. The action log dialog shows a label, a percentage, and a progress bar when the action reports progress, such as `mkvmerge` during mux or `Indexing` during compare. The Final Description card has `Edit`; its dialog uses `Edit description`, `Save`, `Cancel`, and `Discard description changes?`. The Final Slow.pics card lists captured URLs. The Final QC card uses `Current`, `Needs re-mux`, `Needs re-encode`, `Legacy final`, `No mux manifest`, `Verify final`, `Full final VMAF`, and `Verification output`. The Subtitles tab has `Include` as its select-all header and `Remove` with confirmation; the Remove column is pinned right. Its language field offers ISO 639-2 and common BCP 47 suggestions and its Name field follows the language code unless custom text was entered. Tests has the single `Open in VSView` action, plus the Compact `Bitrate (kb/s)` / `Apply bitrate` controls. Settings has an `Audio defaults` tab for Small and Clear DEE bitrates, conversion selectors, and commentary AAC, plus an `About` tab with the app version, engine commit, repository link, and GitHub Release update controls. Mux and auto-chain preflight use a readiness banner, colored tile status dots, manifest cards, and a film-check status badge. The film header and tab row stay fixed; action headers and the subtitle filter stay visible while their content scrolls. A non-write action started by the app shows a persistent job bar under the titlebar with its label, film, live percentage from the action log, and `Show log`; closing the log dialog, switching tabs, or selecting another film does not lose the bar.

### Audio tab

Each Audio track is one compact table row, not a card. The main row holds Track (number, title, source/channel/language/file line, and Default/Commentary pills), `Engine`, `Format`, `Bitrate (kb/s)`, `Track name` with its `Track name preset`, `Done`, and `Details`. The selected `Engine` determines which `Format` options are valid. `Done` is a pill set by the engine, not a checkbox; changing `Engine`, `Format`, `Bitrate (kb/s)`, or `Downmix` resets `Done` and `File` after save. `Details` opens an inline row under the track with `Plan step` (read-only engine plan text), `Language`, `Default`, `Commentary`, `Downmix`, and `File`. The table fits the 1120 px minimum window without horizontal scrolling; the Track column truncates long titles and full source line with a title tooltip.

### Mux and Subtitles tabs

`Import from source` adds source subtitle track rows. The Mux tab and the Subtitles tab have `Run mux`; both open the same preflight. Subtitles have an `SDH` checkbox beside `Default` and `Forced`. It toggles `SDH` in the track name. `Discover from subs` scans `subs\` and its subfolders, marks `.sdh` files with the same suffix, and lists them English-first then by display Name; `Import from source` writes the same order. The compact table is Explorer-like: 27px rows, unboxed in-place fields that show their outline on row hover or focus, and no separate `Include PGS from source` toolbar toggle. File / source and Name divide the flexible width 52/48 by default. A `.subcolresize` separator sits on the right edge of the File / source header: drag it to resize File / source, with Name taking the remaining width; double-click or Enter resets, arrow keys step 3%, and Home/End use the 25%/75% bounds. The percent split persists in profile storage and is recomputed against the wrapper width on window resize. It starts with a Select column holding the row checkbox and drag grip; click, Shift-click, Ctrl-click, or the row checkboxes select rows, and the Select header checkbox covers all visible rows. Dragging the Select cell, file/source cell, type cell, or grip of a selected row moves the selection as a block; Move up/down and Alt+↑/↓ are the keyboard alternatives. The **Name** column header is a sort control: English tracks always stay at the top, while the other tracks switch between A–Z and Z–A by displayed name. The Include header checkbox includes or excludes all rows; each row's Include checkbox toggles that track, including source PGS. A filter field and `Bulk edit` work on the visible rows; reordering is disabled while a filter is active. Each row has `Remove` with a confirmation; the toolbar's red **Remove selected** deletes only the rows ticked in the Select column after confirmation, leaves other tracks untouched, and never deletes files or the source MKV.

### Video tab

The **Crop & resize** card has a compact action row below its geometry fields: **View source** and **Before/after crop**. Both are enabled with valid geometry even when the Video draft is dirty (the surrounding fields still lock for a busy film); they open VSView only and write no film state. Their helper note says the preview uses this form's values before Save and does not change `film.json`. **View source** opens `source_view.vpy` — the uncropped clip after saved deinterlace and pre-crop filters. **Before/after crop** opens `crop_cmp.vpy` with two VSView outputs named **Before (uncropped)** and **After (cropped)**, built through the normal `film.py` chain for the current crop, width, height and resize kernel. The Edges card keeps its separate **View before/after** action for edge lines; its buttons remain disabled while the form is dirty. The titlebar **VSView** pill still opens the saved cropped `video.vpy`.

### Tests variant editor

**Add variant** opens an inline editor under the Tests bar: Variant name, Variant settings (`key=value` free text), and Add/Discard. The editor also has **Find a setting to compare** — a search field over the current codec's tune keys, extra flags, and toggles. Results are compact cards with the display label, a TUNE / EXTRA FLAG / TOGGLE tag, the exact text inserted (for example `aq-strength=0.7`, `extra=--deblock -3:-3`), the current or default value, and a one-line help explanation. Clicking a card appends or replaces the relevant setting in the free-text field and keeps the raw syntax visible. **What this variant changes** below the editor turns that syntax into named Before → After changes (or says extra flags are appended) and shows validation warnings/errors before Add. A query with no matches says so and suggests terms; the list scrolls independently with a height cap.

### Variant badges

Variant test names render as `.testname-cell`: the `.tname` line plus a `.rowbadges` line with `.rowbadge` chips (short key + value from `compactTestSetting`, followed by the tested CRF or bitrate). Full explanation remains in the expanded row. The Tests screen keeps only the TestBar **Open in VSView** action; there is no separate Worst VMAF frames selector, Review in VSView button, or no-VMAF placeholder.

### Density pass and setting help

The shared layout tokens stay compact: `.screen` padding 18/24/16, `.card` 12/14px, `.field` gap 4px, inputs 6/9px, buttons 7/11px, table cells 9/10px. Screen-local gaps for Video, Audio, Subtitles, Mux, Final and Encode were reduced from 10-16px to 6-8px. Overview adds `.planbitrate`: a top-bordered strip with Source, 75% cap, Target and the rule text. The Variant suggestion popup uses `.variant-suggest-cell` plus an absolute `.variant-suggest-helpbtn`; help is hidden until toggled and shown in `.variant-suggest-detail`. Tune Field labels and Advanced encoder fields pass the same help through `Field.info`.

### Actions and defaults

TestBar receives `testsRunning`. It renders one primary action in the old Run tests slot: Queue tests while a test is running, Run tests otherwise. `testsRunning` comes from a running test action or an engine job with action `test`. The automatic CRF band is normalized by `testCrfDefaults.ts`; the default Create film CRF is 19. After a new film is found, an App effect starts `subs-source --pgs` once for that film.

### Overview columns

`.prezcols` is a 0.9fr/1.1fr grid of two vertical `.prezcol` stacks: Checklist + Audio left, Plan + Plan steps right. At the 1180px breakpoint the columns become `display: contents` inside a one-column grid and order rules produce Checklist, Plan, Plan steps, Audio. This replaces the two sequential `.prezgrid` rows, which left a gap below the shorter Plan card.

### Test rows and variant details

Each test result row has a trailing chevron control in a narrow table column. Opening it inserts a full-width detail row immediately below: **Variant settings** (or **Test settings** when the row is a base CRF), human labels plus exact code for every changed setting (for example `AQ strength` / `aq-strength=0.7`), the tested CRF/bitrate, and **Use these settings for the encode**. Base rows say `Same tune and extra flags as the film configuration.` Variant rows carry a `variant` verdict pill (dim) and are excluded from CRF recommendation/closest-measured calculations. The suggestion popup is anchored exactly to the full-width Find a setting field; there is no visible left label.

### Tests and Overview density

Tests keeps the same content but reduces vertical chrome: compact stat cards, 8–10px sections/gaps, and the Add variant editor as two field rows (name/settings/action + the Find a setting search). The suggestion results are a popover anchored under that field (z-index above the table, `--panel2` surface, 280px max-height), not an inline grid; Escape or a selection closes it. Overview at wide widths uses two checklist columns, a responsive `.planfields` grid with `.wide` fields spanning, and inline plan-step command/note rows. The compact Next step locator remains a full-width band inside the checklist card. At narrow widths the auto-fit grids naturally collapse to one column.

### Queue jobs

The Queue page contains two kinds of jobs. **Add film** adds an encode job for a film that has no queued encode; queued test runs are added from **Tests → Queue tests** and do not require adding the film here. A test row uses the film title and qsub `Tests · CRF 18,19,20 · variants: aq085, deblock` (full variant specs in its title), with the same pill, Move up/down and Remove controls. Counts and the queue banner say `job`/`jobs`; `Pause after current job` applies to either kind. Tests → **Queue tests** is a small secondary button next to **Run tests**; Run tests keeps its existing disabled state when another job runs, while Queue tests stays enabled (disabled only when the engine is not ready) and enqueues the same value/list and variants.

### Release page (Final tab)

Order: status line, sticky bar (section links, what is missing, save state, **Copy BBCode**), Description, Compare and slow.pics, Tags, Quality checks, Tools. Sections are separated by hairlines, not cards. Command names appear only in tooltips. The page keeps its scroll position per film. In **Extra files** each row has **Sync**, which opens its sync points under the row: `Frame in Source` and `Same picture in <name>`, for a release that loses sync later in the film.

The description is a form (`components/description`) over `film describe`: rows for sources, comparisons and notes on the left, the rendered BBCode on the right. `lib/descriptionSession.ts` holds one session per film outside React; it saves 700 ms after an edit, when the tab or film changes and when the window loses focus, and keeps an unsaved draft in localStorage. A text edited by hand opens as text; **Turn into editable form** shows what is kept and changed before anything is written. `lib/descriptionText.ts` builds the same text as the engine, so preview and Copy do not wait for it; if `source_line`, `comp_line` or the default template change in `engine/description.py`, change it there too.

### One place, one name

These rules replace older descriptions above where they differ.

- **Video** shows crop, size, rate, preset, deinterlace and dirty lines. Everything else is in one closed section, **Encoder details**. Its header names what differs from the defaults, it opens by itself on an error, and it is saved by the one **Save** of the page.
- **Deinterlace** is one line for a progressive film. The card appears only when there is something to decide.
- **Previews in VSView** (`View source`, `Before/after crop`, `View before/after`, the proofs) run in the lane of Compare, beside a job of another film.
- **IDs** are typed on **Mux** only. Final and the preflights show `IdsLine`: the IDs with a check mark and `Change`. Missing IDs are an amber block, and the confirm button says `without IDs`.
- **Quality report**: in full on Encode. Final has one verdict line with `Full report`.
- **Subtitles** has one checkbox column, `Include`. Rows are selected by click, Shift, Ctrl and `Ctrl+A`; the row number is the keyboard target and turns solid accent. `Add / check` holds import, read folder and sync.
- **Origin** on Subtitles shows what is known as the placeholder (the service in the file name, the release of the source for a source track), and only a typed value is saved (`origin` in `film.json`). The field is `SuggestInput` with `floating`: it searches names and codes, and lists the release of the file first. Retail origins are green and say so in the tooltip and in the count above.
- **Confirm** only what loses something: a finished video, a converted file, fixes the user wrote.
- **75% limit**: when it leaves too few bits, Tests offers both CRFs with their numbers. The app never says "lower the CRF" next to its own recommendation.
- Names: `Dirty lines`, `Save`, `IDs`, `Start encode again`, `Resolution proof`.

## Motion and accessibility

v2 uses hover transitions of .12 to .15 s. The running encode has one amber pulse. The progress bar has one `.bar>span:after` shimmer. Both stop under `prefers-reduced-motion`. Tabs, buttons, and links are `<button>` elements. v2 adds a 2 px `--focus` ring that is visible on keyboard focus. Text contrast is AA for primary and secondary text. The smallest muted labels and `--dim` text are the first to check. Numerals use `font-variant-numeric: tabular-nums` in mono. There are no remote assets and no webfonts.

### Batch

The Batch page (title bar `Batch`, Ctrl+B) is one table for several films, grouped by series (`lib/series.ts`, the same rule as `series_key` in the engine). `CRF` is an editable field; `kb/s`, `Source`, `Ratio`, `VMAF` and `5% low` follow it from the film's own test points (`lib/crfModel.ts`), VMAF only between measured CRFs. `Fill recommended` fills the fields and saves nothing. `Queue encodes…` is the only path to an encode: a preflight with one row per film, where a film whose CRF was not chosen after its tests starts unchecked. Rows are memoised: a typed CRF renders one row.

### Create films

Names come from `film suggest-names`, one call per file, three at a time; parts the user typed are never replaced by a newer suggestion. A problem that is true of every film is said once in the footer. `Queue encode` is never preselected. Creation has its own job lane, so it runs beside an encode; its progress can be hidden, and a hidden creation does not change the selected film.
