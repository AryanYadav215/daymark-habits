"""Run a loopback server for local development."""

import os
from wsgiref.simple_server import make_server

from .app import create_app, settings

configuration = settings()
port = int(os.environ.get("PORT", "4173"))
with make_server("127.0.0.1", port, create_app(**configuration)) as server:
    print(f"Daymark listening on {configuration['origin']}", flush=True)
    server.serve_forever()
