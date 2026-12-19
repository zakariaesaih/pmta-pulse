"""Flask application factory & WSGI entry point."""

from __future__ import annotations

import gzip
import logging
import os
from datetime import timedelta

from flask import Flask, jsonify, request, send_from_directory

from app.config import (
    APP_NAME,
    APP_PORT,
    SECRET_KEY,
    SESSION_COOKIE_SECURE,
    SESSION_LIFETIME_HOURS,
)
from app.app_firewall import firewall_before_request
from app.db import init_db
from app.routes_api import api_bp
from app.security import apply_security_headers, is_https_request, verify_csrf_before_request

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("pmta-tester-web")

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(BASE_DIR, "static")


def create_app() -> Flask:
    app = Flask(__name__, static_folder=STATIC_DIR, static_url_path="/static")
    app.secret_key = SECRET_KEY
    app.config["SESSION_COOKIE_NAME"] = "pmta_tester_session"
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
    app.config["SESSION_COOKIE_SECURE"] = SESSION_COOKIE_SECURE
    app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(hours=SESSION_LIFETIME_HOURS)
    app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 * 1024

    app.register_blueprint(api_bp)
    try:
        from app.ai_agent import ai_bp
        app.register_blueprint(ai_bp)
        from app.ai_autopilot import autopilot_bp
        app.register_blueprint(autopilot_bp)
    except Exception as exc:
        log.warning("AI Agent blueprint not loaded: %s", exc)

    @app.before_request
    def _ip_firewall():
        return firewall_before_request()

    @app.before_request
    def _csrf_guard():
        return verify_csrf_before_request()

    @app.after_request
    def _sec_headers(resp):
        apply_security_headers(resp)
        path = request.path or ""
        ctype_raw = resp.content_type or ""
        ctype = ctype_raw.split(";")[0].strip().lower()

        # Smart Cache-Control: long-lived immutable for versioned static assets, no-store for API/HTML
        if path.startswith("/static/"):
            if request.args.get("v"):
                resp.headers["Cache-Control"] = "public, max-age=2592000, immutable"
            else:
                resp.headers["Cache-Control"] = "public, max-age=300"
        elif path.startswith("/api/") or ctype == "text/html":
            resp.headers["Cache-Control"] = "no-store"

        # Auto-upgrade session cookie with Secure flag when served behind HTTPS
        if is_https_request():
            set_cookies = resp.headers.getlist("Set-Cookie")
            if set_cookies:
                updated = []
                changed = False
                for sc in set_cookies:
                    if sc.startswith("pmta_tester_session=") and "; secure" not in sc.lower():
                        sc = sc + "; Secure"
                        changed = True
                    updated.append(sc)
                if changed:
                    resp.headers.setlist("Set-Cookie", updated)

        # Safe GZip compression for JSON, HTML, CSS, JS, SVG (skip binary/Excel/already encoded)
        accept = (request.headers.get("Accept-Encoding") or "").lower()
        if (
            "gzip" in accept
            and not resp.headers.get("Content-Encoding")
            and resp.status_code == 200
            and ctype in (
                "application/json",
                "text/html",
                "text/css",
                "application/javascript",
                "text/javascript",
                "image/svg+xml",
                "text/plain",
            )
        ):
            if resp.direct_passthrough:
                resp.direct_passthrough = False
            raw = resp.get_data()
            if raw and 512 <= len(raw) <= 8_000_000:
                compressed = gzip.compress(raw, compresslevel=4)
                if len(compressed) < len(raw):
                    resp.set_data(compressed)
                    resp.headers["Content-Encoding"] = "gzip"
                    resp.headers["Content-Length"] = str(len(compressed))
                    vary = resp.headers.get("Vary") or ""
                    if "accept-encoding" not in vary.lower():
                        resp.headers["Vary"] = (vary + ", Accept-Encoding").strip(", ")
        return resp

    @app.errorhandler(404)
    def _not_found(err):
        return jsonify({"ok": False, "error": "Not found"}), 404

    @app.errorhandler(500)
    def _server_error(err):
        log.exception("Unhandled error: %s", err)
        return jsonify({"ok": False, "error": "Internal server error"}), 500

    @app.route("/pmta/monitor/<int:server_id>/", methods=["GET", "POST"])
    @app.route("/pmta/monitor/<int:server_id>/<path:subpath>", methods=["GET", "POST"])
    def pmta_monitor_proxy_route(server_id: int, subpath: str = ""):
        from flask import Response, session as _sess
        if not _sess.get("user_id"):
            return jsonify({"ok": False, "error": "Authentication required"}), 401
        from app.pmta_monitor_proxy import fetch_monitor
        try:
            payload = request.get_data(cache=False, as_text=False) if request.method == "POST" else None
            if payload is not None and len(payload) > 512_000:
                return jsonify({"ok": False, "error": "monitor command is too large"}), 413
            status, headers, body = fetch_monitor(
                server_id,
                subpath,
                request.query_string.decode(),
                proxy_base=f"/pmta/monitor/{server_id}",
                method=request.method,
                body=payload,
                content_type=request.headers.get("Content-Type"),
            )
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 404
        except Exception as exc:
            return jsonify({"ok": False, "error": str(exc)}), 502
        resp = Response(body, status=status)
        for k, v in headers.items():
            resp.headers[k] = v
        return resp

    @app.get("/")
    def index():
        return send_from_directory(STATIC_DIR, "index.html")

    # Ensure schema exists on boot
    try:
        init_db()
    except Exception as exc:
        log.warning("Deferred DB init on startup: %s", exc)

    return app


app = create_app()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=APP_PORT, debug=False)
