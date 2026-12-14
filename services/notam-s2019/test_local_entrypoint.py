import os
import signal
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import local_entrypoint


class LocalEntrypointTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, clear=True, NOTAM_S2019_ENABLED="1",
                                     NOTAM_S2019_ACCOUNT_ID="fixture", NOTAM_S2019_PASSWORD="fixture",
                                     NOTAM_S2019_DAILY_LIMIT="1", NOTAM_AIRPORT_FEED_ENABLED="1",
                                     VITE_NOTAM_AIRPORTS="1"))

    def test_missing_password_stops_before_serving(self):
        self.check_invalid_setting("NOTAM_S2019_PASSWORD", NOTAM_S2019_PASSWORD="")

    def test_missing_advertised_feed_stops_before_serving(self):
        self.check_invalid_setting("NOTAM_FIR_FEED_ENABLED", VITE_NOTAM_FIR="1")

    def check_invalid_setting(self, message, **settings):
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.object(local_entrypoint, "IPC_DIR", Path(directory)),
            patch.object(local_entrypoint, "HEALTH_NONCE", Path(directory) / "health"),
            patch.dict(os.environ, NOTAM_ORIGIN_TOKEN="fixture", **settings),
            patch.object(local_entrypoint.socket, "socket") as listener,
        ):
            with self.assertRaisesRegex(SystemExit, message):
                local_entrypoint.main()
            listener.assert_not_called()

    def test_signal_after_token_handoff_cleans_up_before_uvicorn_starts(self):
        write_token = local_entrypoint.write_token

        def stop_after_handoff(path, pending, token):
            write_token(path, pending, token)
            signal.raise_signal(signal.SIGTERM)

        with tempfile.TemporaryDirectory() as directory:
            ipc = Path(directory)
            health_file = ipc / "health-nonce"
            with (
                patch.dict(os.environ, NOTAM_ORIGIN_TOKEN="fixture"),
                patch.object(local_entrypoint, "IPC_DIR", ipc),
                patch.object(local_entrypoint, "HEALTH_NONCE", health_file),
                patch.object(local_entrypoint, "write_token", stop_after_handoff),
                patch.object(local_entrypoint.sys, "argv", ["local_entrypoint.py"]),
                patch.object(local_entrypoint, "serve") as serve,
            ):
                with self.assertRaises(SystemExit) as stopped:
                    local_entrypoint.main()
                self.assertEqual(stopped.exception.code, 0)
                serve.assert_not_called()
                self.assertEqual(list(ipc.iterdir()), [])

    def test_restart_replaces_stale_handoff(self):
        with tempfile.TemporaryDirectory() as directory:
            ipc = Path(directory)
            socket_path = ipc / "notam.sock"
            token_file = ipc / "origin-token"
            pending_file = ipc / "origin-token.pending"
            health_file = ipc / "health-nonce"
            token_file.write_text("stale-token")
            pending_file.write_text("interrupted-token")
            health_file.write_text("stale-health-nonce")
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as dead_service:
                dead_service.bind(str(socket_path))
            self.assertFalse(local_entrypoint.check_health(socket_path))

            def serve(listener):
                self.assertEqual(listener.getsockname(), str(socket_path))
                self.assertEqual(socket_path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(token_file.stat().st_mode & 0o777, 0o600)
                self.assertEqual(token_file.read_text(), "fixture")
                self.assertFalse(pending_file.exists())
                self.assertNotEqual(health_file.read_text(), "stale-health-nonce")
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                    client.connect(str(socket_path))

            with (
                patch.object(local_entrypoint, "IPC_DIR", ipc),
                patch.object(local_entrypoint, "HEALTH_NONCE", health_file),
                patch.dict(os.environ, NOTAM_ORIGIN_TOKEN="fixture"),
                patch.object(local_entrypoint.sys, "argv", ["local_entrypoint.py"]),
                patch.object(local_entrypoint, "serve", side_effect=serve) as mocked,
            ):
                local_entrypoint.main()
                mocked.assert_called_once()
                self.assertEqual(list(ipc.iterdir()), [])

    def test_empty_whitespace_and_multiline_token_never_open_listener(self):
        with tempfile.TemporaryDirectory() as directory:
            ipc = Path(directory)
            for token in ("", "   ", "fixture\nmore"):
                token_file = ipc / "origin-token"
                token_file.write_text("stale-token")
                with (
                    patch.dict(os.environ, NOTAM_ORIGIN_TOKEN=token),
                    patch.object(local_entrypoint, "IPC_DIR", ipc),
                    patch.object(local_entrypoint, "HEALTH_NONCE", ipc / "health"),
                    patch.object(local_entrypoint.sys, "argv", ["local_entrypoint.py"]),
                    patch.object(local_entrypoint.socket, "socket") as listener,
                ):
                    with self.assertRaisesRegex(SystemExit, "Invalid NOTAM origin token"):
                        local_entrypoint.main()
                    listener.assert_not_called()
                    self.assertFalse(token_file.exists())
