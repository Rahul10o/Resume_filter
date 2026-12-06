"""Free PythonAnywhere entry point for the Interview Selection App.

PythonAnywhere imports ``application`` from its generated WSGI file. This
small adapter reuses app.Handler, so routes are not duplicated. It makes no
outbound network calls; Razorpay checkout uses dashboard-created test-mode
Payment Links and Razorpay sends webhooks inbound to this app.
"""

import io
import os
import threading
from email.message import Message
from http import HTTPStatus

import app

PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))

# Safe free-demo defaults. Values set in PythonAnywhere's WSGI file before
# importing this module win because setdefault does not replace them.
os.environ.setdefault("APP_ENV", "demo")
os.environ.setdefault("COOKIE_SECURE", "1")  # PythonAnywhere subdomain is HTTPS
os.environ.setdefault("REQUIRE_EMAIL_VERIFICATION", "0")  # free outbound mail may fail
# Razorpay secrets/links are intentionally not defaulted here. Rahul adds
# test-mode values in PythonAnywhere's WSGI file; never commit real secrets.

_lock = threading.Lock()
_default_application = None


class _CaptureHandler(app.Handler):
    """Handler that captures status/headers instead of using a socket."""

    def send_response(self, status, message=None):
        self.captured_status = status

    def send_header(self, key, value):
        self.captured_headers.append((key, value))

    def end_headers(self):
        pass


def _database_path():
    """Persistent DB beside this project unless DATABASE_PATH overrides it."""
    configured = os.environ.get("DATABASE_PATH", "").strip()
    if configured:
        return configured if os.path.isabs(configured) else os.path.join(
            PROJECT_DIR, configured)
    return os.path.join(PROJECT_DIR, "data", "app.db")


def make_application(db_path=None):
    """Create a WSGI app; tests pass a temporary database path."""
    service = app.Service(db_path or _database_path())

    def application(environ, start_response):
        method = environ.get("REQUEST_METHOD", "GET").upper()
        if method not in ("GET", "POST"):
            body = b"Method not allowed"
            start_response("405 Method Not Allowed", [
                ("Content-Type", "text/plain; charset=utf-8"),
                ("Content-Length", str(len(body))),
            ])
            return [body]

        try:
            length = max(0, int(environ.get("CONTENT_LENGTH") or 0))
        except ValueError:
            length = 0
        raw_body = environ["wsgi.input"].read(length) if length else b""

        headers = Message()
        for key, value in environ.items():
            if key.startswith("HTTP_"):
                headers[key[5:].replace("_", "-").title()] = value
        if environ.get("CONTENT_TYPE"):
            headers["Content-Type"] = environ["CONTENT_TYPE"]
        headers["Content-Length"] = str(len(raw_body))

        path = environ.get("PATH_INFO") or "/"
        if environ.get("QUERY_STRING"):
            path += "?" + environ["QUERY_STRING"]

        handler = object.__new__(_CaptureHandler)
        handler.path = path
        handler.headers = headers
        handler.rfile = io.BytesIO(raw_body)
        handler.wfile = io.BytesIO()
        # REMOTE_ADDR only: forwarded headers can be spoofed by clients.
        handler.client_address = (environ.get("REMOTE_ADDR", ""), 0)
        handler.captured_status = 200
        handler.captured_headers = []

        # app.Handler reads the module-global SERVICE. One free web worker
        # plus this lock keeps that simple design safe.
        with _lock:
            app.SERVICE = service
            if method == "GET":
                handler.do_GET()
            else:
                handler.do_POST()

        body = handler.wfile.getvalue()
        status = handler.captured_status
        start_response(f"{status} {HTTPStatus(status).phrase}",
                       handler.captured_headers)
        return [body]

    return application


def application(environ, start_response):
    """Lazy default app, so importing this file creates no database."""
    global _default_application
    if _default_application is None:
        _default_application = make_application()
    return _default_application(environ, start_response)
