"""film subs-check / subs-fix / subs-brief on made-up films: known distortions must be found and undone."""

from __future__ import annotations

import random
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402

from engine import paths  # noqa: E402
from engine import subsync as S  # noqa: E402
from engine.core import run  # noqa: E402

LENGTH = 6000


def film(seed=1, count=900):
    """Start and end of the spoken lines of a film."""
    r, t, out = random.Random(seed), 20.0, []
    while len(out) < count and t < LENGTH - 60:
        d = r.uniform(1.0, 3.5)
        out.append((t, t + d))
        t += d + r.choice((0.2, 0.6, 1.5, 4.0)) * r.uniform(0.6, 1.4)
    return out


def sound(lines):
    level = np.full(LENGTH * S.RATE, -0.6)
    for a, b in lines:
        level[int(a * S.RATE):int(b * S.RATE)] = 0.8
    return np.cumsum(np.r_[0.0, level])


def clock(t):
    ms = int(round(t * 1000))
    return "%02d:%02d:%02d,%03d" % (ms // 3600000, ms // 60000 % 60, ms // 1000 % 60, ms % 1000)


def srt(lines, words="line"):
    return "".join("%d\r\n%s --> %s\r\n<i>%s %d</i>\r\n\r\n" % (i, clock(a), clock(b), words, i) for i, (a, b) in enumerate(lines, 1))


def pgs(lines):
    def segment(t, kind, body):
        return b"PG" + int(round(t * 90000)).to_bytes(4, "big") + bytes(4) + bytes([kind]) + len(body).to_bytes(2, "big") + body
    out = b""
    for a, b in lines:
        for t, objects, state in ((a, 1, 0x80), (b, 0, 0)):
            out += segment(t, 0x16, bytes([7, 128, 4, 56, 16, 0, 0, state, 0, 0, objects])) + segment(t, 0x80, b"")
    return out


class Films(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "subs").mkdir()
        self.lines = film()
        self.cfg = {"name": "F", "info": {"fps": "24000/1001", "frames": 143856}, "subs": []}
        level = sound(self.lines)
        for name, new in (("sound_file", lambda cfg, d: (Path("a.flac"), 0, 0)), ("sound_level", lambda p, t, late: level)):
            p = mock.patch.object(S, name, new)
            p.start()
            self.addCleanup(p.stop)

    def add(self, name, lines, lang="eng", data=None, **kw):
        path = self.d / "subs" / name
        path.write_bytes(data if data is not None else srt(lines, name).encode("utf-8"))
        self.cfg["subs"].append(dict({"file": "subs/" + name, "lang": lang, "name": name}, **kw))
        return path

    def loose(self, move=lambda t: t, seed=5):
        """Another translation: small differences, some lines missing."""
        r = random.Random(seed)
        return [(move(a + r.gauss(0, 0.05)), move(b)) for a, b in self.lines if r.random() > 0.15]

    def rows(self, **kw):
        return S.check_film(self.cfg, self.d, **kw)["tracks"]

    def test_distortions_are_named(self):
        rate = 25 / (24000 / 1001)
        self.add("ref.srt", self.lines)
        self.add("good.srt", self.loose())
        self.add("late.srt", self.loose(lambda t: t + 2.4))
        self.add("fps25.srt", self.loose(lambda t: t / rate))
        self.add("fps24.srt", self.loose(lambda t: t / (24 / (24000 / 1001))))
        self.add("cut.srt", self.loose(lambda t: t + (6 if t > 2500 else 0)))
        self.add("other.srt", film(seed=77))
        rows = self.rows()
        self.assertEqual([r["state"] for r in rows], ["ok", "ok", "shift", "fps", "fps", "cut", "unsure"])
        self.assertEqual(rows[2]["summary"], "Everything is 2.4 s late")
        self.assertEqual(rows[3]["summary"], "Made for 25 fps")
        self.assertEqual(rows[4]["summary"], "Made for 24 fps")
        self.assertRegex(rows[5]["summary"], r"^Another cut: in time until about 0:4\d:\d\d, 6\.0 s late to the end$")
        self.assertEqual([r["fixable"] for r in rows], [False, False, True, True, True, False, False])

    def test_repair_gives_back_the_times_and_keeps_the_words(self):
        rate = 25 / (24000 / 1001)
        self.add("ref.srt", self.lines)
        good = self.loose()
        path = self.add("bad.srt", [((a - 12.5) / rate, (b - 12.5) / rate) for a, b in good if a > 40])
        before = path.read_bytes()
        done = S.fix_film(self.cfg, self.d, {1})
        self.assertTrue(done[0]["ok"], done)
        fixed = S.Subtitle(path)
        errors = [abs(x - a) for x, a in zip(fixed.starts, [a for a, _b in good if a > 40])]
        self.assertLess(max(errors), 0.12)
        self.assertEqual(fixed.lines(), S.Subtitle(self.d / "subs" / S.ORIGINALS / "bad.srt").lines())
        self.assertEqual((self.d / "subs" / S.ORIGINALS / "bad.srt").read_bytes(), before)
        self.assertEqual(self.rows()[1]["state"], "ok")
        self.assertFalse(S.fix_film(self.cfg, self.d, {0})[0]["ok"])       # nothing to repair there

    def test_pgs_is_measured_and_moved_without_ocr(self):
        self.add("ref.srt", self.lines)
        path = self.add("disc.sup", None, data=pgs([(a + 3, b + 3) for a, b in self.lines]))
        row = self.rows()[1]
        self.assertEqual((row["state"], row["cues"]), ("shift", len(self.lines)))
        self.assertTrue(S.fix_film(self.cfg, self.d, {1})[0]["ok"])
        self.assertLess(max(abs(x - a) for x, (a, _b) in zip(S.Subtitle(path).starts, self.lines)), 0.05)

    def test_one_file_alone_is_measured_by_the_sound(self):
        self.add("only.srt", self.loose(lambda t: t + 31))
        row = self.rows()[0]
        self.assertEqual(row["state"], "shift")
        self.assertAlmostEqual(row["offset"], -31, delta=0.15)

    def test_a_repair_the_sound_denies_is_not_offered(self):
        self.add("ref.srt", self.lines)
        self.add("late.srt", self.loose(lambda t: t + 2.4))
        real = S.in_time

        def denies(level, starts, lead=0.0):
            return (False, 0.1, 0.0) if starts is not None and len(starts) < len(self.lines) else real(level, starts, lead)
        with mock.patch.object(S, "in_time", denies):
            row = self.rows()[1]
        self.assertEqual((row["state"], row["fixable"]), ("shift", False))

    def test_romanian_letters_and_encoding(self):
        self.add("ref.srt", self.lines)
        text = srt(self.loose(), "\u015ftiu \u0163ar\u0103")
        ro = self.add("ro.srt", None, lang="rum", data=text.encode("cp1250"))
        tr = self.add("tr.srt", None, lang="tur", data=srt(self.loose(), "\u015feker").encode("utf-8"))
        rows = self.rows()
        self.assertEqual([x["key"] for x in rows[1]["issues"]], ["encoding", "cedilla"])
        self.assertEqual(rows[2]["issues"], [])                              # Turkish really has \u015f
        times = S.Subtitle(ro, "rum").cues
        self.assertTrue(S.fix_film(self.cfg, self.d, {1})[0]["ok"])
        fixed = S.Subtitle(ro, "rum")
        self.assertEqual((fixed.codec, fixed.cues), ("utf-8", times))
        self.assertIn("\u0219tiu \u021bar\u0103", fixed.text)
        self.assertIn(b"\r\n", ro.read_bytes())
        self.assertIn("\u015feker", tr.read_text("utf-8"))

    def test_the_brief_and_the_word_check_after_it(self):
        self.add("ref.srt", self.lines)
        path = self.add("cut.srt", self.loose(lambda t: t + (6 if t > 2500 else 0)))
        text = S.brief(self.cfg, self.d, {1})
        for part in ("Change ONLY the times", str(path), "Another cut", "ref.srt", "23.976 fps", "-6.0"):
            self.assertIn(part, text)
        self.assertIsNone(self.rows()[1]["text"])
        path.write_bytes(S.Subtitle(path).retimed(lambda t: t - (6 if t > 2505 else 0)))
        row = self.rows()[1]
        self.assertEqual((row["state"], row["text"]["changed"]), ("ok", 0))
        path.write_bytes(path.read_bytes().replace(b"cut.srt 7<", b"another word<"))
        self.assertEqual(self.rows()[1]["text"]["changed"], 1)

    def test_forced_short_missing_and_source_tracks(self):
        self.add("ref.srt", self.lines)
        self.add("forced.srt", self.lines, forced=True)
        self.add("short.srt", self.lines[:12])
        self.cfg["subs"] += [{"file": "subs/gone.srt", "lang": "fre", "name": "French"}, {"src_id": 4, "lang": "chi", "name": "Chinese"}]
        self.assertEqual([r["state"] for r in self.rows()], ["ok", "few", "few", "unreadable"])

    def test_disc_cache_is_only_used_after_a_complete_extraction(self):
        source = self.d / "source.mkv"
        source.write_bytes(b"source")
        self.cfg["source"] = str(source)
        folder = self.d / "subs" / S.DISC
        folder.mkdir()
        target = folder / "00.srt"
        target.write_text("partial extraction", encoding="utf-8")
        calls = []

        def extract(command, **_kwargs):
            calls.append(command)
            target.write_bytes(srt(self.lines).encode("utf-8"))
            return mock.Mock(returncode=0, stdout="", stderr="")

        meta = [{"id": 0, "pgs": False, "codec": "SubRip/SRT"}]
        with mock.patch("engine.subs.source_mkv_meta", return_value=(None, meta)), \
                mock.patch.object(S.paths, "MKVEXTRACT", "mkvextract"), \
                mock.patch.object(S.subprocess, "run", side_effect=extract):
            found = S._disc_references(self.cfg, self.d)
            self.assertEqual(len(found), 1)
            self.assertEqual(len(calls), 1)
            self.assertTrue((folder / ".complete").is_file())
            self.assertIn("line 1", target.read_text(encoding="utf-8"))
            # The complete cache is reused: no second extraction.
            self.assertEqual(len(S._disc_references(self.cfg, self.d)), 1)
            self.assertEqual(len(calls), 1)


@unittest.skipUnless(paths.FFMPEG.is_file() and paths.MKVMERGE.is_file(), "needs ffmpeg and mkvmerge")
class Sound(unittest.TestCase):
    """The level is on the clock of the film, whatever file it is read from."""

    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory(prefix="enkode-sound-test-")
        cls.addClassCleanup(tmp.cleanup)
        cls.t = t = Path(tmp.name)
        # silence with one tone at 30 s; the quiet file has none
        for name, tone in (("tone", "between(t,30,34)"), ("quiet", "0")):
            r = run([paths.FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*1000*t)*%s':s=48000:d=90" % tone,
                     "-c:a", "flac", t / (name + ".flac")])
            assert r.returncode == 0, r.stderr
        run([paths.FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "color=s=64x64:r=24:d=100", "-c:v", "libx264", t / "v.264"])
        for name, tracks in (("late", ("--sync", "0:7300", "tone")), ("two", ("quiet", "--sync", "0:7300", "tone")), ("plain", ("quiet",))):
            args = [x if x.startswith("-") or ":" in x else t / (x + ".flac") for x in tracks]
            r = run([paths.MKVMERGE, "-q", "-o", t / (name + ".mkv"), "--default-duration", "0:24p", t / "v.264"] + args)
            assert r.returncode == 0, r.stdout

    def setUp(self):
        store = tempfile.TemporaryDirectory(prefix="enkode-sound-store-")
        self.addCleanup(store.cleanup)
        p = mock.patch.object(S.tempfile, "gettempdir", lambda: store.name)
        p.start()
        self.addCleanup(p.stop)
        film_dir = tempfile.TemporaryDirectory(prefix="enkode-sound-film-")
        self.addCleanup(film_dir.cleanup)
        self.d = Path(film_dir.name)
        (self.d / "audio").mkdir()

    def tone_at(self, source, *audio, final=None):
        cfg = {"name": "F", "source": str(self.t / source), "audio": [dict({"engine": "copy", "track": i}, **e) for i, e in enumerate(audio)]}
        (self.d / "F.mkv").unlink(missing_ok=True)
        if final:
            (self.d / "F.mkv").write_bytes((self.t / final).read_bytes())
        level = S.sound_level(*S.sound_file(cfg, self.d))
        step = np.diff(level)
        return float(np.flatnonzero(step > 1).min()) / S.RATE

    def converted(self, **kw):
        (self.d / "audio" / "01.flac").write_bytes((self.t / "tone.flac").read_bytes())
        return dict({"file": "audio/01.flac", "done": True, "engine": "flac", "default": True}, **kw)

    def test_a_converted_track_counts_from_its_mux_delay(self):
        self.assertAlmostEqual(self.tone_at("plain.mkv", self.converted()), 30, delta=0.1)
        self.assertAlmostEqual(self.tone_at("plain.mkv", self.converted(delay_ms=7300)), 37.3, delta=0.1)
        self.assertAlmostEqual(self.tone_at("plain.mkv", self.converted(delay_ms=-5000)), 25, delta=0.1)     # not from the cache

    def test_a_late_track_of_the_source_or_the_final_stays_late(self):
        self.assertAlmostEqual(self.tone_at("late.mkv", {"default": True}), 37.3, delta=0.1)
        self.assertAlmostEqual(self.tone_at("plain.mkv", self.converted(file="audio/gone.flac"), final="late.mkv"), 37.3, delta=0.1)

    def test_an_added_track_that_is_not_converted_is_read_from_its_own_file(self):
        added = {"default": True, "track": 4, "added_from": {"file": str(self.t / "two.mkv"), "track": 1, "delay_ms": 7300}}
        self.assertAlmostEqual(self.tone_at("plain.mkv", added), 37.3, delta=0.1)
        self.assertAlmostEqual(self.tone_at("plain.mkv", dict(added, delay_ms=1000)), 31, delta=0.1)

    def test_a_source_track_uses_its_number_in_the_source_not_its_place_in_the_list(self):
        self.assertAlmostEqual(self.tone_at("two.mkv", {"default": True, "track": 1}), 37.3, delta=0.1)


