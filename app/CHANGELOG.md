# Changelog

## 0.13.7 (2027-01-01)

The first public version since 0.13.3.

- Plots and Bitrate are both uploaded. slow.pics takes one new page a minute and refused the second one with HTTP 429; now the upload waits as long as it asks, and the page says so.
- The links of **Reupscaled Downscale**, the plots, the bitrate and the deinterlace proof are rows under **Comparisons**: rename, move or hide them like the others.
- An error of slow.pics is one sentence and not a piece of its web page.
- 1080p files of a comparison jump to a frame faster.
- **Subtitles** shows where each subtitle is from under **Origin**: iTunes, Amazon, MUBI and about 290 other services are read from the file name, and retail ones are green. Tracks of the source show its release. Click and type to search by name or code, or pick the release a file is named after, for one track or for several with **Edit**. The final needs no new mux for it.

## 0.13.3 (2027-01-01)

- The baked source of a FEL film opens at any frame in about a second in VSView. Every jump decoded its enhancement layer from the first frame, which took 20 minutes late in a film. The layer is prepared once, with the first comparison; the picture is the same.
- **Open the weakest places** works for FEL films.
- **Storage** counts the prepared layer with the video files.

## 0.13.2 (2027-01-01)

The first public version since 0.11.1. What came with 0.12.1, 0.12.0 and 0.11.2 is further down in [CHANGELOG.md](https://github.com/rednato25/enKode/blob/master/app/CHANGELOG.md).

**Picture**
- The crop of a Dolby Vision film is measured on the picture, like every other film. It came from ten seconds of its metadata, which could cut the taller scenes of an IMAX film. Bars that only some scenes have stay in, and **Video** says so.
- The active area in the Dolby Vision metadata follows the encode scene by scene, so bars that stay are described as bars.
- Sources with a varying frame rate or pixels that are not square are refused before the encode.

**Tests**
- Tests at another size, crop, filter or frame rate no longer count for the recommended CRF, and a changed setting takes the old recommendation away at once.

**Audio and subtitles, by the rules of PTP, BLU and LST**
- Lossy commentaries stay as they are. A lossless one becomes AAC 160 or, in mono, DD+ 192; an isolated score DD+ 256. DD+ 3.0 has 320 kb/s, 4.0 has 448, and 6.1 becomes 5.1. Audio description is left out.
- The main track is the one in the original language, as TMDb says, not a dub that the disc has as default.
- Atmos that is already DD+ is recognised, and 7.1 Atmos stays 7.1 when you choose it by hand.
- Only the real core of a TrueHD track is left out, not every AC-3 in its language.
- A hole in the sound of a source is filled with silence; what follows no longer plays early.
- Exactly one audio track and at most one subtitle is Default. A film without English sound gets its English subtitles as Default.
- A subtitle file that is missing stops the mux, and old code pages are read by the language of the file.

**Checks**
- The final is compared with the plan: every track and its flags, the frames, the length, the HDR values and the Dolby Vision metadata.
- An encoder no longer goes on alone after an error of the engine, and an interrupted encode is not shown as done.
- A tracker file that cannot be read is never replaced by an empty one.

**Compare**
- The baked source works again when the comparison was changed at the same time: two readers wrote the enhancement layer into one file for ten minutes and lost it ("0 frames"). Now one reads and the other waits, a tick alone starts nothing, and the line shows how much is left.
- The frame index of a FEL source is made while its enhancement layer is read, so the disc is read once and not twice. Indexes that older versions left next to the files are used.
- The enhancement layer stays after a FEL encode, about a tenth of the source, so the comparison with the baked source opens at once. **Storage** deletes it.
- Trying out frame offsets is one entry in the list of earlier comparisons.
- Changes on the Final page reach the open VSView again: the script went stale once another tab was open, the app was restarted, or one of the files was deleted. A deleted file is now left out and named.
- **Align automatically** finds the frame offset and the position of other releases from their pictures, cuts later in the film included. It says when a release is another scan, whose framing no single position can match. Such a release is moved by whole pixels and not stretched by a few, which would soften it. Every file can also be moved or stretched by pixels under **Adjust**.
- A sync point is judged by two seconds of film instead of one frame, so it no longer lands a frame or two off in slow shots.
- The comparison of the tests always runs the current script; until now older films kept the copy they were made with.
- The log no longer covers the page when VSView opens.

**Tests page**
- The order is now the order of the work: the CRF, the results right under it, more tests, other settings. Four numbers stand out and the rest is one line.
- What you typed stays when you open another tab or film. A CRF outside the tested ones says that its numbers are a guess.
- Buttons of the tables are no longer cut off in a small window. Headings, buttons and fields have the same size on every page.

**One place for other settings**
- **Try other settings** on Tests replaces the two editors. Make one list, then compare it at the same bitrate or at every CRF of the tests. The settings need no name.
- The jobs started from the app are on the Queue page, each with its log; the Jobs window is gone.
- **Undo** puts a job back that was removed from the queue.
- After **Measure VMAF**, **Open the weakest places** shows source and final side by side in VSView.

**Small things that were wrong**
- "Chapters included" is in the notes only when there are chapters. An HDR film whose name does not say HDR is an error in the final check.
- Titles like "DTS-HD MA 5.1 Surround" no longer stay on a track that was converted. pt-BR and other regions of the source audio are kept.
- Remastered, Criterion, Anniversary Edition, 4K Remastered and Open Matte stay in the proposed name, also two of them together.
- VobSub and ASS tracks have their own names, and VobSub is off by default like PGS. Old Polish, Czech, Slovak, Slovenian and Croatian subtitles are read with the right code page.
- DTS:X to DD+ Atmos says before the encode when harletty is missing.
- A test that failed no longer counts as done. "Changed" and Reset in Encoder details use your own defaults.
- Crop is left, right, top, bottom everywhere, also in Compare sources.
- Chapters with names in two languages keep both when they are edited.
- The explanations of fields also open with the keyboard.

**Safety**
- film.json keeps the version before the last change in `film.json.bak`. The same film cannot be encoded twice at once.
- Keys and tokens are no longer visible in the list of processes. A crash of the app is written to `%TEMP%\enkode\crash.log`.
- Logs that only grow are cut, and frame indexes not used for half a year are removed.

**Fewer windows**
- A mux, an encode or a queue entry starts by itself when its check finds nothing to decide. The dialog stays for problems, warnings, a video that would be replaced and missing IDs.
- The window after a mux is gone; the message says that the final passed the checks and opens the release page. Logs no longer open by themselves: **Show log** is in the job bar.
- The queue says when tests are done ("Choose the CRF"), when a comparison is done and when a film is ready, with a button that leads there.
- **Mark uploaded** is next to **Copy BBCode**.

**Queue**
- The page says how much space the whole queue needs, and at which job the disk would be full.
- Finish times count audio, mux and the measuring of light levels.
- **Retry audio + mux** says that the video is kept, and that job goes next instead of last.

**Clearer pages**
- Overview says where the crop comes from, why the film has its CRF, and what size to expect. Batch shows the real numbers of finished films; a ~ marks a prediction.
- The CRF is chosen on Tests, Encode and Batch, no longer on Video. The usual presets come first. The box for dirty lines appears when there is something in it, and the sample size is under **Variants and sample**.
- The percentage of an encode is no longer repeated in the header and the steps, and the log has the full width while it runs. No text is smaller than 11 px.

**Quality**
- The ratio is a number to compare films by and no longer a verdict: no "too few bits", no "lower the CRF". The CRF of the tests is called a starting point, still under 75% of the source.
- Tests leave out `--zones`, whose frame numbers are those of the film, and the last 7% with the credits. They say when `video.vpy` was changed by hand, because only the encode uses that.
- When x264 or x265 was updated since the tests, the check before the encode says so.
- A crop that was changed and put back, or a source that moved, no longer asks for a new encode. A CRF given on the command line is saved with the film.

**Compare**
- The source of a comparison is opened by the same rule as for the encode, so a file that FFMS2 reads with lost frames no longer shifts the screenshots. There is one index for both, and none next to your sources.
- For deinterlaced films the source tab of the tests has the same frames as the tests.

**Sources**
- Stereo that is mono twice is found when a film is created, with a note before the encode. Downmix 1 makes FLAC 1.0 of it, with the same samples.
- Subtitles and chapters of a source whose picture starts late move with it.
- A forced track that was left out is named. **Check sync** with the disc also finds forced lines inside a full PGS track.

**Releases**
- **Copy BBCode** uploads the plots first, so the links to the bitrate and Dolby Vision plots are in the text.
- A forced track that ends early is no warning.
- The recipe of every verified release is kept in `_work/_history`: settings, scripts, CRF tests, tool versions, tracks and description. It stays when you delete the film folder, and **Copy settings from** offers those films too.

**Tools**
- A download without a checksum is not installed. VapourSynth and VSView update again on an enKode-made Python.
- Tools are not replaced while a job runs, and a job waits while they are.
- dovi_tool and hdr10plus_tool have a real test after an update. A tool without one no longer claims that it passed, and versions nobody made a film with yet are marked.
- Films in folders with letters like ș and ț are seen by the check for running jobs.

**Create film**
- The codec follows the source until you choose one: x265 for HDR, x264 for SDR. HDR with x264 is refused.

## 0.12.1 (2026-12-31)

**Encode**
- The steps before the encoder show how far they are: indexing, splitting the Dolby Vision layers, reading their metadata and measuring the light levels. Each has its percentage and the time left, in the film list, on Encode and in the log, which used to stay empty until x265 started.

**Compare settings**
- **Tests → Compare settings** shows what a setting does without finding a CRF: up to six variants next to the film settings on about a minute of the hardest scenes. **Add the usual three** picks lower AQ, more psy and better B-frames.
- Every variant is brought to the same bitrate, so only the picture differs. The table shows the change in VMAF, in fine detail and grain, and in size, and VSView opens them side by side.
- The CRF tests and their recommendation stay as they are. Only new settings are encoded: what was measured before is kept.

**Encoder defaults**
- **Settings → Encoder defaults** sets what new Transparent films start with, separately for x264 and x265. **Make default** beside a compared setting does the same.

**Mux**
- Subtitle tracks with **SDH** in their name now also get the *hearing impaired* flag in the MKV, so players can tell them apart. Finished films stay as they are; the flag comes with their next mux.

## 0.11.2 (2026-12-30)

- Subtitle tracks with **SDH** in their name now also get the *hearing impaired* flag in the MKV, so players can tell them apart. Finished films stay as they are; the flag comes with their next mux.

## 0.11.1 (2026-12-30)

- Release description: the parts have red titles with an arrow on both sides (**▼ SOURCES ▼**, **▼ RELEASE NOTES ▼**, **▼ COMPARISONS ▼**, **▼ x264 LOGS ▼**). The notes stand together under **RELEASE NOTES**, with **VIDEO**, **AUDIO**, **SUBTITLES** and **OTHER NOTES** as smaller gold titles. **FILE NAME** and **BITRATE** are gold too.

## 0.11.0 (2026-12-30)

**Tests**
- Every variant is compared with the film settings **at the same bitrate**: "5% fewer bits for the same VMAF", "5% more", or the same. A variant that only spends more bits no longer looks better. It uses the tests a film already has; the film settings need two tests, one of them near the bitrate of the variant.
- FEL films are tested with the FEL baked in, like the final encode; before, tests saw only the base layer. The comparison in VSView shows the baked source too. A sample cut by an older version stays on the base layer, so its tests stay comparable; a new sample is baked.

**Description**
- The notes under **VIDEO**, **AUDIO**, **SUBTITLES** and **OTHER NOTES** have bullets again, and the title, **FILE NAME** and **BITRATE** are red like the other titles.
- A film without a saved title shows its whole name: *L'Armée des ombres* was cut to "L". Letters with accents stay in **FILE NAME**.
- **Add repack reason** is always there, above the sources. When the release name does not say `REPACK` yet, the form reminds you.

## 0.10.1 (2026-12-30)

- The release description has one style from top to bottom: a red **▼ TITLE** and plain text under it, without boxes, bullets or a color per part. The parts are **SOURCES**, **VIDEO**, **AUDIO**, **SUBTITLES**, **OTHER NOTES**, **COMPARISONS** and the logs, with **REPACK REASON** first for a repack.
- Comparisons are plain links: the ones you made, then **Bitrate comparison**, **HDR plots** and the other proofs. The title field suggests the usual ones, such as **Blu-ray version comparison**.
- The form uses the same parts in the same order, without the colors. Notes from 0.10.0 under Tools, Commentary or Chapters move to the part they belong to, and descriptions of every older version are still read.

## 0.10.0 (2026-12-30)

A review of the whole way from remux to release. Finished films stay finished: nothing has to be encoded or muxed again because of this version.

**Encode**
- **Resume audio + mux** never encodes the video again. When a video setting changed after the encode, Encode says so and offers the two real choices: encode again, or put the setting back.
- `film encode --limit` writes a separate test file. It used to replace the finished video, and the final after it.
- A wrong or missing audio tag in the release name is found **before** the encode, not after it (*Fresa y chocolate*: 111 minutes, *The Brute*: 74).
- Chapters get their keyframe also when deinterlacing changes the frame rate, or when the source counts fields. In *South of the Border* 8 of 10 chapters had none.
- Dirty lines repaired only in a part of the film are now in the right place in films that go through TIVTC.
- If FFMS2 misses frames of a source, the film is read with BestSource instead.
- HDR10: a mastering display or MaxCLL that the source does not have is no longer made up. Dolby Vision still gets the standard display it needs.
- SD sources with BT.601 colours are refused; they were tagged BT.709 without a conversion.

**Tests**
- When the limit of 75% of the source decides the CRF, Tests says that the source does not compress well and shows both choices with their numbers: under the limit, or with enough bits. Our own recommendation is no longer called "too few bits".
- "Used for the encode" means the CRF that was really encoded.
- Empty encoder fields show what preset veryslow really uses, and **Add variant** suggests it. For x264 it suggested `subme 7` and `me hex`, a worse encode than the film itself.

**Comparisons**
- Every release is shown in its own pixels. When another release had a different crop, all pictures, yours too, were resized to the smallest one. Now they are only cut to the common area.
- An encode with a small crop is not cropped a second time, and 1080i sources that count fields show the same frames.
- HDR: all tabs get the same tonemapping. HLG and BT.601 are converted correctly.
- Names such as `1080p` or `4K Remux` stay as you type them. Uploads go to the film that is open in VSView.

**Audio, subtitles and mux**
- **Check sync** counts the delay of the main audio; before, it could call good subtitles late and shift them.
- A copied track with a delay no longer gets it twice, and a late track of the film's own source keeps its place.
- Another bitrate or downmix now makes the final out of date. Finals from before 0.9.19 are no longer called "Needs a new mux" for no reason.
- Subtitles that you removed stay removed. `Film.en.hi.srt` is English for the hearing impaired, not Hindi.
- The final check warns when an audio track is more than 30 seconds shorter or longer than the film, uses the tier of your release group, and accepts every audio tag that enKode writes.
- 5.1 FLAC works for films over two hours. The video track gets the language of the film instead of always English.

**Description**
- A new layout, easier to read: title and specs, **SOURCES USED**, **RELEASE NOTES** under colored labels (`// VIDEO //`, `// AUDIO //`, `// COMMENTARY //`, `// SUBS //`, `// CHAPTERS //`, `// TOOLS //`), **COMPARISONS** with the same colored arrows as before, and **TECHNICAL LOGS**.
- **Add note** files a note under the right label by what it says; you can choose another one.
- For a `REPACK` or `PROPER` the form asks for the reason and shows it as a banner under the title.
- The preview follows your own `description_template.local.txt`, also while you type. Descriptions in the old layout are still read.

**Queue, description and setup**
- The old final leaves the folder only after the checks passed, and comes back when nothing was encoded.
- A crash says its reason in the queue. The phone says FAILED when a film failed.
- The bitrate share in a description uses the whole source, never the 30 test scenes. Charts are uploaded only with **Upload plots**, and only those of the present encode.
- Setup checks every download against a fixed checksum and stops when it does not match.

**Pages**
- Tabs follow the work: Video, Tests, Audio, Subtitles, Mux, Encode, Final.
- Video shows crop, size, rate, preset and dirty lines. Everything else is in one closed section, **Encoder details**, which says what differs from the defaults. The Advanced window is gone.
- Deinterlace is one line when there is nothing to do.
- IDs are edited on Mux only, the full quality report is on Encode, and Subtitles has one column of checkboxes.
- View source, Before/after crop and View dirty lines work while another film is encoding.
- Encode again, Remove and Clear ask first when something would be lost.

**Inside**
- One comparison tool and one final verifier for Windows and Linux; the two PowerShell copies are gone.

## 0.9.26 (2026-12-30)

- A queue entry that fails only the final verification now says **what** failed instead of the generic “the final check found errors”. For example: **“final check failed: name does not state audio (flac from stream); expected something like FLAC2.0”**. The same text is written to the queue log.
- Final → Checks now shows the first verifier error directly under Verify, not only the error count with a closed output section. The full verifier text is saved as `final_verify.log`, so **Show log** opens the file that contains the error instead of the x264 log, which can end successfully after the final MKV was already written.
- The encoding and mux themselves are not rerun or altered by this reporting fix.
- Generated descriptions also get the video bitrate share when the source container has no bitrate tag: they use the source video rate already measured by the tests. This covers *The Big City* and *Fresa y chocolate*. If the same sentence was added by hand, the automatic note replaces that copy instead of appearing twice.

## 0.9.25 (2026-12-29)

- Overview and Final → Encode quality now name the **Source video** and **Encoded video** bitrates explicitly. Their share is of the source video track only, without source audio, subtitles or container overhead. The final file has its own, smaller size share because it also contains the new audio, subtitles and container.
- The BITRATE in the generated release description is rounded to the nearest kb/s, like everywhere else in the app (15 153,93 → **15 154**, not truncated to 15 153). It is the encoded video bitrate from the encoder, not the whole MKV.
- Generated description notes now show only the video comparison: **Encoded video bitrate is 76% of the source video bitrate.** The whole-file size note is no longer generated. An older untouched size note is dropped when the description is refreshed; one edited by hand is kept.

## 0.9.24 (2026-12-29)

- Subtitles → **Check sync** now keeps running when you switch tabs or films. Returning to Subtitles shows the same progress, and when the check ends its report is kept for that film. While it runs, the activity strip shows **Checking subtitles**, the film, and elapsed time; click the film name to return to its Subtitles tab.
- A running check now has **Stop** in the sync panel and in the activity strip. It ends the engine process and its helpers without changing subtitle files; if an earlier report exists, it stays shown and is marked as the previous result. A check that finished before Stop arrived still shows its report. Repairs and AI briefs also survive tab switches.
- Engine: `subs-check --disc` only reuses the extracted reference tracks after a complete extraction. If a check is stopped while mkvmerge is reading the disc, the partial files in `subs/_disc` are ignored and extracted again on the next check.
- Dirty lines: Detect now finds a bright white edge line even when its strength follows the picture and differs between scenes. Before, it could be missed when the line was bright in most frames but did not match the same percentage along the line; in *The Brute* the right edge was missed in several parts, with smaller stretches at the top, bottom and left. A bright outer line is levelled with `bbmod` alone, frame by frame, instead of a fixed `rektlvls` subtraction that over-darkened the weaker scenes. Dark and black-line repairs are unchanged.
- Dirty lines: thicker bands are no longer cut off after three pixels. Detect measures up to **16 lines** inside each edge. Once the outer lines are dirty, it also repairs the steady ringing or halo that continues inward, and widens `bbmod` to cover it: on *Susuz Yaz* the left band is six pixels wide and the right one five, instead of three. Natural brightness changes near the border are not treated as a wide band, and thin defects still receive the same narrow repair.

## 0.9.23 (2026-12-29)

- Audio: **Add audio…** is now available when the source file has no audio tracks. Before, a film without source audio showed only the empty message, so demuxed tracks could not be added from the app. The empty Audio tab keeps the toolbar and makes **Add audio…** the primary action; choose one or more video or audio files (for example `_3-spa.dts`, FLAC or an MKV remux) and all their audio tracks are listed for conversion. **Run audio** stays disabled until there are tracks.

## 0.9.22 (2026-12-27)

- Audio: an added track can now be removed from the list, not only left out. Tracks that show **Added from** have a **Remove** button on their row; it deletes the entry from `film.json` and its generated file under `audio/` when no other track uses it. Tracks that come from the film source cannot be removed, only set to **Leave out**. Save or discard pending edits first. The next mux no longer includes removed tracks. The CLI equivalent is `film set audio.INDEX.remove=true` (0-based index), for example `film set audio.1.remove=true`.

## 0.9.21 (2026-12-27)

- Audio: **Delay (ms)** is now shown and editable for every included track, including the ones taken straight from the film source. Before, the field only existed on tracks added from another file. The saved edit is `delay_ms` on the audio entry; an edited value overrides the delay measured from an added file. `film audio-set INDEX delay_ms=...` and `delay=+200/-200` work on any track. **Leave out** in the Output column remains the way to exclude a track from the film; the row stays in the list so it can be re-enabled.

## 0.9.20 (2026-12-27)

- Audio: the delay of an added track can be changed after it was converted and muxed. Open **Audio → Details → Delay (ms)** on the track, enter the new value and **Save**, then run mux again; a positive value plays the audio later, a negative one earlier. Nothing is converted again: only the final mux is rebuilt with the new `--sync`. On the command line `film audio-set INDEX delay_ms=12574` sets the absolute value, while `film audio-set INDEX delay=+200` or `delay=-200` changes the current delay by that many milliseconds. Example for the second included track of Shanghai Blues: `film audio-set 5 delay=+200` changes 12374 → 12574 ms.

## 0.9.19 (2026-12-27)

- Audio → Add audio…: tracks added from another file keep the timestamp offset that file already has. If its audio starts later than its picture (for example a remux delayed with mkvmerge `--sync`), the offset is read per track from the first packets, shown next to **Added from** (e.g. `+12.314 s`), stored as `added_from.delay_ms`, and applied again at mux with mkvmerge `--sync`. Before, transcoding started every added track at zero, so previously synced external audio played early. Existing added tracks without `delay_ms` are measured and filled by `film audio` or the next `film mux`.

## 0.9.18 (2026-12-27)

- Audio → Add audio…: the file picker now shows the raw files eac3to leaves as well: `.dtshd`, `.dtsma`, `.dts-hd`, `.thd+ac3`, `.w64`, `.rf64`, `.pcm`, `.raw`, `.mlp`, `.ogg`, `.opus`, `.mp3`, `.mp2` (FLAC, WAV, AC3/E-AC3, DTS, THD, MKA, AAC/M4A and the video containers were already there). Raw files are read directly by the audio engine; a raw DTS-HD track has no duration tag, so its result is checked for codec and channels but not length.

## 0.9.17 (2026-12-27)

- Final mux: after the final MKV is written and verified, enKode now builds the bitrate charts too (`plot_bitrate_source.png` and `plot_bitrate.png`) next to the Dolby Vision / HDR10+ graphs. They appear under Final → Tags, checks and tools → Tools without pressing Build charts. Existing up-to-date charts are kept; a missing/offline source or a chart error only prints a warning and never fails the mux. `film plot` and Build charts still rebuild them on demand.

## 0.9.16 (2026-12-26)

- Tests (x264): each row shows the last bucket of its `consecutive B-frames` histogram (`9.3% at 8`); above 5% the Tests tab suggests raising B-frames. Tests made with another tune, preset or extra flags than film.json now are marked **old settings**, do not enter the CRF recommendation and are listed in `tests\checks.json`. Rerun the tests after changing the tune.
- Final quality report: **Encode** and **Final → Encode quality** compare actual bitrate, video size, B-frame QP and ratio with the tests; show the final B-frames histogram and the measured full-film VMAF; warn when the ratio is below 0.90, QP B is more than 0.8 higher than predicted, bitrate differs by 15% or more, or the tests used other settings. This is a report only and never changes a setting or a description note.
- Description: generated notes now cover deinterlacing/IVTC, crop and resize (kernel and dither), custom filters before and after resizing (debanding, denoising, grain, sharpening when recognized) and HDR10/HDR10+ handling.

## 0.9.15 (2026-12-26)

- Audio: **Add audio…** adds every audio track of another version or cut (video or audio file). All tracks from the chosen files are added; set the ones you do not need to **Leave out**. Each added row shows the file it came from.
- Audio: added tracks are converted from that other file like any other track, and the description notes say "AUDIO n was added from another version (file name) and …".

## 0.9.14 (2026-12-26)

- Compare sources: HDR is detected before a negative frame offset pads the start with black. With "Tonemap HDR to SDR" on, every HDR input is tonemapped; off, all stay raw HDR. Before, only the first was tonemapped when the other inputs had a negative offset.
- Video: after an x264 encode, when the last "consecutive B-frames" value is over 5%, Tune and Encode show a suggestion such as "B-frames 8: 9.0% reached the limit — try 10–12". It never changes the setting.
- Final check: an audio track that ends before the film, as its source track does, is reported ("... under the film - that is the source") instead of failing the final. The audio conversion still checks the result against the source track.

## 0.9.13 (2026-12-26)

- Tests: when the tests recommend no CRF, no row is marked, and a line under the table says that the ratio stays above 1.0 at every tested CRF. Before, the row nearest to ratio 1.0 was marked, which looked like advice.
- Tests: when the recommended CRF was not measured itself, the marked row is the one nearest to the recommendation, not the one nearest to ratio 1.0.
- Tests and Encode: the ratio is shown as a minimum, "1.0 or more = enough bits", not as a target to aim for.
- Audio: the length check no longer fails a full track. Raw AAC is measured from its packets (ffprobe underestimates it), and an m2ts track is not shortened by its start time (a Blu-ray playlist starts at 600 s).

## 0.9.12 (2026-12-24)

- Audio: the output list has only what fits the track: Copy source, FLAC for lossless mono and stereo, DD+ for more channels (with Atmos when the source has it), AAC for commentaries, Leave out. A lossy source offers only Copy source and Leave out. Everything else is under "Other formats…".

## 0.9.11 (2026-12-24)

- Dirty lines: Detect measures a frame every six seconds over the whole film, instead of an average of 30 frames, and finds lines that are only there in a part of it. Each part gets its own repair, from its first frame to its last. Nearly black lines are copied from their neighbour. A dark corner of the picture is no longer taken for a dirty line.
- Dirty lines: add a repair for frames of your choice with "Add part". Detect never replaces a part you wrote or changed. In CRF tests the frames are moved to their place in the sample.
- Final > Build charts: the bitrate of the source and the encode over time, next to the Dolby Vision and HDR10+ charts, for every film.
- View before/after for dirty lines opens at once; it no longer measures again.

## 0.9.10 (2026-12-24)

- Setup: when deew cannot download FFmpeg, it comes from the page of the builds. The release deew looks for disappeared today, and every new installation stopped there.

## 0.9.9 (2026-12-24)

- Trial mux: before an encode, and in the check when you start or queue one, the real mux runs on two seconds of black with your subtitles, languages, names, chapters and tags. What mkvmerge would refuse after hours of encoding stops the encode before it starts. It takes about two seconds.
- Report a problem, in Commands, in Settings > About and next to a failed job: collects versions, settings and the end of the log. Your user name, folders, API keys and release groups are taken out, and film names unless you want them in. You see the whole text; enKode sends nothing.

## 0.9.8 (2026-12-24)

- Beta. Setup on Windows: the first start asks for a folder and installs everything into it: the engine, Python with VapourSynth and VSView, x264, x265, FFmpeg, FFMS2, MKVToolNix and the audio and HDR tools. Every download is checked where its site gives a checksum, and every tool is tried. No administrator is needed.
- App and engine have the same version: after an update of the app, the engine made by the setup is replaced as soon as no job runs. An engine from Git is left alone; the app says when it differs.
- Python: any 3.x of the install manager is found. Before, it had to be exactly 3.14 in one folder.
- MKVToolNix and FFMS2 are part of the tool check.

## 0.9.7 (2026-12-24)

- Queue mux: while another film is encoded, "Run mux" on Mux, Subtitles and Encode becomes "Queue mux". Only audio and mux run; the video is not encoded again.
- Encode: the index of the source shows its percentage in the strip, the queue and the log. Before, it said only "Running".
- New films with a progressive H.264 or HEVC source are opened with FFMS2, which indexes faster than BestSource. The index is made once and kept. Films made before stay with BestSource.
- Subtitles: a word after the language in a file name ("fr-acc", "de-forced") is no longer taken as part of the language code, which stopped the mux after the encode. The check before an encode refuses such codes.
- When BestSource makes an index again, the log says why.

## 0.9.6 (2026-12-24)

- Tests and Encode show again what 0.1 CRF means for the film, in kb/s and in size.
- VSView: a small line at the top shows that it is opening, and how far the index of each video is. The black window is gone.
- Release groups: new films take the group from groups.json. Before, the app always used its own two names. Without the file the groups are now Clear and Small.
- Folders and tools are found next to the engine or on PATH; nothing points to a fixed drive any more.
- Compare: the folders to search for other releases are in compare_folders.json.
- Your own description template can be description_template.local.txt; updates leave it alone.
- MIT licence.

## 0.9.5 (2026-12-24)

- Tests show a real progress bar and finish time, in the strip, the queue and on the film: which CRF runs, how many are left, and the speed. Before, the time was a guess from earlier films.
- Tests: the sample keeps every frame. Its scenes were joined into one file, and on many Blu-rays the decoder dropped frames after each join: 5 889 of 7 500 on one film. New samples are cut as separate scenes. A film keeps its old sample until you choose "cut again".
- Tests: choose the size of the sample, 15 to 100 scenes. The page says what it is made of: scenes spread evenly, plus the darkest, the brightest, the most grain and the flattest.
- Source bitrate: read from the video track. It was worked out from the size of the sample and could be a third too high (40 404 instead of 29 987 kb/s), and with it the "% of the source" and the 75% limit. Older tests show the right number too.
- Create film: with a TMDb key, each file is looked up by title, year and length. A certain match fills in the title and year and saves the IMDb, TMDb and TVDB IDs with the film; otherwise you choose from a list. English or original title with one click. What you typed is never replaced.
- Parts of a film (Part 1, Part 2) get their own year instead of the first year of the folder.
- A batch shows each film as soon as it is created, and its queued tests start then. Before, both waited for the last film or for F5.
- Commands: the list no longer jumps back while a job runs. It shows the shortcuts, and the arrow keys skip what is not available.
- The template of the description is now description_template.txt; a descriere_template.txt in the tools folder still works.
- New shortcuts: Ctrl+Shift+Q for the queue, Ctrl+, for the settings.

## 0.9.4 (2026-12-23)

- Linux: a package with an installer. It brings x264 and x265 with AQ mode 5, sets up VapourSynth, VSView, deew and the HDR tools in the home folder, and tries every tool at the end.
- DEE: choose its folder in Settings > Dependencies. When it is missing, the check before an encode says which track needs it.
- Release groups come from groups.json in the tools folder, one per tier or one for both, instead of fixed names.
- The comparison scripts work from any folder.

## 0.9.3 (2026-12-23)

- Tools: enKode looks for newer versions twice a day and shows a small dot on Tools. Settings > Dependencies starts with the short list of updates and Update all.
- Every update is checked: the download against GitHub's checksum, then the tool itself on a few seconds of sound or picture. When it fails, the old version comes back by itself; Undo brings it back later.
- deew and truehdd are updated together. Nothing is replaced while a job runs.
- FFmpeg and MKVToolNix are checked for newer versions too, with a link to the download.
- A version like 5.9.10 is no longer taken for 5.9.1.

## 0.9.2 (2026-12-23)

**Subtitles**
- Check sync measures every subtitle file against the sound of the film and the best other file: in time, a constant delay, made for another frame rate, another cut, or uneven. SRT, ASS, VTT and PGS files; PGS needs no OCR.
- Repair fixes a constant delay, a wrong frame rate, files that are not UTF-8 and Romanian ş/ţ. Each file is measured again and put back if it did not get better; the original stays in subs\\_orig_timing.
- Copy for AI puts the files, the measurements and the rules on the clipboard. After the AI, Check sync also tells whether words were changed.
- Language codes that do not fit the track name (Chinese Traditional as zh-Hans) are shown before the mux and corrected with one click.

**Audio**
- A warning for dubs beyond the original language, one English dub and commentaries, with one click to leave them out.
- 6.1 stays 6.1 (DD+ with dee_shim); it failed with the current deew. 7.0 is recognised.
- 3 or 4 channels in an unknown arrangement stop with a question instead of a guess that could swap channels.
- Atmos: the result must really have Atmos, and an outdated truehdd is named before the encode. truehdd can be updated in Settings.

## 0.9.1 (2026-12-23)

- Tests: each variant shows its full settings and what the film uses now. The queue shows them too.
- Final: one page without inner tabs. Tags, checks and tools stay folded unless something needs you.
- IDs: before an encode starts or is queued, enKode shows the IMDb, TMDb and TVDB IDs and lets you search or correct them.
- Rename: the pencil next to the release name renames the film and its final MKV without a new mux. An MKV renamed by hand is recognised: keep the new name or put the old one back.

## 0.9.0 (2026-12-23)

**Several films at once**
- Batch: all films in one table, grouped by series, with live predictions for the CRF you type. One confirmation queues the encodes. Tests never start an encode.
- Create films: names for whole series (`ep1.mkv` in `Road to Harbin` becomes `Road.to.Harbin.S01E01...`), problems shown before anything is created, works during an encode, can queue tests and copy settings from another film.
- Film list: sections for what runs, what waits for you and what is finished; series grouped.
- Queue: finish time per job, failed jobs with reason and Retry, several films added at once.

**Release page**
- Description form: sources, credits, comparisons, links and notes are filled in from the film. Edits survive a new mux. One shared description for the episodes of a series.
- Tags once, quality checks in one card, Tracker with filters and Copy BBCode.

**Clearer and calmer**
- One activity strip instead of three rows; about 95 px more room while encoding.
- Tests, Encode and Overview show live settings and expected against real numbers.
- Storage: frees video and test files of verified films.
- Keyboard: Ctrl+1-8, Alt+Up/Down, Ctrl+B, `?`.
- Exit can keep jobs running, and never stops encodes of other programs.

**Fixed**
- Mux stops when a planned audio track is missing; it used to report success.
- One broken film no longer stops the queue or empties the film list.
- After a failed audio or mux step a retry continues; the video is not encoded again.
- Audio tab could clear a finished track; saving another film lost track of the encode; a paused job could stay frozen after a restart.
- Two copies of the app can no longer run at once.
- Test films no longer reach `_releases.csv`; `crf_rec` is filled.

**x265, HDR and Dolby Vision**
- Mastering display comes from the source, not a fixed value. HDR10+ chroma location is right.
- FEL: edge and custom filters are applied in the bake, no stray `BL.hevc`, truncated files are detected.
- 1080p sources keep their size. Profile 5 and HLG are refused with the reason.

**Inside**
- One source for app and engine, Linux work merged. `film.py` (9,585 lines) is a package; `App.tsx`, `app.css` and `lib.rs` are split.

Older versions: 0.7 and 0.8 were internal.
