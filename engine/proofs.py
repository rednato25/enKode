"""Proof pages on slow.pics: generated plots and the Reupscaled Downscale comparison.

The plots exist as pairs of PNGs in the film folder (source + encode), made by the mux and `film plot`. Nothing uploads
them but `film describe --upload-plots`: each group becomes a link-only slow.pics comparison. film.json -> links:

* `proofs`: {kind: {url, key, fingerprint, at}}; the fingerprint is of the exact images, so a changed plot loses its link
* `proofs_uploading`: {kind: {key, collection, images, done, fingerprint}} of an upload that was not finished. The next
  one goes on in the same collection
* `proofs_browser_id`: the uploader slow.pics knows

`film reupscaled` opens a separate VSView comparison where the smaller encode is upscaled back to
the source size; the slow.pics link its upload yields is saved as `links.proofs.reupscaled` by
`film proof-add reupscaled URL`. The description builder shows all stored proof links under COMPS.
"""
from __future__ import annotations

import hashlib
import http.client
import http.cookiejar
import json
import re
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib import error, parse, request

from . import paths
from .config import deinterlace, load_film, read_film, update_film
from .core import _read_json, die, file_lock, run

BASE_URL = "https://slow.pics"
HEADERS = {
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Origin": BASE_URL,
    "Referer": BASE_URL + "/comparison",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) enKode",
}

IMAGE_TRIES = 3
CREATE_TRIES = 3
LIMIT_WAIT = 60         # slow.pics takes one new collection a minute
UPLOAD_WAIT = 2.0       # seconds to wait for another upload of the same film

# title on the slow.pics page, source image, encode image
GROUPS = {
    "plots": (
        ("Dolby Vision", "plot_dv_source.png", "plot_dv.png"),
        ("HDR10+", "plot_hdr10plus_source.png", "plot_hdr10plus.png"),
    ),
    "bitrate": (
        ("Bitrate", "plot_bitrate_source.png", "plot_bitrate.png"),
    ),
}
KINDS = ("plots", "bitrate")
LABELS = {"plots": "Plots", "bitrate": "Bitrate"}
PROOF_TITLE = re.compile(
    r"^(?:(?:Plots|Bitrate) Source vs Encode|Bitrate comparison|HDR plots|Reupscaled Downscale|Deinterlace (?:QTGMC|TIVTC) vs raw)(?: Episode \d+)?$")


class ProofUploadError(RuntimeError):
    """An upload that failed; again: the same request can work in a moment. wait: the seconds slow.pics asks for when it
    refused the request because of its limit, so nothing was made by it."""

    def __init__(self, message, again=False, wait=0):
        super().__init__(message)
        self.again, self.wait = again, wait


def is_proof_title(title):
    """True for the link text our generated proof lines use (not an ordinary comparison)."""
    return bool(PROOF_TITLE.match(str(title or "").strip()))


def _encode_plots_since(d):
    """Time from which a plot of the encode shows the encode that is described now; None when no plot can.

    The plots are drawn from the final .mkv, so mux.json decides: it says which encode the final holds and since when.
    Older films without it: the encoder log."""
    encode, mux = _read_json(d / "encode.json"), _read_json(d / "mux.json")
    if encode.get("started") and not encode.get("finished"):
        return None
    if encode.get("finished") and mux.get("encode_finished") and mux["encode_finished"] != encode["finished"]:
        return None
    try:
        return datetime.strptime(str(mux.get("at")), "%Y-%m-%d %H:%M:%S").timestamp()
    except ValueError:
        logs = [p.stat().st_mtime for p in (d / "x264.log", d / "x265.log") if p.is_file()]
        return max(logs, default=0)


def proof_groups(d):
    """{kind: [(title, source_png, encode_png)]} for the plot pairs in the film folder that show the present encode."""
    d = Path(d)
    since = _encode_plots_since(d)
    if since is None:
        return {}
    out = {}
    for kind in KINDS:
        items = []
        for title, source, encode in GROUPS[kind]:
            a, b = d / source, d / encode
            if a.is_file() and b.is_file() and b.stat().st_mtime >= since:
                items.append((title, a, b))
        if items:
            out[kind] = items
    return out


