"""Proof pages on slow.pics: generated plots and the Reupscaled Downscale comparison.

The plots exist as pairs of PNGs in the film folder (source + encode). `film plot` makes them and
`ensure_proof_links()` uploads each group as a link-only slow.pics comparison. The result is kept in
`film.json -> links.proofs`, with a fingerprint of the exact images: a changed plot is uploaded again.
`film reupscaled` opens a separate VSView comparison where the smaller encode is upscaled back to
the source size; the slow.pics link its upload yields is saved as `links.proofs.reupscaled` by
`film proof-add reupscaled URL`. The description builder shows all stored proof links under COMPS.
"""
from __future__ import annotations

import hashlib
import http.cookiejar
import json
import re
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib import error, parse, request

from . import paths
from .config import deinterlace, load_film, update_film
from .core import die, run

BASE_URL = "https://slow.pics"
HEADERS = {
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Origin": BASE_URL,
    "Referer": BASE_URL + "/comparison",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) enKode",
}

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
PROOF_STYLES = {
    "deinterlace": ("↕", "#9b59b6"),
    "reupscaled": ("◆", "#3498db"),
    "plots": ("★", "#f1c40f"),
    "bitrate": ("▲", "#1abc9c"),
}
PROOF_TITLE = re.compile(
    r"^(?:(?:Plots|Bitrate) Source vs Encode|Reupscaled Downscale|Deinterlace (?:QTGMC|TIVTC) vs raw)(?: Episode \d+)?$")


class ProofUploadError(RuntimeError):
    pass


def is_proof_title(title):
    """True for the link text our generated proof lines use (not an ordinary comparison)."""
    return bool(PROOF_TITLE.match(str(title or "").strip()))


def proof_groups(d):
    """{kind: [(title, source_png, encode_png)]} for the plot pairs that exist in the film folder."""
    d = Path(d)
    out = {}
    for kind in KINDS:
        items = []
        for title, source, encode in GROUPS[kind]:
            a, b = d / source, d / encode
            if a.is_file() and b.is_file():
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


def proof_lines(release):
    """The generated proof links under COMPS: after the comparisons, Deinterlace, Reupscaled, Plots, Bitrate."""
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
            symbol, colour = PROOF_STYLES[kind]
            mark = "[color=%s]%s[/color]" % (colour, symbol)
            if kind == "reupscaled":
                label = "Reupscaled Downscale"
            elif kind == "deinterlace":
                method = str((stored.get(kind) or {}).get("method") or "qtgmc").upper()
                label = "Deinterlace %s vs raw" % method
            else:
                label = "%s Source vs Encode" % LABELS[kind]
            out.append("%s [url=%s]%s%s[/url] %s" % (mark, url, label, episode, mark))
    return out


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
    return "slow.pics HTTP %s%s" % (getattr(exc, "code", "?"), (": " + text[:300]) if text else "")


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


def upload_proof(kind, groups, name, browser_id, timeout=45, base_url=BASE_URL):
    """Upload one group as a slow.pics comparison. Returns {url, key}. Network errors raise ProofUploadError."""
    base = base_url.rstrip("/")
    host = parse.urlsplit(base).hostname or "slow.pics"
    jar = http.cookiejar.CookieJar()
    opener = request.build_opener(request.HTTPCookieProcessor(jar))
    headers = dict(HEADERS, Origin=base, Referer=base + "/comparison")

    def call(url, data=None, extra=None):
        req = request.Request(url, data=data, headers=dict(headers, **(extra or {})),
                              method="POST" if data is not None else "GET")
        try:
            with opener.open(req, timeout=timeout) as resp:
                return resp.read()
        except error.HTTPError as exc:
            if data is not None and exc.code == 400 and exc.headers.get("X-Error-Message") == "IMAGE_IS_COMPLETE":
                return b""
            raise ProofUploadError(_error_text(exc)) from exc
        except (error.URLError, OSError) as exc:
            raise ProofUploadError("slow.pics: %s" % exc) from exc

    call(base + "/comparison")
    xsrf = _cookie(jar, "XSRF-TOKEN")
    if not xsrf:
        raise ProofUploadError("slow.pics did not send its XSRF cookie")
    _set_cookie(jar, "BROWSER-ID", browser_id, host, secure=base.startswith("https://"))
    payload = {
        "collectionName": ("%s - %s" % (name, LABELS[kind]))[:255],
        "optimizeImages": "true", "desiredFileType": "image/png",
        "hentai": "false", "public": "false", "visibility": "LINK_ONLY", "removeAfter": "",
        "canvasMode": "none", "imageFit": "none", "browserId": browser_id,
    }
    image_data = []
    for j, (title, source, encode) in enumerate(groups):
        raw = [source.read_bytes(), encode.read_bytes()]
        image_data.append(raw)
        comparison = LABELS[kind] + " Source vs Encode"
        if title != LABELS[kind]:
            comparison += " - " + title
        payload["comparisons[%d].name" % j] = comparison
        payload["comparisons[%d].hentai" % j] = "false"
        for i, image in enumerate((source, encode)):
            payload["comparisons[%d].images[%d].name" % (j, i)] = ("Source", "Encode")[i]
            payload["comparisons[%d].images[%d].hashSum" % (j, i)] = hashlib.sha256(raw[i]).hexdigest()
    try:
        answer = json.loads(call(base + "/upload/comparison", parse.urlencode(payload).encode("utf-8"),
                                 {"Content-Type": "application/x-www-form-urlencoded", "X-XSRF-TOKEN": xsrf}))
    except (ValueError, TypeError) as exc:
        raise ProofUploadError("slow.pics returned no valid upload answer: %s" % exc) from exc
    key = str(answer.get("key") or "")
    collection = str(answer.get("collectionUuid") or "")
    images = answer.get("images") or []
    if not key or not collection or len(images) != len(groups) or any(len(row) != 2 for row in images):
        raise ProofUploadError("slow.pics upload answer has no collection key or image ids")
    complete = set(answer.get("completeImageUuids") or [])
    for j, row in enumerate(images):
        for i, image_uuid in enumerate(row):
            if image_uuid in complete:
                continue
            path, raw = (groups[j][1], groups[j][2])[i], image_data[j][i]
            body, content_type = _multipart(
                {"collectionUuid": collection, "imageUuid": image_uuid, "browserId": browser_id}, path.name, raw)
            call("%s/upload/image/%s" % (base, image_uuid), body,
                 {"Content-Type": content_type, "X-XSRF-TOKEN": xsrf})
    return {"url": "%s/c/%s" % (base, key), "key": key}


