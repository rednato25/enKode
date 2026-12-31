"""film_notify.py - follows a film.py encode and sends phone pushes (ntfy).

Does not touch the encode: it only reads the process list, x265.log / x264.log and the files in the film folder.

  pythonw film_notify.py --dir "D:\\films\\_work\\<film>" --pid <pid film.py> [--enc-pid <pid x265>]
  python  film_notify.py --test            # a test push

Pushes: the encoder finished (with kb/s and Avg QP), the film.py chain finished (DONE, or FAILED with the reason),
encode stalled (the log stops growing for --stall minutes), frames at 25/50/75/90%.
The ntfy topic comes from the halloy-ntfy config (Documents\\halloy-ntfy\\config.json) or from --topic.
"""
import argparse, ctypes, json, os, re, subprocess, sys, time, urllib.parse, urllib.request
from pathlib import Path

from engine.config import fps_ratio, read_film
from engine.core import LAST_ERROR, _read_json, final_check_reason, trim_log

CFG_PATHS = [Path.home() / r"Documents\halloy-ntfy\config.json"]
LOG = Path(__file__).with_name("film_notify.log")


trim_log(LOG)


def log(msg):
    line = time.strftime("[%Y-%m-%d %H:%M:%S] ") + msg
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass
    try:
        print(line, flush=True)
    except Exception:
        pass


def ntfy_cfg(topic=None):
    server, tp = "https://ntfy.sh", topic
    for p in CFG_PATHS:
        if p.is_file():
            c = json.loads(p.read_text(encoding="utf-8"))
            server = c.get("ntfy_server") or server
            tp = tp or (c.get("topic") or "").strip()
    return server, tp


def push(title, body, prio="default", tags="movie_camera", topic=None):
    server, tp = ntfy_cfg(topic)
    if not tp:
        log("no ntfy topic - not sending: %s" % title)
        return False
    req = urllib.request.Request(server.rstrip("/") + "/" + urllib.parse.quote(tp, safe=""),
                                 data=body.encode("utf-8"), method="POST",
                                 headers={"Title": title.encode("ascii", "replace").decode("ascii"),
                                          "Tags": tags, "Priority": prio,
                                          "Content-Type": "text/plain; charset=utf-8"})
    for _ in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                log("push %r -> %s" % (title, r.status))
                return True
        except OSError as e:
            log("push failed: %s" % e)
            time.sleep(30)
    return False


def low_priority():
    if os.name == "nt":
        kernel = ctypes.WinDLL("kernel32")
        kernel.GetCurrentProcess.restype = ctypes.c_void_p
        kernel.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        kernel.SetPriorityClass(kernel.GetCurrentProcess(), 0x40)  # IDLE
    else:
        os.nice(19)


def alive(pid):
    if not pid:
        return False
    if os.name != "nt":
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
    out = subprocess.run(["tasklist", "/FI", "PID eq %d" % pid, "/NH", "/FO", "CSV"],
                         capture_output=True, text=True, creationflags=0x08000000).stdout
    return ('"%d"' % pid) in out


def tail_text(p, n=4000):
    try:
        with open(p, "rb") as f:
            f.seek(0, 2)
            sz = f.tell()
            f.seek(max(0, sz - n))
            return f.read().decode("utf-8", "replace")
    except OSError:
        return ""


# x264: "x264 [10.8%] 11409/106026 frames @ 22.69 fps | 14829 kb/s | ..."; x265: "[..%] 500/106026 Frames @ 5.50 FPS | ..."
PROG = re.compile(r"(\d+)(?:/(\d+))?\s+Frames?\s+@\s+([\d.]+)\s+FPS\s*\|\s*([\d.]+)\s*kb/s", re.I)
VSP = re.compile(r"Frame:\s*(\d+)/(\d+)(?:\s*\(([\d.]+) fps\))?")
# The encoder's own log. The .vspipe.log files exist only when frames go through Python (no VSScript in the encoder);
# the encoder log is written then too, so they are the last choice.
PROGRESS_LOGS = [("x265.log", "x265"), ("x264.log", "x264"), ("x265.pass1.log", "x265 pass 1"),
                 ("x264.pass1.log", "x264 pass 1"), ("x264.vspipe.log", "x264"), ("x264.pass1.vspipe.log", "x264 pass 1")]
DONE = re.compile(r"encoded (\d+) frames,? (?:in [\d.]+s,? )?\(?([\d.]+) fps\)?, ([\d.]+) kb/s(?:, Avg QP:([\d.]+))?")


def written_since(p, since):
    try:
        return p.is_file() and p.stat().st_mtime >= since
    except OSError:
        return False


def progress(d, since):
    """(frames, fps, kbps or None, label, total frames or None) of the encode running now: from the newest encoder log
    that has a progress line, ignoring logs last written before `since`. None = no progress yet."""
    logs = [(d / name, label) for name, label in PROGRESS_LOGS if written_since(d / name, since)]
    logs.sort(key=lambda x: ("vspipe" not in x[0].name, x[0].stat().st_mtime), reverse=True)
    for p, label in logs:
        text = tail_text(p)
        if "vspipe" in p.name:
            found = VSP.findall(text)
            if found:
                return int(found[-1][0]), float(found[-1][2] or 0), None, label, int(found[-1][1]) or None
        else:
            found = PROG.findall(text)
            if found:
                frame, total, fps, kbps = found[-1]
                return int(frame), float(fps), float(kbps), label, int(total or 0) or None
    return None


def film_facts(d):
    """(release name, frames the encode should have or None) from film.json. Deinterlacing changes the frame count."""
    try:
        cfg = read_film(d)
        frames = int((cfg.get("info") or {}).get("frames") or 0)
        return str(cfg.get("name") or d.name), int(frames * fps_ratio(cfg)) or None
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as e:
        log("film.json could not be read: %s" % e)
        return d.name, None