def fingerprint(groups):
    """One value for exactly these names and bytes, in order; any changed plot gives another value."""
    h = hashlib.sha256()
    for title, source, encode in groups:
        for role, path in (("source", source), ("encode", encode)):
            h.update(("\0%s\0%s\0%s\0" % (title, role, path.name)).encode("utf-8"))
            h.update(hashlib.sha256(path.read_bytes()).digest())
    return h.hexdigest()


def _links(cfg):
    links = cfg.get("links") if isinstance(cfg, dict) else None
    return links if isinstance(links, dict) else {}


def proof_links_for(cfg, d, groups=None):
    """[(kind, url)] whose stored images are still exactly the plots in the folder."""
    links = _links(cfg)
    stored = links.get("proofs") if isinstance(links.get("proofs"), dict) else {}
    groups = proof_groups(d) if groups is None else groups
    out = []
    for kind in KINDS:
        if not groups.get(kind):
            continue
        entry = stored.get(kind)
        if not isinstance(entry, dict):
            continue
        url = str(entry.get("url") or "")
        if not url.startswith(BASE_URL + "/c/") or entry.get("fingerprint") != fingerprint(groups[kind]):
            continue
        out.append((kind, url))
    return out


def proof_rows(release):
    """[(row id, title, url)] of the proofs, for under the comparisons: Deinterlace, Reupscaled, Plots, Bitrate."""
    films = []
    for film in release.films:
        try:
            links = dict(proof_links_for(film.cfg, film.d))
        except OSError:
            links = {}
        proofs = _links(film.cfg).get("proofs")
        stored = {}
        for kind in ("deinterlace", "reupscaled"):
            entry = proofs.get(kind) if isinstance(proofs, dict) else None
            url = str(entry.get("url") or "") if isinstance(entry, dict) else ""
            if url.startswith(BASE_URL + "/c/"):
                links[kind] = url
                stored[kind] = entry
        films.append((film, links, stored))
    out = []
    for kind in ("deinterlace", "reupscaled", "plots", "bitrate"):
        for film, links, stored in sorted(films, key=lambda item: item[0].episode or 0):
            url = links.get(kind)
            if not url:
                continue
            episode = " Episode %d" % film.episode if release.series and film.episode else ""
            if kind == "reupscaled":
                label = "Reupscaled Downscale"
            elif kind == "deinterlace":
                method = str((stored.get(kind) or {}).get("method") or "qtgmc").upper()
                label = "Deinterlace %s vs raw" % method
            else:
                label = {"plots": "HDR plots", "bitrate": "Bitrate comparison"}[kind]
            out.append((("e%02d-" % film.episode if episode else "") + "proof-" + kind, label + episode, url))
    return out


def proof_lines(release):
    """The proof links as BBCode, with the titles they get on their own."""
    return ["[url=%s]%s[/url]" % (url, title) for _row_id, title, url in proof_rows(release)]


def _cookie(jar, name):
    return next((c.value for c in jar if c.name == name and c.value), "")


def _set_cookie(jar, name, value, host, secure=True):
    jar.set_cookie(http.cookiejar.Cookie(
        version=0, name=name, value=value, port=None, port_specified=False,
        domain=host, domain_specified=True, domain_initial_dot=False,
        path="/", path_specified=True, secure=secure, expires=None, discard=True,
        comment=None, comment_url=None, rest={}, rfc2109=False))


def _error_text(exc):
    try:
        text = exc.read().decode("utf-8", "replace")
    except Exception:
        text = ""
    try:
        exc.close()
    except Exception:
        pass
    try:
        text = str(json.loads(text).get("message") or "")
    except (ValueError, AttributeError):        # a page: its title says it
        title = re.search(r"(?is)<title[^>]*>(.*?)</title>", text)
        text = title.group(1) if title else re.sub(r"(?s)<[^>]*>", " ", text)
    text = " ".join(text.split())[:200]
    return "slow.pics HTTP %s%s" % (getattr(exc, "code", "?"), (": " + text) if text else "")


def _limit_wait(exc):
    """Seconds to wait after a 429, 0 for any other answer."""
    if exc.code != 429:
        return 0
    asked = str(exc.headers.get("Retry-After") or "")
    return min(max(int(asked), 1), 2 * LIMIT_WAIT) if asked.isdigit() else LIMIT_WAIT


