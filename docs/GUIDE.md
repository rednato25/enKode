# How to change anything

Find what you want to change, then follow the row. Most things are in the app. Defaults, colors and pages are files in this repository.

- [One film](#one-film)
- [The app](#the-app)
- [Defaults for new films](#defaults-for-new-films)
- [The description](#the-description)
- [How the app looks](#how-the-app-looks)
- [The project page](#the-project-page)
- [Save, test and publish a change](#save-test-and-publish-a-change)
- [When something goes wrong](#when-something-goes-wrong)

## One film

Select the film, open the tab, change the value, then press **Save** (`Ctrl+S`).

### Picture and quality

![Video tab](images/video.png)

| To change | Go to |
|---|---|
| Crop | **Video → Crop & size**. **Before/after crop** shows the result before you save |
| Size | **Video → Width** or **Height**. The other one follows. The resize kernel is under **Encoder details** |
| CRF | **Tests → Use CRF**, or type it on **Video → CRF** |
| Bitrate instead of CRF | **Video → Rate control → 2-pass** |
| Speed of the encoder | **Video → Preset** |
| Grain, banding and detail | **Video → Encoder details → Tune**. The ⓘ next to each field says when to change it |
| Any other encoder option | **Video → Encoder details**: fields for the common ones, and **Extra flags** for the rest, for example `--deblock -2:-2`. These win over the built-in ones |
| Dolby Vision FEL and light levels | **Video → Encoder details → HDR** |
| Interlaced or telecined film | **Video → Deinterlace**. A progressive film says **nothing to do**. **Not analyzed** means the source could be interlaced (25 or 29.97 fps): press **Analyze fields** before the tests |
| Dirty lines | **Video → Dirty lines → Detect**, then **View before/after**. Detect takes a minute or two and also finds lines that are only there in a part of the film. It asks first when it would replace fixes you wrote |
| Dirty lines on some frames only | **Add part…**, the first and last frame as VSView shows them, and the fix, for example `clip = awf.bbmod(clip, left=2, thresh=100, blur=200)`. `copy_edges(clip, left=1)` copies a black line from its neighbour, `pass` leaves the frames as they are |
| A chart of the bitrate | Made automatically after the final mux (under **Final → Checks and tools → Tools**); **Build charts** rebuilds them on demand |

**Encoder details** is closed because most films never need it. Its header lists what differs from the defaults.

**View source**, **Before/after crop** and **View before/after** open VSView also while another film is encoded.

Changing one of these after the encode means the film has to be encoded again. **Encode** then says **Video settings changed after this encode**: encode it again, or put the settings back. Until then, audio and mux do not resume, so a finished video is never encoded over by accident.

**When the source does not compress well.** The tests start from a CRF that stays under 75% of the source bitrate. For some films, mostly grainy ones on a small disc, that costs picture. **Tests** then shows two choices with their bitrate, size, ratio and VMAF: the smaller one, and the CRF that keeps more of the picture. When the better one is almost as large as the source, keeping the remux may make more sense.

**How tests measure.** A test encodes short scenes instead of the whole film: 30 scenes of 250 frames, about 5 minutes. 26 are spread evenly over the film; the others are its darkest, its brightest, the one with the most grain, and the flattest. Choose another size in **Tests → Sample**: more scenes predict the whole film better and take longer. Tests on different samples cannot be compared, so the old ones stop counting.

**Not sure about a setting?** Use **Tests → Try other settings** before you look for the CRF. Press **Add 3 common changes**, or add your own, then **Compare**. Each one is encoded at the same bitrate as the film settings, on about a minute of the hardest scenes, so the difference you see comes from the setting. **Use for this film** keeps it for this film; **Make default** also starts new films with it.

**Defaults for new films** are in **Settings → Encoder defaults**, separately for x264 and x265.

**B-frames and old tests.** On x264, every test row shows the last bucket of its `consecutive B-frames` histogram (`9.3% at 8`). Above 5% the app suggests raising B-frames by 2–4 (maximum 16). A test made with another tune, preset or extra flags than the film has now is marked **old settings** and no longer enters the CRF recommendation; run the tests again to measure the current settings. Existing tests show these values after **Final → Checks and tools → Rebuild test table** (or any new test run).

**After the encode.** **Encode** compares the actual bitrate, video size, B-frame QP and ratio with the test prediction, draws the final B-frames histogram, shows the full-film VMAF if it was measured, and warns when the result drifts. **Final** says the same in one line; **Full report** opens it. At the end of the mux, enKode writes the bitrate charts of the source and encode over time for x264 and x265 alike. Uploading to slow.pics stays manual: comparison images from VSView, whose links are captured and saved automatically, and the charts with **Upload plots** in **Final → Description**. That button is there only while a chart of this encode is not uploaded yet; an upload that stopped goes on where it was.

Codec and tier cannot be changed on an existing film. Create the film again with the ones you want.

### Audio

![Audio tab](images/audio.png)

| To change | Go to |
|---|---|
| Format (FLAC, DD+, AAC, copy…) | **Audio → Output** |
| Bitrate | **Audio → kb/s** |
| Track name | **Audio → Track name**. The arrow has common names |
| Language, downmix, default, commentary | **Audio → Details** |
| Leave a track out | **Audio → Output → Leave out** |
| Audio from another version or cut | **Audio → Add audio…**. Choose the other video (or audio) file; all its audio tracks are added and marked with the file they came from. Set **Leave out** on the ones you do not need, then **Run audio**. |

**Add audio…** accepts video containers (MKV, M2TS, MP4…) and audio-only files, including raw tracks extracted with eac3to: FLAC, WAV/W64, AC3/E-AC3, DTS, DTS-HD (`.dtshd`, `.dtsma`, `.dts-hd`), TrueHD (`.thd`, `.thd+ac3`), MLP, MKA, AAC/M4A. Raw DTS-HD has no duration tag, so its converted file is checked for codec and channels but not for length; the other tracks are still checked against their source.

If the source file has no audio at all, the Audio tab still shows **Add audio…** above the empty list. Pick demuxed tracks or another video file, choose the output for each added track, then press **Run audio**.

If the added file’s audio starts later than its picture (its own container already carries a delay, such as a remux made with mkvmerge `--sync`), enKode reads the first packet timestamp of each audio track and keeps that offset: it is shown as `+12.314 s` next to **Added from** and applied at mux. Converting the track still starts at zero; the delay is restored in the final MKV. Delays from added files made with versions before 0.9.19 are measured and filled by `film audio` or the next mux. The tracks of the film source are measured the same way when they are converted; a start within 50 ms of the picture counts as none.

To correct any included track after mux — whether it comes from the film source or was added from another file — change its **Audio → Details → Delay (ms)** and **Save**, then mux again (no audio conversion). Positive milliseconds play the track later, negative earlier. The CLI equivalent is `film audio-set INDEX delay_ms=12574` for an absolute value or `film audio-set INDEX delay=+200` / `delay=-200` for a change from the current delay; `INDEX` is the 0-based `audio[]` index (for example 5 for the second included track of Shanghai Blues, 12374 → 12574 ms). To exclude a track without deleting its row, set its Output to **Leave out**.

A track that shows **Added from** can be deleted from the list with its row’s **Remove** button (save or discard pending edits first); enKode asks first when a converted file would be deleted. Its entry and converted file under `audio/` are deleted when no other track uses that file; the film source is not changed. Tracks that come from the film source have no Remove button and can only be set to **Leave out**. From the CLI: `film set audio.INDEX.remove=true` (0-based index). Run mux again to drop the removed track from the final.

After a new format or bitrate, press **Run audio** again.

### Subtitles

![Subtitles tab](images/subtitles.png)

| To change | Go to |
|---|---|
| Add files | Put them in the film's `subs` folder, then **Add / check → Read subs folder** |
| Take them from the source | **Add / check → Import from source** |
| Language or name | Type in the row. Codes such as `eng` and `pt-BR` work |
| Where a subtitle is from | **Origin**. Names like `Film.2011.NF.WEB.da.srt` fill it in by themselves, retail ones in green, and tracks of the source show its release. Click and type to search by name or code (`nf`, `Netflix`); `Enter` takes the marked result. For a subtitle from another release, pick the release name at the top of the list. Any other text works too; clear it to go back. It is for you only and is not written in the MKV |
| Which ones are in the film | The checkbox under **Include** |
| Select rows | Click a row; `Shift` extends, `Ctrl` adds, `Ctrl+A` takes all. Selected rows are blue |
| Order | Drag the rows, or select them and press `Alt+↑` / `Alt+↓` |
| Several at once | **Edit all…**. Filter first to change only some |
| Timing | **Add / check → Check sync**, then **Repair**. The original file is kept |

**Check sync** keeps running when you switch to another tab or film. Its progress and the finished report are kept for each film. While it runs, **Checking subtitles** appears in the activity strip with the film name and elapsed time; click the film name to return to Subtitles. **Stop** in the sync panel or in the activity strip ends the check without changing the subtitle files. If an earlier report exists, it remains shown as the previous result. **Repair** and **Copy for AI** are short actions; their results also remain when you return to the tab.

### Title, IDs, chapters and name

| To change | Go to |
|---|---|
| Title inside the MKV | **Mux → Container title** |
| IMDb, TMDb and TVDB IDs | **Mux → Search…**, or type them. **Final** and the check before an encode show them, and **Change** leads here |
| Chapters | **Mux → Chapters** |
| Title and year of a new film | **Create film** finds them on TMDb, with the IDs. **Change…** picks another film |
| Release name | The pencil next to the name at the top. No new mux is needed |

After changing tracks, title or chapters of a finished film, press **Run mux** again. This does not encode the video again. When only the IDs changed, **Write into the MKV** on **Final** is enough.

### Many films at once

Press `Ctrl+B` for **Batch**. Tick the films, then queue tests, fill in the recommended CRF, copy settings from another film, or queue the encodes.

![Batch](images/batch.png)

## The app

Open **Settings** with the gear at the top right.

| To change | Go to |
|---|---|
| Where films and tools are | **Settings → Paths & engine** |
| Notifications | **Settings → Paths & engine → Notifications** |
| The path of one tool | **Settings → Dependencies** |
| The folder of DEE | **Settings → Dependencies** |
| Update the tools | **Settings → Dependencies → Update all**. A tool that fails its test goes back to the old version |
| TMDb and TVDB keys, for the ID search | **Settings → API keys** |
| Update enKode | **Settings → About** |
| Free disk space | **Storage**, at the bottom left. Only verified films can be cleaned |
| Use the settings of a film you deleted | **Create film → Copy settings from**. Every verified release is kept in `_work/_history` |
| Order of the queue | **Queue**, then drag the rows |

While this repository is private, updates need the GitHub CLI signed in (`gh auth login`) or a `GITHUB_TOKEN`.

Press `?` in the app for all keyboard shortcuts.

## Defaults for new films

Films you already created keep their settings.

**Codec, tier and preset:** the **Create film** window remembers your last choice.

**Audio:** **Settings → Audio defaults**.

![Audio defaults](images/settings-audio.png)

**Everything else** is in the code:

| To change | File | Look for |
|---|---|---|
| Tune values for x264 | [`engine/config.py`](../engine/config.py) | `TUNE_X264`, and `TUNE_X264_COMPACT` for Compact |
| Tune values for x265 | [`engine/config.py`](../engine/config.py) | `TUNE_X265` |
| Bitrate of Compact | [`engine/config.py`](../engine/config.py) and [`app/src/lib/newFilm.ts`](../app/src/lib/newFilm.ts) | `COMPACT_KBPS` and `DEFAULT_NEW_FILM_BITRATE`. Keep them equal |
| Size of the test sample | [`engine/quality.py`](../engine/quality.py) and [`app/src/lib/testSample.ts`](../app/src/lib/testSample.ts) | `SCENES`, `SCENE_FRAMES` and `DEFAULT_SCENES`. Keep them equal |
| Fixed encoder flags | [`engine/encoder.py`](../engine/encoder.py) | `x264_block`, `x265_block` |
| Names of subtitle languages | [`engine/langs_data.py`](../engine/langs_data.py) | `PRETTY_LANGS`, and `LANG_VARIANTS` for regional ones |
| Services that **Origin** recognises | [`app/src/data/services.ts`](../app/src/data/services.ts) | `SERVICES`: the code in the file name and the name shown |
| First CRF shown in **Create film** | [`app/src/screens/NewFilmDialog.tsx`](../app/src/screens/NewFilmDialog.tsx) | `crf: "19"` |

**Release groups:** create `groups.json` in the tools folder, next to `film.py`:

```json
{ "MYGROUP": "transparent", "MYSMALL": "compact" }
```

Use `"any"` for one group in both tiers. Without the file, the groups are `Clear` and `Small`.

**Folders searched for other releases** when you compare: create `compare_folders.json` in the tools folder, for example `["D:\\Downloads"]`. Your Downloads and Videos folders are always searched.

## The description

**For one film:** use the form on **Final**. It saves by itself. **Edit the BBCode by hand** opens the raw text.

Every part has a red **▼ TITLE ▼** with its text under it. From top to bottom: the name and bitrate, **REPACK REASON**, **SOURCES**, **RELEASE NOTES**, **COMPARISONS** and the logs. The release notes are bullets under the gold titles **VIDEO**, **AUDIO**, **SUBTITLES** and **OTHER NOTES**. A part without content is left out with its title.

enKode writes the notes about what it did itself: crop and resize, deinterlacing, filters, dirty lines, Dolby Vision and HDR10, the video bitrate share, every audio track, chapters. Edit or hide any of them; the app warns when the film changes underneath an edit.

- **Your own note:** type it in **Add note** and press Enter. **Auto** files it by what it says; choose a part yourself beside the field, or move the note later with the picker on its row.
- **A comparison:** pick a usual title such as **Blu-ray version comparison**, or type one.
- **A repack:** press **Add repack reason** above the sources and write what is better now. It becomes the first part of the description. A release name with `REPACK` or `PROPER` opens the field by itself.

**For every film:** copy [`description_template.txt`](../description_template.txt) to `description_template.local.txt` in the same folder and edit the copy. An update never touches it, and the preview in the app follows it. It is plain BBCode:

- `{{ title }}`, `{{ year }}`, `{{ tail }}`, `{{ repack }}`, `{{ sources }}`, `{{ notes_video }}`, `{{ notes_audio }}`, `{{ notes_subtitles }}`, `{{ notes_other }}`, `{{ comps }}` and `{{ logs }}` are filled in for you. Keep the ones you want. `{{ notes }}` gives all notes as one bulleted list, for a `[list]` of your own; `{% if release_notes %}` asks whether there are any.
- Text between `{% if … %}` and `{% endif %}` appears only when there is something to show.
- Colors such as `#6aaccf`, the headings and the closing line are yours to change.

## How the app looks

| To change | File |
|---|---|
| Colors, fonts, spacing, rounded corners | [`app/src/styles/tokens.css`](../app/src/styles/tokens.css). `--accent` is the blue used for buttons |
| Style of one page | The file with its name in [`app/src/styles/`](../app/src/styles), for example `queue.css` |
| Text and layout of one page | The file with its name in [`app/src/screens/`](../app/src/screens), for example `QueueScreen.tsx` |
| Parts used on several pages | [`app/src/components/`](../app/src/components) |
| Names and order of the tabs | [`app/src/data/fixtures.ts`](../app/src/data/fixtures.ts), `TABS` |
| Icon | [`app/src-tauri/icons/`](../app/src-tauri/icons) and [`app/public/favicon.svg`](../app/public/favicon.svg) |

**See your changes live**, with demo films and without touching real ones:

```powershell
cd app
npm ci
npx vite --config demo/vite.config.ts
```

Open <http://localhost:1430>. The page updates when you save a file.

## The project page

| To change | Go to |
|---|---|
| The front page | [`README.md`](../README.md) |
| This guide | [`docs/GUIDE.md`](GUIDE.md) |
| The list of changes | [`app/CHANGELOG.md`](../app/CHANGELOG.md) |
| The short description and topics on GitHub | The gear next to **About** on the repository page |
| The short description on git.gay | **Settings** of the repository |

These pages are written in Markdown:

```markdown
# Large heading
## Smaller heading
**bold**, `code`, [link text](docs/GUIDE.md)
- list item
![What the picture shows](docs/images/tests.png)
```

**Take the screenshots again** after the app changes. You need Google Chrome:

```powershell
cd app
npm ci
npm install --no-save playwright-core
node demo/screenshots.mjs               # all of them
node demo/screenshots.mjs tests queue   # only these two
```

They are written to `docs/images`. The films and numbers in them come from [`app/demo/data.ts`](../app/demo/data.ts). To add a picture, add a line to `SHOTS` in [`app/demo/screenshots.mjs`](../app/demo/screenshots.mjs).

## Save, test and publish a change

Work on the `dev` branch. `master` is the version that runs.

1. **Test it.** For the app:

   ```powershell
   cd app
   npm run typecheck
   npm test
   ```

   For the engine, from the main folder, with the same Python as in **Settings → Paths & engine**:

   ```powershell
   python -B -m unittest discover -s tests -p "test_*.py"
   ```

2. **Save it.**

   ```powershell
   git add -A
   git commit -m "Say what changed"
   ```

3. **Make it live.** Run `deploy.cmd` in the `dev` folder. It stops if a job is running, runs the engine's own test, moves `master` to `dev`, and pushes to git.gay and GitHub.

A change to the app also needs a new version, because the installed app is a built program:

1. Add a `## <version> (<date>)` entry at the top of `app/CHANGELOG.md` and commit it.
2. Run `scripts\release.ps1 -Version <version>`. It tests and builds.
3. Run it again with `-Publish` to put it on GitHub. enKode then offers the update.

**Undo a commit:** `git revert <commit>` makes a new commit that takes it back.

## When something goes wrong

| You see | Do this |
|---|---|
| The dot on **Tools** is not green | Click it. It says what is missing |
| **Not ready** under **Settings → Paths & engine** | Check the paths of Python and `film.py`, save, then **Check the engine again** |
| A film under **Needs you** | Open it. The large button says what it waits for |
| A job failed | **Queue** shows the reason, the log and **Retry**. A finished video is not encoded again |
| **Run mux** cannot be pressed | Point at the button to read why. A running job is the usual reason |
| The first setup stopped | Press **Try again**: what is there is kept. The usual reason is the internet connection |
| The tools of the setup are damaged, or you got DEE later | Run `powershell -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\enKode\setup\setup.ps1" -Base <your enKode folder>` in a command window. Add `-Dee <folder>` for DEE. Films and settings stay |
| **The mux would fail after the encode** | A subtitle, a language code or the chapters are refused by mkvmerge. The message says which; correct it on **Subtitles** or **Mux** |
| Something else | **Commands → Report a problem**. Read the text, then post it on GitHub |
| A picture on this page looks old | [Take the screenshots again](#the-project-page) |
