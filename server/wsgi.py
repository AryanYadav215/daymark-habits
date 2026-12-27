"""Hosting entry point. Set DAYMARK_ORIGIN to the public HTTPS origin."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from server.app import create_app, settings

application = create_app(**settings())