def _multipart(fields, filename, data):
    boundary = "----enKodeProof" + uuid.uuid4().hex
    chunks = []
    for key, value in fields.items():
        chunks.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
                       % (boundary, key, value)).encode("utf-8"))
    chunks.append(("--%s\r\nContent-Disposition: form-data; name=\"file\"; filename=\"%s\"\r\n"
                   "Content-Type: image/png\r\n\r\n" % (boundary, filename)).encode("utf-8"))
    chunks += [data, ("\r\n--%s--\r\n" % boundary).encode("ascii")]
    return b"".join(chunks), "multipart/form-data; boundary=%s" % boundary


class SlowPics:
    """The upload API of slow.pics for one uploader. Every failure is a ProofUploadError."""

    def __init__(self, browser_id, timeout=45):
        self.base, self.browser_id, self.timeout = BASE_URL.rstrip("/"), browser_id, timeout
        self.jar = http.cookiejar.CookieJar()
        self.opener = request.build_opener(request.HTTPCookieProcessor(self.jar))
        self.xsrf = ""

    def _call(self, path, data=None, content_type=""):
        headers = dict(HEADERS, Origin=self.base, Referer=self.base + "/comparison")
        if data is not None:
            headers.update({"Content-Type": content_type, "X-XSRF-TOKEN": self.xsrf})
        req = request.Request(self.base + path, data=data, headers=headers, method="GET" if data is None else "POST")
        try:
            with self.opener.open(req, timeout=self.timeout) as resp:
                return resp.read()
        except error.HTTPError as exc:
            if data is not None and exc.code == 400 and exc.headers.get("X-Error-Message") == "IMAGE_IS_COMPLETE":
                return b""
            raise ProofUploadError(_error_text(exc), again=exc.code in (408, 429) or exc.code >= 500, wait=_limit_wait(exc)) from exc
        except (error.URLError, http.client.HTTPException, OSError) as exc:
            raise ProofUploadError("slow.pics: %s" % exc, again=True) from exc

    def _post(self, path, data, content_type):
        if not self.xsrf:
            self._call("/comparison")
            self.xsrf = _cookie(self.jar, "XSRF-TOKEN")
            if not self.xsrf:
                raise ProofUploadError("slow.pics did not send its XSRF cookie")
            _set_cookie(self.jar, "BROWSER-ID", self.browser_id, parse.urlsplit(self.base).hostname or "slow.pics",
                        secure=self.base.startswith("https://"))
        return self._call(path, data, content_type)

    def create(self, kind, groups, name):
        """Announce the images of one group -> {key, collection, images: [[source id, encode id]], done: [id]}.
        Repeated only after its limit of one a minute: when just the answer was lost, slow.pics has the collection already."""
        payload = {
            "collectionName": ("%s - %s" % (name, LABELS[kind]))[:255],
            "optimizeImages": "true", "desiredFileType": "image/png",
            "hentai": "false", "public": "false", "visibility": "LINK_ONLY", "removeAfter": "",
            "canvasMode": "none", "imageFit": "none", "browserId": self.browser_id,
        }
        for j, (title, source, encode) in enumerate(groups):
            comparison = LABELS[kind] + " Source vs Encode"
            if title != LABELS[kind]:
                comparison += " - " + title
            payload["comparisons[%d].name" % j] = comparison
            payload["comparisons[%d].hentai" % j] = "false"
            for i, image in enumerate((source, encode)):
                payload["comparisons[%d].images[%d].name" % (j, i)] = ("Source", "Encode")[i]
                payload["comparisons[%d].images[%d].hashSum" % (j, i)] = hashlib.sha256(image.read_bytes()).hexdigest()
        data = parse.urlencode(payload).encode("utf-8")
        for left in range(CREATE_TRIES - 1, -1, -1):
            try:
                raw = self._post("/upload/comparison", data, "application/x-www-form-urlencoded")
                break
            except ProofUploadError as exc:
                if not left or not exc.wait:
                    raise
                time.sleep(exc.wait + 1)
        try:
            answer = json.loads(raw)
        except (ValueError, TypeError) as exc:
            raise ProofUploadError("slow.pics returned no valid upload answer: %s" % exc) from exc
        key, collection = str(answer.get("key") or ""), str(answer.get("collectionUuid") or "")
        images = answer.get("images") or []
        if not key or not collection or len(images) != len(groups) or any(len(row) != 2 for row in images):
            raise ProofUploadError("slow.pics upload answer has no collection key or image ids")
        return {"key": key, "collection": collection, "images": images, "done": list(answer.get("completeImageUuids") or [])}

    def send(self, collection, image, path):
        """One image, tried again when the server is busy or the connection breaks. An image that had arrived is fine."""
        body, content_type = _multipart(
            {"collectionUuid": collection, "imageUuid": image, "browserId": self.browser_id}, path.name, path.read_bytes())
        for left in range(IMAGE_TRIES - 1, -1, -1):
            try:
                self._post("/upload/image/%s" % image, body, content_type)
                return
            except ProofUploadError as exc:
                if not left or not exc.again:
                    raise
                time.sleep(max(exc.wait, 2 * (IMAGE_TRIES - left)))


