#!/usr/bin/env python3
"""
Persistent yt-dlp worker.

Reads one JSON job per line from stdin, extracts YouTube (or SoundCloud, or
whatever `query` describes), writes one JSON result per line to stdout. On
startup, imports yt_dlp exactly once — so subsequent jobs skip the ~1 s of
Python + yt-dlp module load that every fresh CLI invocation pays for.

The pool controller on the Node side (lib/ytdlp-pool.ts) speaks this
protocol, one worker per subprocess. Malformed input or extraction errors
never bring the worker down; they surface as a single response line and
the worker returns to reading stdin.

Protocol (both directions are single JSON objects, newline-delimited):

  request:
    { "id": "abc123",
      "query": "ytsearch1:radiohead no surprises",
      "format": "bestaudio[abr<=200][ext=m4a]/bestaudio",
      "extractor_args": {"youtube": {"player_client": ["default"]}},
      "socket_timeout": 15 }

  response ok:
    { "id": "abc123",
      "ok": true,
      "url": "https://…googlevideo.com/…",
      "ext": "m4a",
      "mime": "audio/mp4",
      "filesize": 3677879 }

  response error:
    { "id": "abc123", "ok": false, "error": "<message>" }

The single ready line — {"ready": true, "version": "…"} — is emitted before
the worker starts reading stdin so the Node side can gate first-use on
"import finished". Any diagnostic text goes to stderr; stdout is JSON only.
"""

import json
import os
import sys
import traceback


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def emit_err(msg):
    sys.stderr.write(msg + "\n")
    sys.stderr.flush()


try:
    import yt_dlp  # type: ignore
    from yt_dlp.utils import DownloadError  # type: ignore
except Exception as e:  # noqa: BLE001
    emit({"ready": False, "error": f"import_failed: {e}"})
    sys.exit(1)


def mime_for(ext: str, default_mime: str = "audio/mp4") -> str:
    ext = (ext or "").lower()
    if ext == "webm":
        return "audio/webm"
    if ext == "mp3":
        return "audio/mpeg"
    if ext in ("opus", "ogg"):
        return "audio/ogg"
    if ext in ("m4a", "mp4"):
        return "audio/mp4"
    return default_mime


def build_opts(req: dict) -> dict:
    # Mirror the flags the CLI wrapper uses in resolveYtdlp(): quiet output,
    # single result, no live streams, soft socket timeout, proxy from env.
    proxy = req.get("proxy") or os.environ.get("TANDEM_STREAM_PROXY_URL") or None
    if proxy == "":
        proxy = None
    cookies = req.get("cookies_file") or os.environ.get("YT_DLP_COOKIES_FILE") or None
    if cookies and not os.path.exists(cookies):
        cookies = None
    fmt = req.get("format") or "bestaudio"
    socket_timeout = int(req.get("socket_timeout", 15))
    extractor_args = req.get("extractor_args") or {}
    opts = {
        "format": fmt,
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "match_filter": lambda info, incomplete: (
            "is_live" if info.get("is_live") else None
        ),
        "socket_timeout": socket_timeout,
        "retries": 2,
        "extractor_args": extractor_args,
        "skip_download": True,
        # Silence yt-dlp's own logger; we don't want it printing to stdout
        # (which would break protocol) or stderr in the steady state.
        "logger": _NullLogger(),
    }
    if proxy:
        opts["proxy"] = proxy
    if cookies:
        opts["cookiefile"] = cookies
    # bgutil PO token plugin — the CLI passes this via --extractor-args
    # `youtubepot-bgutilhttp:base_url=…`; the Python API accepts it under
    # the same extractor_args key.
    pot_base = os.environ.get("YTDLP_POT_BASE_URL")
    if pot_base:
        opts["extractor_args"] = dict(opts["extractor_args"])
        opts["extractor_args"].setdefault(
            "youtubepot-bgutilhttp", {}
        )["base_url"] = [pot_base]
    return opts


class _NullLogger:
    def debug(self, *args, **kwargs):
        pass

    def info(self, *args, **kwargs):
        pass

    def warning(self, *args, **kwargs):
        pass

    def error(self, msg, *args, **kwargs):
        emit_err(f"[ytdlp] {msg}")


def extract_one(query: str, opts: dict) -> dict:
    # `process=False` skips writing a JSON metadata file and avoids invoking
    # postprocessors we don't need.
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(query, download=False, process=False)
        # For search queries, extract_info returns a playlist with a single
        # entry; peel it.
        if info and info.get("_type") in ("playlist", "multi_video"):
            entries = list(info.get("entries") or [])
            if not entries:
                raise RuntimeError("no search results")
            info = entries[0]
            # Search entries are half-populated — we need to run extract_info
            # again on the resolved URL to get a real format list.
            url = info.get("url") or info.get("webpage_url")
            if url:
                info = ydl.extract_info(url, download=False, process=False)
        if not info:
            raise RuntimeError("no info")
        # Now pick a format matching `format` selector.
        selected = ydl.process_ie_result(info, download=False)
    # `selected` may have url at top level (single format) or under
    # `requested_downloads` / `formats`.
    url = selected.get("url")
    ext = selected.get("ext")
    filesize = selected.get("filesize") or selected.get("filesize_approx") or 0
    if not url:
        # Fall back to the first format that has a URL.
        for f in selected.get("formats", []) or []:
            if f.get("url"):
                url = f["url"]
                ext = f.get("ext")
                filesize = f.get("filesize") or f.get("filesize_approx") or filesize
                break
    if not url:
        raise RuntimeError("no url in extracted info")
    return {
        "url": url,
        "ext": ext or "",
        "mime": mime_for(ext),
        "filesize": int(filesize or 0),
    }


def main() -> None:
    version = getattr(getattr(yt_dlp, "version", None), "__version__", "unknown")
    emit({"ready": True, "version": version})
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
        except Exception as e:  # noqa: BLE001
            emit({"ok": False, "error": f"bad_json: {e}"})
            continue
        req_id = req.get("id") or ""
        query = req.get("query")
        if not query:
            emit({"id": req_id, "ok": False, "error": "missing_query"})
            continue
        try:
            opts = build_opts(req)
            result = extract_one(query, opts)
            emit({"id": req_id, "ok": True, **result})
        except DownloadError as e:  # noqa: BLE001
            # Extraction errors — the CLI wrapper would have seen these on
            # stderr and returned exit != 0.
            emit({"id": req_id, "ok": False, "error": f"download_error: {e}"})
        except Exception as e:  # noqa: BLE001
            emit_err(f"[ytdlp] {traceback.format_exc()}")
            emit({"id": req_id, "ok": False, "error": f"error: {e}"})


if __name__ == "__main__":
    main()
