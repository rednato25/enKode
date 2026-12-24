"""Subtitle language logic: tags, names, SDH/Forced markers and labels, on top of langs_data."""
from __future__ import annotations

import re
import unicodedata

from .langs_data import LANG_VARIANTS, PRETTY_LANGS, SUB_LANG_ALIASES, _LANG_EXTRA_LABELS


def _lang_label_key(value):
    text = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "", text.lower())


LANG_LABEL_TAG = {}
LANG_BASE_LABEL_KEYS = {}


def _register_language_label(label, tag, base):
    key = _lang_label_key(label)
    if not key:
        return
    LANG_LABEL_TAG.setdefault(key, tag)
    LANG_BASE_LABEL_KEYS.setdefault(base, set()).add(key)


def _variant_base(tag):
    part = str(tag).split("-", 1)[0].lower()
    base = SUB_LANG_ALIASES.get(part, part)
    if "-" in base or base not in PRETTY_LANGS:
        base = part
    return base


for _code, _name in PRETTY_LANGS.items():
    _base = SUB_LANG_ALIASES.get(_code.lower(), _code)
    if "-" in _base or _base not in PRETTY_LANGS:
        _base = _code
    _register_language_label(_code, _base, _base)
    _register_language_label(_name, _base, _base)
for _alias, _target in SUB_LANG_ALIASES.items():
    if "-" in _target or _target not in PRETTY_LANGS:
        continue
    _register_language_label(_alias, _target, _target)
for _tag, _name in LANG_VARIANTS.items():
    _base = _variant_base(_tag)
    _register_language_label(_tag, _tag, _base)
    _register_language_label(_name, _tag, _base)
for _label, _tag in _LANG_EXTRA_LABELS.items():
    _register_language_label(_label, _tag, _variant_base(_tag))
# "Norwegian" is a family label as well as the `nor` language; a source track may use it with nob/nno.
for _code in ("nob", "nno"):
    if _code in PRETTY_LANGS:
        for _label in ("norwegian", "nor"):
            _key = _lang_label_key(_label)
            LANG_BASE_LABEL_KEYS.setdefault(_code, set()).add(_key)


def normalize_lang(value):
    raw = str(value or "").strip()
    if not raw:
        return ""
    low = raw.replace("_", "-").lower()
    if low in SUB_LANG_ALIASES:
        return SUB_LANG_ALIASES[low]
    key = _lang_label_key(raw)
    if key in LANG_LABEL_TAG:
        return LANG_LABEL_TAG[key]
    # BCP 47-ish input (e.g. fr-CH, en-gb); known popular variants were handled above.
    parts = [p for p in re.split(r"[-_ ]+", raw.strip()) if p]
    if len(parts) >= 2 and re.fullmatch(r"[A-Za-z]{2,3}", parts[0]):
        base = SUB_LANG_ALIASES.get(parts[0].lower())
        if base and "-" not in base:
            suffix = []
            for part in parts[1:]:
                if len(part) == 4 and part.isalpha():
                    suffix.append(part.capitalize())
                elif len(part) == 2 and part.isalpha():
                    suffix.append(part.upper())
                else:
                    suffix.append(part.lower())
            if base == "chi":
                low_parts = [p.lower() for p in parts[1:]]
                if any(p in ("hans", "cn", "sg") for p in low_parts):
                    return "zh-Hans"
                if any(p in ("hant", "tw", "hk", "mo") for p in low_parts):
                    return "zh-Hant"
            return parts[0].lower() + "-" + "-".join(suffix)
    return raw


def known_language_tag(value):
    """A code mkvmerge accepts: a known language, optionally with a script (Hans), a region (BR, 419) or both.
    Other endings are words from a file name ("fr-acc", "de-forced"), which stop the mux."""
    tag = normalize_lang(value)
    if tag in LANG_VARIANTS or tag in PRETTY_LANGS or tag == "und":
        return True
    return bool(re.fullmatch(r"[A-Za-z]{2,3}(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|\d{3}))?", tag)
                and language_base_code(tag) in PRETTY_LANGS)


def language_base_code(value):
    tag = normalize_lang(value)
    if not tag:
        return ""
    if "-" in tag:
        first = tag.split("-", 1)[0].lower()
        base = SUB_LANG_ALIASES.get(first, first)
        return base if "-" not in base else first
    base = SUB_LANG_ALIASES.get(tag.lower(), tag)
    return base if "-" not in base else tag


def language_name(value):
    tag = normalize_lang(value)
    if not tag:
        return ""
    if tag in LANG_VARIANTS:
        return LANG_VARIANTS[tag]
    if tag in PRETTY_LANGS:
        return PRETTY_LANGS[tag]
    if "-" in tag:
        base_name = PRETTY_LANGS.get(language_base_code(tag))
        if base_name:
            return "%s (%s)" % (base_name, tag.split("-", 1)[1])
    return tag.upper()


