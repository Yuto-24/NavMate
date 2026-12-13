"""Serve the local NOTAM origin over a private UNIX socket shared with Web."""

import os
import re
import secrets
import signal
import socket
import sys
from http.client import HTTPConnection, HTTPException
from pathlib import Path

from server import create_app as create_origin_app

HEALTH_PATH = "/healthz"
HEALTH_HEADER = "X-NavMate-Notam-Health"
HEALTH_NONCE = Path("/tmp/notam-health-nonce")
IPC_DIR = Path("/notam-ipc")


def create_app():
    origin = create_origin_app()
    nonce = HEALTH_NONCE.read_bytes()

    async def app(scope, receive, send):
        if scope["type"] == "http" and scope["path"] == HEALTH_PATH:
            valid = (scope["method"] == "GET"
                     and dict(scope["headers"]).get(HEALTH_HEADER.lower().encode()) == nonce)
            await send({"type": "http.response.start", "status": 204 if valid else 404,
                        "headers": [(b"cache-control", b"no-store")]})
            await send({"type": "http.response.body", "body": b""})
        else:
            await origin(scope, receive, send)

    return app


def check_health(socket_path):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as upstream:
            upstream.settimeout(3)
            upstream.connect(str(socket_path))
            connection = HTTPConnection("localhost")
            connection.sock = upstream
            try:
                connection.request("GET", HEALTH_PATH,
                                   headers={HEALTH_HEADER: HEALTH_NONCE.read_text()})
                with connection.getresponse() as response:
                    return response.status == 204
            finally:
                connection.close()
    except (OSError, HTTPException):
        return False


def write_token(path, pending, token):
    fd = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="ascii") as temporary:
        temporary.write(token)
        temporary.flush()
        os.fsync(temporary.fileno())
    pending.replace(path)


def serve(listener):
    import uvicorn

    server = uvicorn.Server(uvicorn.Config(create_app, factory=True, workers=1, access_log=False))
    server.run(sockets=[listener])
    if not server.started:
        raise SystemExit(1)


def main():
    socket_path = IPC_DIR / "notam.sock"
    if sys.argv[1:] == ["health"]:
        raise SystemExit(0 if check_health(socket_path) else 1)
    token_path = IPC_DIR / "origin-token"
    pending_token = IPC_DIR / "origin-token.pending"

    def clear_handoff():
        HEALTH_NONCE.unlink(missing_ok=True)
        token_path.unlink(missing_ok=True)
        pending_token.unlink(missing_ok=True)
        socket_path.unlink(missing_ok=True)

    def terminate(*_):
        raise SystemExit(0)

    # A previous process may have been killed before removing its handoff.
    clear_handoff()
    token = os.getenv("NOTAM_ORIGIN_TOKEN", "")
    if not re.fullmatch(r"[!-~]+", token):
        raise SystemExit("Invalid NOTAM origin token")
    if os.getenv("NOTAM_S2019_ENABLED") != "1":
        raise SystemExit("Set NOTAM_S2019_ENABLED=1 in notam.env")
    for key in ("NOTAM_S2019_ACCOUNT_ID", "NOTAM_S2019_PASSWORD"):
        if not os.getenv(key, "").strip():
            raise SystemExit(f"Missing {key} in notam.env")
    if not re.fullmatch(r"[1-9]\d{0,5}", os.getenv("NOTAM_S2019_DAILY_LIMIT", "")):
        raise SystemExit("Invalid NOTAM_S2019_DAILY_LIMIT in notam.env")
    feeds = {"VITE_NOTAM_AIRPORTS": "NOTAM_AIRPORT_FEED_ENABLED",
             "VITE_NOTAM_FIR": "NOTAM_FIR_FEED_ENABLED"}
    if not any(os.getenv(key) == "1" for key in feeds):
        raise SystemExit("Enable at least one NOTAM feed in .env.local-static")
    for public, backend in feeds.items():
        if os.getenv(public) == "1" and os.getenv(backend) != "1":
            raise SystemExit(f"{public} requires {backend}=1 in notam.env")
    # Before startup and when Uvicorn re-raises a shutdown signal, unwind the cleanup.
    previous = {sig: signal.signal(sig, terminate) for sig in (signal.SIGTERM, signal.SIGINT)}
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
            # Never publish the token before owning its intended address.
            listener.bind(str(socket_path))
            socket_path.chmod(0o600)
            listener.listen()
            HEALTH_NONCE.write_text(secrets.token_hex(16))
            write_token(token_path, pending_token, token)
            serve(listener)
    finally:
        clear_handoff()
        for sig, handler in previous.items():
            signal.signal(sig, handler)


if __name__ == "__main__":
    main()
