"""Package the static planner as a single offline HTML file, using browser import maps."""

import base64
import json
from pathlib import Path
import re
import sys

DOCS = Path(__file__).resolve().parents[1] / "docs"
ASSETS = DOCS / "assets"
TYPES = {".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png"}


def data_uri(mime, content):
    return f"data:{mime};base64," + base64.b64encode(content).decode("ascii")


def image_uri(name):
    path = ASSETS / name
    return data_uri(TYPES[path.suffix], path.read_bytes())


def stylesheet(match):
    css = (ASSETS / match[1]).read_text("utf-8")
    css = re.sub(r'url\("\./([^"]+)"\)', lambda m: f'url("{image_uri(m[1])}")', css)
    return f"<style>{css}</style>"


def build(output):
    html = (DOCS / "index.html").read_text("utf-8")
    html = html.replace('<link rel="manifest" href="./manifest.webmanifest">', '<meta name="daymark-portable" content="1">')
    html = re.sub(r'<link rel="stylesheet" href="\./assets/([^"]+)">', stylesheet, html)
    html = re.sub(r'\./assets/(mark\.svg|icon-192\.png)', lambda m: image_uri(m[1]), html)
    modules = {}
    for path in sorted(ASSETS.glob("*.mjs")):
        source = path.read_text("utf-8")
        source = re.sub(r'from "\./([\w-]+)\.mjs"', r'from "daymark/\1"', source)
        for page in ("privacy", "delete-account"):
            source = source.replace(f"./{page}.html", f"https://aryanyadav215.github.io/daymark-habits/{page}.html")
        source = source.replace("./downloads/daymark-site-activity.zip",
                                "https://aryanyadav215.pythonanywhere.com/downloads/daymark-site-activity.zip")
        source = source.replace("./android.html", "https://aryanyadav215.pythonanywhere.com/android.html")
        modules["daymark/" + path.stem] = data_uri("text/javascript", source.encode("utf-8"))
    scripts = '<script type="importmap">' + json.dumps({"imports": modules}) + '</script>\n'
    scripts += '<script type="module">import "daymark/app";</script>'
    html = html.replace('<script type="module" src="./assets/app.mjs"></script>', scripts)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(html, "utf-8")


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("outputs/daymark.html"))