def plots_to_upload(cfg, d):
    """[{kind, label, started}] of the plots of the present encode without a slow.pics link; started: part of it is there."""
    groups = proof_groups(d)
    linked = dict(proof_links_for(cfg, d, groups))
    pending = _links(cfg).get("proofs_uploading") or {}
    return [{"kind": kind, "label": LABELS[kind],
             "started": (pending.get(kind) or {}).get("fingerprint") == fingerprint(groups[kind])}
            for kind in KINDS if groups.get(kind) and kind not in linked]


def _save_links(d, change):
    """Change film.json -> links under the film lock; returns the new config."""
    def edit(cfg):
        if not isinstance(cfg.get("links"), dict):
            cfg["links"] = {}
        change(cfg["links"])
    return update_film(d, edit)


def _upload_kind(client, d, kind, groups, name):
    digest = fingerprint(groups)
    upload = (_links(read_film(d)).get("proofs_uploading") or {}).get(kind)
    if not isinstance(upload, dict) or upload.get("fingerprint") != digest:
        upload = dict(client.create(kind, groups, name), fingerprint=digest)

    def keep(links):
        links["proofs_browser_id"] = client.browser_id
        links.setdefault("proofs_uploading", {})[kind] = upload

    _save_links(d, keep)            # before the first image: from here on this collection is the only one
    for (_title, source, encode), row in zip(groups, upload["images"]):
        for image, path in zip(row, (source, encode)):
            if image not in upload["done"]:
                client.send(upload["collection"], image, path)
                upload["done"].append(image)
                _save_links(d, keep)

    def finish(links):
        links["proofs_uploading"].pop(kind, None)
        if not links["proofs_uploading"]:
            del links["proofs_uploading"]
        links.setdefault("proofs", {})[kind] = {
            "url": "%s/c/%s" % (client.base, upload["key"]), "key": upload["key"], "fingerprint": digest,
            "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"}

    _save_links(d, finish)


def upload_film_proofs(cfg, d, timeout=45):
    """Upload the plots of one film that have no link yet, or finish an upload that stopped; returns (new cfg, errors)."""
    d, errors = Path(d), []
    name = str(cfg.get("name") or d.name)
    try:
        with file_lock(d / ".proofs.lock", timeout=UPLOAD_WAIT):
            cfg = read_film(d)
            waiting, groups = plots_to_upload(cfg, d), proof_groups(d)
            client = SlowPics(str(_links(cfg).get("proofs_browser_id") or uuid.uuid4()), timeout) if waiting else None
            for item in waiting:
                try:
                    _upload_kind(client, d, item["kind"], groups[item["kind"]], name)
                except ProofUploadError as exc:
                    errors.append("%s %s: %s" % (name, item["label"], exc))
    except (OSError, ValueError) as exc:
        errors.append("%s plots: %s" % (name, exc))
    return read_film(d), errors


def upload_proofs(release):
    """upload_film_proofs for every film of a release; returns the problems."""
    errors = []
    for film in release.films:
        film.cfg, film_errors = upload_film_proofs(film.cfg, film.d)
        errors += film_errors
    return errors

