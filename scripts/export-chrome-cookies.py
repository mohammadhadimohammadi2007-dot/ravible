"""
Export YouTube cookies from Chrome to a Netscape-format cookies.txt file.

Uses `browser_cookie3`, which reads Chrome's SQLite database + Local State
key even while Chrome is running (unlike `yt-dlp --cookies-from-browser`,
which trips on Chrome's file lock).

Usage:
    python export-chrome-cookies.py <output-path>

Exit codes:
    0  success
    2  no cookies found (Chrome profile not logged in to YouTube)
    3  extraction failed
"""

import sys
import time
import http.cookiejar

try:
    import browser_cookie3
except ImportError:
    print("browser-cookie3 not installed. `pip install browser-cookie3`", file=sys.stderr)
    sys.exit(3)


def dump(cookies, path: str) -> int:
    jar = http.cookiejar.MozillaCookieJar(path)
    count = 0
    for c in cookies:
        # Netscape jar refuses cookies with expires=None; give them a
        # far-future expiry so yt-dlp still uses them.
        if c.expires is None:
            c.expires = int(time.time()) + 60 * 60 * 24 * 365
        jar.set_cookie(c)
        count += 1
    if count == 0:
        return 0
    jar.save(ignore_discard=True, ignore_expires=True)
    return count


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: export-chrome-cookies.py <output-path>", file=sys.stderr)
        return 3
    out = sys.argv[1]
    import os

    # Point at the specific Chrome profile that's signed in to YouTube.
    # Without this, browser_cookie3 grabs the first profile it finds (usually
    # "Default"), which may not be logged in.
    profile = os.environ.get("CHROME_PROFILE", "Profile 10")
    cookie_file = os.path.join(
        os.environ["LOCALAPPDATA"], "Google", "Chrome", "User Data", profile, "Network", "Cookies"
    )
    if not os.path.exists(cookie_file):
        cookie_file = None

    try:
        yt = browser_cookie3.chrome(cookie_file=cookie_file, domain_name=".youtube.com")
        goog = browser_cookie3.chrome(cookie_file=cookie_file, domain_name=".google.com")
    except Exception as e:  # noqa: BLE001
        print(f"extraction failed: {e}", file=sys.stderr)
        return 3

    merged = list(yt) + list(goog)
    n = dump(merged, out)
    if n == 0:
        print("no cookies found", file=sys.stderr)
        return 2
    print(f"wrote {n} cookies to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