def ensure_film_proofs(cfg, d, uploader=None, timeout=45):
    """Upload missing or changed plot pairs of one film; returns (new cfg, errors).

    Network or server errors are collected and returned; they never stop the description.
    """
    d = Path(d)
    uploader = uploader or upload_proof
    errors = []
    try:
        groups = proof_groups(d)
        links = _links(cfg)
        stored = links.get("proofs") if isinstance(links.get("proofs"), dict) else {}
        browser_id = str(links.get("proofs_browser_id") or "")
        updates = {}
        for kind in KINDS:
            items = groups.get(kind)
            if not items:
                continue
            digest = fingerprint(items)
            old = stored.get(kind)
            if isinstance(old, dict) and old.get("fingerprint") == digest \
                    and str(old.get("url") or "").startswith(BASE_URL + "/c/"):
                continue
            if not browser_id:
                browser_id = str(uuid.uuid4())
            name = str(cfg.get("name") or d.name)
            try:
                answer = uploader(kind, items, name, browser_id, timeout)
                url = str(answer.get("url") or "") if isinstance(answer, dict) else ""
                if not url.startswith(BASE_URL + "/c/"):
                    raise ProofUploadError("no slow.pics link in the upload answer")
            except Exception as exc:  # a failed proof must not stop a description
                errors.append("%s %s: %s" % (name, LABELS[kind], exc))
                continue
            updates[kind] = {
                "url": url, "key": str(answer.get("key") or url.rsplit("/", 1)[-1]),
                "fingerprint": digest, "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
            }
        if updates:
            def change(latest, updates=updates, browser_id=browser_id):
                links = latest.get("links")
                if not isinstance(links, dict):
                    links = latest["links"] = {}
                proofs = links.get("proofs")
                if not isinstance(proofs, dict):
                    proofs = links["proofs"] = {}
                proofs.update(updates)
                links["proofs_browser_id"] = browser_id
                return True
            cfg = update_film(d, change)
    except OSError as exc:
        errors.append("%s proofs: %s" % (d.name, exc))
    return cfg, errors


def ensure_proof_links(release, uploader=None, timeout=45):
    """Upload the missing or changed plot pairs of every film of a release; returns the problems."""
    errors = []
    for film in release.films:
        film.cfg, film_errors = ensure_film_proofs(film.cfg, film.d, uploader, timeout)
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
    crop_arg = "%d,%d,%d,%d" % (ct, cb, cl, cr)
    ps_tool = paths.ENGINE_DIR / "compare-tool.ps1"
    py_tool = paths.ENGINE_DIR / "compare_tool.py"
    if paths.IS_WINDOWS and ps_tool.is_file():
        cmd = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps_tool),
               "-Files", *inputs, "-OutDir", str(outdir), "-Width", str(active_w),
               "-Crop", crop_arg, "-CropFirst"]
        if getattr(a, "no_tonemap", False):
            cmd += ["-NoTonemap"]
        if getattr(a, "no_labels", False):
            cmd += ["-NoLabels"]
    elif py_tool.is_file():
        cmd = [sys.executable, str(py_tool), "--out-dir", str(outdir), "--crop", crop_arg,
               "--crop-first", "--width", str(active_w)]
        for item in inputs:
            cmd += ["--input", item]
        if paths.VSPY.is_file():
            cmd += ["--vspy", str(paths.VSPY)]
        if paths.FFPROBE.is_file():
            cmd += ["--ffprobe", str(paths.FFPROBE)]
        if paths.VSVIEW.is_file():
            cmd += ["--vsview", str(paths.VSVIEW)]
        if getattr(a, "no_tonemap", False):
            cmd += ["--no-tonemap"]
        if getattr(a, "no_labels", False):
            cmd += ["--no-labels"]
    else:
        die("compare tool is missing: %s" % (ps_tool if paths.IS_WINDOWS else py_tool))
    print("reupscaled proof: %dx%d encode upscaled to %dx%d source; upload from VSView" % (ow, oh, active_w, active_h))
    run(cmd, capture=False)