def cmd_proof_add(a):
    """Save the slow.pics link of a separately uploaded proof, e.g. Reupscaled Downscale or deinterlace."""
    if a.kind not in ("reupscaled", "deinterlace"):
        die("unknown proof kind: %s (use reupscaled or deinterlace)" % a.kind)
    cfg, d = load_film(a.dir)
    url = str(a.url).strip().rstrip("/")
    if not re.fullmatch(r"https://slow\.pics/c/[A-Za-z0-9]+", url):
        die("link slow.pics invalid: %s" % a.url)

    def change(latest):
        links = latest.get("links")
        if not isinstance(links, dict):
            links = latest["links"] = {}
        proofs = links.get("proofs")
        if not isinstance(proofs, dict):
            proofs = links["proofs"] = {}
        entry = {"url": url, "key": url.rsplit("/", 1)[-1],
                 "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"}
        if a.kind == "deinterlace":
            entry["method"] = str((deinterlace(latest) or {}).get("method") or "qtgmc").lower()
        proofs[a.kind] = entry
        # It may have been stored as an ordinary comparison before this kind existed.
        urls = links.get("slowpics")
        if isinstance(urls, list) and url in urls:
            links["slowpics"] = [item for item in urls if item != url]
        meta = links.get("slowpics_meta")
        if isinstance(meta, dict):
            meta.pop(url, None)
        return True

    update_film(d, change)
    print("slow.pics proof saved (%s): %s" % (a.kind, url))


def compare_command(a, outdir, crop, inputs, *more):
    """compare_tool.py for a film: the source, its encode, then the others ("path|Label|+N"); crop is top,bottom,left,right."""
    tool = paths.ENGINE_DIR / "compare_tool.py"
    if not tool.is_file():
        die("compare tool is missing: %s" % tool)
    cmd = [sys.executable, str(tool), "--out-dir", str(outdir), "--crop", crop, "--crop-first", *more]
    for item in inputs:
        cmd += ["--input", item]
    for option, program in (("--vspy", paths.VSPY), ("--ffprobe", paths.FFPROBE), ("--vsview", paths.VSVIEW)):
        if program.is_file():
            cmd += [option, str(program)]
    if getattr(a, "no_tonemap", False):
        cmd.append("--no-tonemap")
    if getattr(a, "no_labels", False):
        cmd.append("--no-labels")       # clean image, no name/frame in the top-left corner
    return cmd


def cmd_reupscaled(a):
    """Open a separate VSView comparison: the source against its smaller encode upscaled back to it."""
    cfg, d = load_film(a.dir)
    final = d / (cfg["name"] + ".mkv")
    if not final.is_file():
        die("can't find %s (run film mux first)" % final)
    info = cfg.get("info") or {}
    video = cfg.get("video") or {}
    source = Path(cfg.get("source") or "")
    if not source.is_file():
        die("can't find the source: %s" % source)
    sw, sh = int(info.get("width") or 0), int(info.get("height") or 0)
    ow, oh = int(video.get("width") or 0), int(video.get("height") or 0)
    if not sw or not sh or not ow or not oh:
        die("the source or encode dimensions are missing from film.json; run film probe / film new again")
    crop = video.get("crop") or [0, 0, 0, 0]
    cl, cr, ct, cb = (int(x) for x in crop) if isinstance(crop, (list, tuple)) and len(crop) == 4 else (0, 0, 0, 0)
    active_w, active_h = sw - cl - cr, sh - ct - cb
    if active_w <= ow and active_h <= oh:
        die("the encode is not smaller than the source (%dx%d vs %dx%d active); there is nothing to reupscale"
            % (ow, oh, active_w, active_h))
    outdir = d / "reupscaled"
    outdir.mkdir(exist_ok=True)
    inputs = [str(source) + "|Source", str(final) + "|Encode (reupscaled)"]
    cmd = compare_command(a, outdir, "%d,%d,%d,%d" % (ct, cb, cl, cr), inputs, "--width", str(active_w))
    print("reupscaled proof: %dx%d encode upscaled to %dx%d source; upload from VSView" % (ow, oh, active_w, active_h))
    run(cmd, capture=False, check=True)