class Small(unittest.TestCase):
    def test_clocks_keep_their_style(self):
        self.assertEqual(S._clock(3661.5, "00:00:01,000"), "01:01:01,500")
        self.assertEqual(S._clock(61.25, "00:01.000"), "01:01.250")
        self.assertEqual(S._clock(3661.257, "0:00:01.00"), "1:01:01.26")
        self.assertEqual(S._clock(-4, "00:00:01,000"), "00:00:00,000")

    def test_ass_and_vtt(self):
        with tempfile.TemporaryDirectory() as tmp:
            ass, vtt = Path(tmp) / "a.ass", Path(tmp) / "a.vtt"
            ass.write_text("[Events]\nDialogue: 0,0:00:01.00,0:00:02.50,Main,,0,0,0,,Hello, you\n", encoding="utf-8")
            vtt.write_text("WEBVTT\n\n00:01.000 --> 00:02.500 align:start\nHello\n", encoding="utf-8")
            for path, line in ((ass, "Hello, you"), (vtt, "Hello")):
                sub = S.Subtitle(path)
                self.assertEqual((sub.cues, sub.lines()), ([(1.0, 2.5)], [line]))
                self.assertIn(b"03.", sub.retimed(lambda t: t + 2))

    def test_language_codes(self):
        subs = [{"lang": "zh-Hans", "name": "Chinese Traditional"}, {"lang": "por", "name": "Portuguese (Brazil)"},
                {"lang": "pt-BR", "name": "Portuguese (Brazil)"}, {"lang": "pt-BR", "name": "Portuguese"},
                {"lang": "eng", "name": "English SDH"}, {"lang": "fre", "name": "German"}, {"lang": "eng", "name": "Signs"}]
        self.assertEqual(S.language_code_problems(subs), [(0, "zh-Hans", "zh-Hant"), (1, "por", "pt-BR"), (5, "fre", "ger")])


if __name__ == "__main__":
    unittest.main()