def _split_sub_markers(name):
    raw = (name or "").strip()
    sdh = bool(re.search(r"\bsdh\b", raw, re.I)) or ("hearing impaired" in raw.lower())
    pgs = bool(re.search(r"\(\s*pgs\s*\)", raw, re.I)) or bool(re.search(r"\bpgs\b", raw, re.I))
    forced = bool(re.search(r"\(\s*forced\s*\)", raw, re.I))
    core = raw
    core = re.sub(r"\s*\(\s*pgs\s*\)", "", core, flags=re.I)
    core = re.sub(r"\s*\(\s*forced\s*\)", "", core, flags=re.I)
    core = re.sub(r"\s*\(\s*sdh\s*\)", "", core, flags=re.I)
    core = re.sub(r"\bhearing\s+impaired\b", "", core, flags=re.I)
    core = re.sub(r"\bsdh\b", "", core, flags=re.I)
    core = re.sub(r"\bpgs\b", "", core, flags=re.I)
    core = re.sub(r"\s+", " ", core).strip(" -–—")
    return core, sdh, pgs, forced


def _with_sub_markers(base, sdh, pgs, forced):
    out = (base or "").strip()
    if sdh:
        out += " SDH"
    if forced:
        out += " (Forced)"
    if pgs:
        out += " (PGS)"
    return out


def _malformed_double(core, labels):
    m = re.match(r"^(.+?)\s*\((.+)\)$", core)
    if not m:
        return None
    outer = _lang_label_key(m.group(1))
    inner = _lang_label_key(m.group(2))
    if outer in labels and inner in LANG_LABEL_TAG:
        return LANG_LABEL_TAG[inner]
    return None


def language_label_is_bare(lang, name):
    """The source title is only the code/language, not a useful descriptor (e.g. NOB for nob)."""
    core, _sdh, _pgs, _forced = _split_sub_markers(name)
    # "(2)" is the engine's own disambiguation suffix. Treat the base label as
    # auto so a stale suffix can be cleaned once the competing track is no
    # longer enabled for the mux. A real descriptor such as "English (Signs)"
    # is not affected.
    core = re.sub(r"(?:\s*\(\d+\))+$", "", core).strip()
    if not core:
        return True
    base = language_base_code(lang)
    labels = LANG_BASE_LABEL_KEYS.get(base, set())
    key = _lang_label_key(core)
    if key in labels:
        return True
    return _malformed_double(core, labels) is not None


def language_tag_from_label(name):
    core, _sdh, _pgs, _forced = _split_sub_markers(name)
    if not core:
        return None
    key = _lang_label_key(core)
    tag = LANG_LABEL_TAG.get(key)
    if tag:
        return tag
    base = language_base_code(tag or "")
    return _malformed_double(core, LANG_BASE_LABEL_KEYS.get(base, set()))


def pretty_sub_name(lang, name):
    """Track name in the house style: English (GB), Chinese (Traditional), Portuguese (Brazil)."""
    tag = normalize_lang(lang)
    core, sdh, pgs, forced = _split_sub_markers(name)
    if not core or core.lower() == "ocr":
        return _with_sub_markers(language_name(tag), sdh, pgs, forced)
    base = language_base_code(tag)
    labels = LANG_BASE_LABEL_KEYS.get(base, set())
    key = _lang_label_key(core)
    label_tag = LANG_LABEL_TAG.get(key)
    # Exact language label, including variants.
    if key in labels:
        target = tag if "-" in tag or not label_tag or language_base_code(label_tag) != base else label_tag
        return _with_sub_markers(language_name(target), sdh, pgs, forced)
    # Old double labels: "English (English (GB))".
    inner = _malformed_double(core, labels)
    if inner is not None:
        target = tag if "-" in tag or language_base_code(inner) != base else inner
        return _with_sub_markers(language_name(target), sdh, pgs, forced)
    # A custom descriptor that starts with the language label is already labelled.
    prefix = max((item for item in labels if core_key_startswith(key, item)), key=len, default="")
    if prefix:
        return _with_sub_markers(core, sdh, pgs, forced)
    # Common variant words without a full BCP 47 code in the config.
    keyword = _variant_from_keywords(base, core)
    if keyword:
        target = tag if "-" in tag else keyword
        return _with_sub_markers(language_name(target), sdh, pgs, forced)
    return _with_sub_markers(language_name(tag) + " (" + core + ")", sdh, pgs, forced)


def core_key_startswith(key, prefix):
    return len(prefix) >= 3 and key.startswith(prefix)


def _variant_from_keywords(base, text):
    low = text.lower()
    if base == "chi":
        if "traditional" in low or "hant" in low:
            return "zh-Hant"
        if "simplified" in low or "hans" in low:
            return "zh-Hans"
    if base == "spa":
        if "castilian" in low or "spain" in low:
            return "es-ES"
        if "latin american" in low or "latino" in low:
            return "es-419"
        if "mexican" in low or "mexico" in low:
            return "es-MX"
    if base == "por":
        if "brazil" in low:
            return "pt-BR"
        if "european" in low or "portugal" in low:
            return "pt-PT"
    if base == "eng":
        if "british" in low or "uk" in low:
            return "en-GB"
        if "american" in low or "united states" in low:
            return "en-US"
    if base == "srp":
        if "latin" in low or "latn" in low:
            return "sr-Latn"
        if "cyrillic" in low or "cyrl" in low:
            return "sr-Cyrl"
    return None


def source_language_tag(iso, ietf, name):
    tag = normalize_lang(ietf) if ietf else ""
    if "-" in tag:
        return tag
    base = normalize_lang(ietf or iso) or "und"
    label = language_tag_from_label(name)
    if label and language_base_code(label) == language_base_code(base):
        return label
    return base