def result(d, final, final_mtime0, since):
    """What film.py left behind when it ended: ("done" | "video" | "failed", one line of text)."""
    def new(name):
        return _read_json(d / name) if written_since(d / name, since) else {}

    if written_since(final, final_mtime0 + 0.001):
        text = "%s (%.2f GB)" % (final.name, final.stat().st_size / 1e9)
        verify = new("final_verify.json")
        if verify.get("final") == final.name:
            if not verify.get("ok"):
                return "failed", "%s\n%s" % (final_check_reason(d), text)
            return "done", "%s\nChecked: no errors, %d warnings." % (text, int(verify.get("warnings") or 0))
        if not new(LAST_ERROR):
            return "done", text + "\nNot checked."
    error, encode = new(LAST_ERROR), new("encode.json")
    if error.get("reason"):
        return "failed", "film %s: %s" % (error.get("command") or "encode", " ".join(str(error["reason"]).split())[:300])
    if encode.get("error"):
        return "failed", str(encode["error"])
    if encode.get("finished"):
        return "video", "The video is written; run film mux when you want."
    return "failed", ("film.py ended before the video was finished." if encode else "film.py ended without a new final .mkv.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir")
    ap.add_argument("--pid", type=int, help="the film.py process (full chain)")
    ap.add_argument("--enc-pid", type=int, default=None, help="the x265/x264 process (optional)")
    ap.add_argument("--total", type=int, default=None, help="total frames (default from film.json)")
    ap.add_argument("--stall", type=int, default=20, help="minutes without progress = alert")
    ap.add_argument("--every", type=int, default=60, help="seconds between checks")
    ap.add_argument("--topic", default=None)
    ap.add_argument("--test", action="store_true")
    a = ap.parse_args()
    low_priority()

    if a.test:
        sys.exit(0 if push("film_notify: test", "If you see this, notifications work.", tags="white_check_mark",
                           topic=a.topic) else 1)
    if not (a.dir and a.pid):
        ap.error("--dir and --pid are required (or use --test)")

    d = Path(a.dir)
    name, expected = film_facts(d)
    short = name.split(".1080p")[0].split(".2160p")[0].replace(".", " ")
    t_start = time.time() - (0 if not a.enc_pid else 10 ** 9)   # with --enc-pid (encode already running) the old log is included
    final = d / (name + ".mkv")
    final_mtime0 = final.stat().st_mtime if final.is_file() else 0

    def fresh(p):
        return written_since(p, t_start)

    def done_stats():
        for p in (d / "x265.log", d / "x264.log"):
            if fresh(p):
                m = DONE.search(tail_text(p, 20000))
                if m:
                    return m
        return None

    counted = a.total           # the total the encoder itself prints; film.json gives only an estimate
    log("started: %s pid=%s enc=%s total=%s" % (name, a.pid, a.enc_pid, counted or expected))
    push("Encode started: %s" % short, "You will get pushes at 25/50/75/90%, when the encoder finishes and at the end.",
         prio="low", tags="eyes", topic=a.topic)

    marks = [25, 50, 75, 90]
    pr0 = progress(d, t_start)
    if pr0 and (counted or pr0[4] or expected):  # thresholds already passed at startup are not sent again
        marks = [m for m in marks if m > 100.0 * pr0[0] / (counted or pr0[4] or expected)]
    last_key, last_change = None, time.time()
    enc_done_sent = stall_sent = False
    while True:
        pr = progress(d, t_start)
        if pr:
            fr, fps, kbps, lb, seen = pr
            counted = a.total or seen or counted
            total = counted or expected
            if (lb, fr) != last_key:
                last_key, last_change, stall_sent = (lb, fr), time.time(), False
            if total and "pass 1" not in lb:
                pct = 100.0 * fr / total
                while marks and pct >= marks[0]:
                    mk = marks.pop(0)
                    eta = (total - fr) / fps / 3600 if fps else 0
                    push("%s: %d%%" % (short, mk), "%d/%d frames, %.2f fps%s, ~%.1f h left"
                         % (fr, total, fps, (", %.0f kb/s" % kbps) if kbps else "", eta), prio="min", topic=a.topic)
        done = done_stats()
        enc_alive = alive(a.enc_pid) if a.enc_pid else False
        if done and not enc_done_sent and not enc_alive:
            body = "%s frames, %s fps, %s kb/s" % done.groups()[:3]
            if done.group(4):
                body += ", Avg QP %s" % done.group(4)
            if counted and int(done.group(1)) != counted:
                body += "\nWARNING: %s frames out of %d!" % (done.group(1), counted)
            push("Encoder done: %s" % short, body + "\nNext: RPU/audio/mux/verify.", tags="checkered_flag",
                 topic=a.topic)
            enc_done_sent = True
        if last_key and not done and not stall_sent and time.time() - last_change > a.stall * 60 and alive(a.pid):
            push("STALLED? %s" % short, "Progress has not moved for %d min (%s, frame %d)."
                 % (a.stall, last_key[0], last_key[1]), prio="high", tags="warning", topic=a.topic)
            stall_sent = True
        if not alive(a.pid):
            time.sleep(5)
            res, text = result(d, final, final_mtime0, t_start)
            title, prio, tag = {"done": ("DONE", "high", "tada"), "video": ("Encode done (no mux)", "default", "checkered_flag"),
                                "failed": ("FAILED", "high", "rotating_light")}[res]
            push("%s: %s" % (title, short), text, prio=prio, tags=tag, topic=a.topic)
            log("done (%s)" % res)
            return
        time.sleep(a.every)


if __name__ == "__main__":
    main()
