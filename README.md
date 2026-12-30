# enKode

**A Windows and Linux app that takes a film from Blu-ray remux to finished release:** crop, quality tests, x264/x265 encode, audio, subtitles, mux, checks and description, all in one window.

![The film overview in enKode](docs/images/overview.png)

[Install](#install) · [Your first film](#your-first-film) · [Screens](#screens) · **[How to change anything](docs/GUIDE.md)** · [Changelog](app/CHANGELOG.md) · [Licence](LICENSE)

## What it does

- **Finds the right quality.** It encodes short samples at a few CRF values, measures them, and predicts the bitrate and size of the whole film.
- **You decide.** Tests only recommend. An encode starts only when you start it or queue it.
- **Works through a queue.** Line up films and tests, see when each one finishes, and close the window: the queue goes on.
- **Handles many films at once.** Series and batches share one table.
- **Checks the result.** The final MKV is verified against the plan: video, audio, subtitles, chapters and IDs.
- **Writes the description.** Sources, comparisons, notes and encoder logs become BBCode, ready to copy.

The pictures on this page show invented numbers on old films.

## Install

> **Beta.** The whole way from remux to release works and is used on real films, but the program is young. Keep your sources.

You need Windows 10 or 11 (x64), a processor with AVX2, and about 5 GB free, plus room for films. On Linux, follow [the Linux instructions](linux/README.md).

1. **Install the app.** Download `enKode_<version>_x64-setup.exe` from [Releases](https://github.com/rednato25/enKode/releases) and run it. It is not signed, so Windows may show a warning: **More info → Run anyway**.
2. **Press Set up enKode.** Choose a folder on a disk with room for films. The app downloads Python with VapourSynth and VSView, the encoders, FFmpeg, MKVToolNix and the audio and HDR tools into it, then tries each of them. No administrator is needed.

That is all. When **Tools** in the title bar has a green dot, you are ready. Later versions update the app and the engine together.

For DD+, DD, AAC and Atmos you also need your own copy of DEE, the Dolby encoder. Give its folder in the setup or later in **Settings → Dependencies**. Without it, FLAC and Copy work.

<details>
<summary>Use your own tools, or a Git checkout</summary>

Clone this repository, choose **I have the tools already**, and fill in the folders in **Settings → Paths & engine**. **Settings → Dependencies** lists every tool and what is missing: Python with VapourSynth and BestSource, FFMS2, FFmpeg, MKVToolNix, x264, x265, deew and flac. An engine from Git is updated with `git pull`.

</details>

## Your first film

1. **Create it.** Press `Ctrl+N` and drop the remux in the window. With a TMDb key (**Settings → API keys**), the title, year and IDs are filled in. Keep **Transparent** and **Queue tests**.
2. **Check the picture.** On **Video**, press **Before/after crop** and make sure no black bars are left.
3. **Choose the CRF.** When the film moves to **Needs you**, open **Tests** and press **Use CRF**. A ratio of about 1.00 is the target.
4. **Check the tracks.** Look through **Audio**, **Subtitles** and **Mux**: tracks, IDs and chapters. **Add / check → Check sync** tells you which subtitle files are out of time.
5. **Encode.** This comes last because an encode goes on to audio and mux by itself. On **Encode**, start it or add it to the queue. The mux is tried on two seconds first, so a bad subtitle does not cost you hours.
6. **Release.** On **Final**, read the checks, finish the description, and press **Copy BBCode**.

The large button on each film always shows the next step.

### Words you will see

| Word | Meaning |
|---|---|
| **CRF** | The quality setting. Lower means better quality and a larger file |
| **Transparent** | Looks like the source. Uses CRF. Group `Clear` unless you [change it](docs/GUIDE.md#defaults-for-new-films) |
| **Compact** | Smaller, at a fixed bitrate of 11,950 kb/s. Group `Small` unless you change it |
| **Ratio** | Whether the film gets enough bits. About 1.00 is right; lower is too few |
| **VMAF** | A picture quality score from 0 to 100. **5% low** is the score of the worst frames |
| **Mux** | Putting video, audio, subtitles and chapters into one MKV |

## Screens

### Tests: pick the quality

Type any CRF to see the predicted bitrate, size and encode time for the whole film.

![Tests with the recommended CRF](docs/images/tests.png)

### Encode: follow the progress

![A running encode](docs/images/encode.png)

### Final: check and publish

The form on the left builds the description on the right.

![The description form and its preview](docs/images/final.png)

<details>
<summary><b>More screens:</b> create, video, audio, subtitles, mux, batch, queue, storage</summary>

**Create films.** Several files become a table with title, season and episode.

![Creating two episodes](docs/images/create-film.png)

**Video.** Crop, size, quality and encoder settings.

![Video settings](docs/images/video.png)

**Audio.** One row per track.

![Audio tracks](docs/images/audio.png)

**Subtitles.** Check sync finds files made for another frame rate or another cut.

![Subtitle sync check](docs/images/subtitles-sync.png)

**Mux.** Title, IDs and chapters.

![Mux settings](docs/images/mux.png)

**Batch.** Choose the CRF of many films in one table.

![Batch table](docs/images/batch.png)

**Queue.** What runs next, and when it finishes.

![Encode queue](docs/images/queue.png)

**Storage.** Free the space of finished films.

![Disk space per film](docs/images/storage.png)

</details>

## Documentation

| I want to… | Read |
|---|---|
| Change a setting, a default, a color or a page | [Guide: how to change anything](docs/GUIDE.md) |
| See what is new | [Changelog](app/CHANGELOG.md) |
| Use the command line, or know exactly how the engine behaves | [Engine notes](docs/ENGINE.md) |
| Use the drag-and-drop scripts | [Scripts](scripts/README.md) |
| Build or develop the app | [App README](app/README.md) |
| Run it on Linux | [Install on Linux](linux/README.md), [how the port works](docs/linux.md) |

## What is where

```text
app/         the desktop app: React in app/src, Rust in app/src-tauri
engine/      the engine: tests, encode, audio, subtitles, mux, description
film.py      starts the engine; also the command line (film.cmd)
_engines/    final check and audio helpers
linux/       installer and package for Linux
windows/     setup of the tools on Windows, part of the installer
scripts/     drag-and-drop scripts and the release script
docs/        guide, engine notes and pictures
tests/       engine tests
```

The main repository is on [git.gay](https://git.gay/rednato25/enKode), with a copy on [GitHub](https://github.com/rednato25/enKode). The code is under the [MIT licence](LICENSE); the tools it calls have their own.
