"""Local static delivery: serialized main/feed builds and an atomic publication pointer.

This is a container entrypoint, not a deployment CLI. Only generated volumes are
writable; no Project store, host checkout, Docker socket or provider token is used.
"""

from __future__ import annotations

import argparse
import errno
import fcntl
import functools
import json
import os
import posixpath
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from http.client import HTTPConnection, HTTPException
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote
from urllib.request import urlopen

if not __package__ and Path(__file__).parent.name == "static_ops":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

NOTAM_KEYS = ("VITE_NOTAM_AIRPORTS", "VITE_NOTAM_FIR")
PUBLIC_KEYS = ("VITE_TAF_PROXY_URL", *NOTAM_KEYS)
MASKED_ERROR_KEYS = ("LOCAL_SOURCE_CI_TOKEN", "VITE_DEV_FIREBASE_API_KEY", "VITE_TAF_PROXY_URL")
DEV_FIREBASE_KEYS = ("VITE_DEV_FIREBASE_API_KEY", "VITE_DEV_FIREBASE_AUTH_DOMAIN",
                     "VITE_DEV_FIREBASE_PROJECT_ID", "VITE_DEV_FIREBASE_APP_ID")
SHA = re.compile(r"[a-f0-9]{40}")
RELEASE = re.compile(r"r-[a-f0-9]{32}")
MSM_CACHE_MAX_BYTES = 20 * 1024**3
MSM_CACHE_MAX_AGE_DAYS = 7
NOTAM_PATH = re.compile(r"/api/notam/(airports/[A-Z]{4}|fir/RJJJ)\.json")
NOTAM_QUERY = re.compile(r"from=[0-9]{10}&to=[0-9]{10}")
NOTAM_CONNECTIONS = threading.BoundedSemaphore(8)
NOTAM_TIMEOUT = 8


def utc() -> str:
    return datetime.now(UTC).isoformat()


JST = timezone(timedelta(hours=9))


def elapsed(seconds: float) -> str:
    minutes, seconds = divmod(round(seconds), 60)
    return (f"{minutes}分" if minutes else "") + f"{seconds}秒"


def summary(name, values):
    subject = "main" if values.get("kind") == "main" else "気象"
    sha = values.get("sha", "")[:7]
    if name == "weather_unchanged":
        return "気象を確認  変更なし"
    if name == "weather_refresh":
        return "気象の更新を開始"
    if name == "published":
        run = datetime.strptime(values["run"], "%Y%m%d%H%M%S").replace(tzinfo=UTC)
        duration = elapsed(values["seconds"])
        if values["e2e_seconds"] is not None:
            duration += f"（E2E {elapsed(values['e2e_seconds'])}）"
        identity = sha + "｜" if subject == "main" else ""
        return (f"{subject}をLocalに反映  {identity}MSM {run.astimezone(JST):%m/%d %H:%M} "
                f"JST初期値｜{duration}")
    if name == "update_held":
        reason = ("CI証跡を取得できず" if values["error"] == "Source CI evidence unavailable"
                  else "CIの成功をまだ確認できないため更新せず")
        return f"main更新保留  {sha}｜{reason}"
    if name == "update_superseded":
        return f"{subject}更新保留  {sha}｜対象の版が変わったため更新せず"
    if name == "update_failed":
        reason = values.get("phase") or values["error"]
        return f"{subject}更新失敗  {sha}｜{' '.join(reason.split())[:120]}"
    if name == "msm_cache_collected" and values["deleted_files"]:
        return f"キャッシュ整理  {values['deleted_files']}ファイル削除"
    if name == "msm_cache_cleanup_failed":
        return "キャッシュ整理失敗  取得キャッシュの整理を完了できず"
    if name == "detail_cleanup_failed":
        return "詳細ログの整理に失敗"
    if name == "updater_error":
        return "Updater失敗  更新処理を継続できず"
    return None


def load(path: Path) -> dict:
    return json.loads(path.read_bytes())


def atomic_json(path: Path, value: dict) -> None:
    temporary = path.with_name("." + path.name + "-" + uuid.uuid4().hex)
    with temporary.open("x") as stream:
        json.dump(value, stream, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.chmod(0o600)
    temporary.replace(path)


def pointer(root: Path, name: str, target: Path) -> None:
    temporary = root / (".pointer-" + uuid.uuid4().hex)
    temporary.symlink_to(target.relative_to(root))
    temporary.replace(root / name)


def prune_msm_cache(cache: Path, *, maximum_bytes: int, maximum_age_days: int) -> dict:
    """Prune disposable payloads only while the updater owns the idle writer lock.

    The producer's file locks do not cover all later reads. Callers must serialize
    the entire build with collection; never unlink library lock files or follow links.
    Published NPZ payloads are separate files in the publication volume.
    """
    if cache.parent.is_symlink() or cache.is_symlink():
        raise ValueError("MSM cache root must not be a symlink")

    def scan_error(error):
        raise error

    files = []
    directories = []
    for name in ("raw", "normalized", "listings"):
        root = cache / name
        if root.is_symlink() or not root.exists():
            continue
        for directory, children, names in os.walk(root, onerror=scan_error, followlinks=False):
            parent = Path(directory)
            children[:] = [name for name in children if not (parent / name).is_symlink()]
            directories.append(parent)
            for name in names:
                path = parent / name
                info = path.lstat()
                if stat.S_ISREG(info.st_mode):
                    files.append((info.st_mtime, info.st_size, path))
    remaining = sum(size for _, size, _ in files)
    cutoff = time.time() - maximum_age_days * 86400
    deleted = 0
    for modified, size, path in sorted(files):
        if modified >= cutoff and remaining <= maximum_bytes:
            break
        path.unlink()
        remaining -= size
        deleted += 1
    for directory in reversed(directories):
        try:
            directory.rmdir()
        except OSError as error:
            if error.errno not in (errno.ENOTEMPTY, errno.EEXIST):
                raise
    return {"deleted_files": deleted, "remaining_bytes": remaining,
            "maximum_bytes": maximum_bytes, "maximum_age_days": maximum_age_days}


@dataclass(frozen=True)
class Settings:
    source: Path
    state: Path
    published: Path
    tooling: Path = Path("/opt/runtime")
    port: int = 8123
    retry: int = 900
    weather_interval: int = 3600
    job_timeout: int = 2700
    msm_cache_max_bytes: int = MSM_CACHE_MAX_BYTES
    msm_cache_max_age_days: int = MSM_CACHE_MAX_AGE_DAYS
    notam_enabled: bool = False
    notam_ipc: Path = Path("/notam-ipc")

    def __post_init__(self):
        if self.msm_cache_max_bytes <= 0 or self.msm_cache_max_age_days <= 0:
            raise ValueError("MSM cache retention limits must be positive")

    @classmethod
    def environment(cls) -> Settings:
        """Read container paths and port; build credentials are not part of these settings."""
        return cls(Path(os.getenv("LOCAL_SOURCE", "/git/repo/current")),
                   Path(os.getenv("LOCAL_STATE", "/state")),
                   Path(os.getenv("LOCAL_PUBLISHED", "/published")),
                   Path(os.getenv("LOCAL_TOOLING", "/opt/runtime")),
                   int(os.getenv("LOCAL_PORT", "8123")),
                   msm_cache_max_bytes=int(os.getenv("LOCAL_MSM_CACHE_MAX_BYTES",
                                                     str(MSM_CACHE_MAX_BYTES))),
                   msm_cache_max_age_days=int(os.getenv("LOCAL_MSM_CACHE_MAX_AGE_DAYS",
                                                        str(MSM_CACHE_MAX_AGE_DAYS))),
                   notam_enabled=os.getenv("LOCAL_NOTAM_ENABLED") == "1")

    def active(self, name: str = "current") -> Path | None:
        """Resolve only generated release directories, independently of private worker state."""
        path = self.published / name
        if not path.is_symlink():
            return None
        target = path.resolve(strict=True)
        if target.parent != self.published.resolve() / "releases" or not RELEASE.fullmatch(
            target.name
        ):
            raise ValueError("Invalid publication pointer")
        return target


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def interrupt_socket(upstream):
    try:
        upstream.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass  # The request already closed its socket.


class StaticHandler(QuietHandler):
    cache_control = "no-cache"

    def __init__(self, *args, settings: Settings, **kwargs):
        """Snapshot one root per connection so a switch cannot mix bytes within a response."""
        self.settings = settings
        self.root = settings.active()
        super().__init__(*args, directory=str(self.root or settings.published / "absent"),
                         **kwargs)

    def parse_request(self):
        if not super().parse_request():
            return False
        # Intercept the namespace before dispatch so even unsupported HTTP methods
        # cannot fall through to SimpleHTTPRequestHandler or its generic 501.
        path = unquote(self.path.partition("?")[0])
        normalized = posixpath.normpath("/" + path.lstrip("/"))
        if not (path.startswith("/api/") or normalized.startswith("/api/")):
            return True
        target = self.requestline.split()[1]
        raw_path, _, query = target.partition("?")
        match = NOTAM_PATH.fullmatch(raw_path)
        if (not self.settings.notam_enabled or self.command != "GET" or not match
                or (query and not NOTAM_QUERY.fullmatch(query))):
            self.notam_reply(404, cache_control="no-store")
        else:
            self.proxy_notam(target, (8 if match[1] == "fir/RJJJ" else 2) * 1024**2)
        return False

    def notam_reply(self, status, body=b'{"status":"failed"}', *,
                    cache_control="private, no-store"):
        self.close_connection = True
        self.connection.settimeout(NOTAM_TIMEOUT)
        self.cache_control = cache_control
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if status == 202:
            self.send_header("Retry-After", "3")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def proxy_notam(self, target, limit):
        if not NOTAM_CONNECTIONS.acquire(blocking=False):
            self.notam_reply(503)
            return
        try:
            try:
                status, body = self.fetch_notam(target, limit)
            except (OSError, ValueError, HTTPException):
                status, body = 503, b'{"status":"failed"}'
        finally:
            NOTAM_CONNECTIONS.release()
        self.notam_reply(status, body)

    def fetch_notam(self, target, limit):
        deadline = time.monotonic() + NOTAM_TIMEOUT
        token = (self.settings.notam_ipc / "origin-token").read_text(encoding="ascii")
        if not re.fullmatch(r"[!-~]+", token):
            raise ValueError("Invalid NOTAM origin token")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("NOTAM origin deadline exceeded")
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as upstream:
            upstream.settimeout(remaining)
            upstream.connect(str(self.settings.notam_ipc / "notam.sock"))
            # A socket's inactivity timeout alone does not bound a slow stream of bytes.
            with upstream.dup() as watchdog_socket:
                timer = threading.Timer(max(0, deadline - time.monotonic()),
                                        interrupt_socket, args=(watchdog_socket,))
                timer.start()
                try:
                    # HTTPConnection uses only this connected socket and never follows redirects.
                    connection = HTTPConnection("localhost")
                    connection.sock = upstream
                    try:
                        connection.request("GET", target, headers={
                            "Authorization": f"Bearer {token}", "Connection": "close",
                        })
                        with connection.getresponse() as response:
                            status = response.status
                            if status not in (200, 202, 403, 404, 429, 503):
                                raise ValueError("Unexpected NOTAM origin status")
                            body = response.read(limit + 1)
                    finally:
                        connection.close()
                finally:
                    timer.cancel()
        if time.monotonic() >= deadline or len(body) > limit:
            raise ValueError("NOTAM origin response exceeded limits")
        return status, body

    def do_GET(self):
        """Distinguish first-start preparation from a missing file in a published artifact."""
        if self.root is None:
            self.send_error(503)
        else:
            super().do_GET()

    def do_HEAD(self):
        """Apply the same first-start readiness rule to header-only requests."""
        if self.root is None:
            self.send_error(503)
        else:
            super().do_HEAD()

    def list_directory(self, path):
        self.send_error(404)
        return None

    def end_headers(self):
        self.send_header("Cache-Control", self.cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-Frame-Options", "DENY")
        super().end_headers()

@contextmanager
def local_server(directory: Path):
    """Loopback only, ephemeral port; candidate tests never use the real browser origin."""
    handler = functools.partial(QuietHandler, directory=str(directory))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


class Superseded(Exception):
    """A completed main build no longer matches the desired source."""


class Stopped(Exception):
    """Container shutdown, not an update failure."""


class Updater:
    def __init__(self, settings: Settings):
        """Resume persisted main backoff while scheduling a fresh weather check on startup."""
        self.s = settings
        for path in (settings.state, settings.published, settings.published / "releases"):
            path.mkdir(parents=True, exist_ok=True)
        for name in ("work", "sources", "logs", "cache"):
            (settings.state / name).mkdir(exist_ok=True, mode=0o700)
        self.status = load(settings.state / "status.json") if (
            settings.state / "status.json").exists() else {}
        self.stop = threading.Event()
        self.deadline = 0.0
        self.env = {}
        self.log = None
        self.job_id = None
        self.started = 0.0
        self.e2e_seconds = None
        self.failed_phase = None
        self.mutex = threading.Lock()
        # Restart always rechecks the feed, without retrying a known failed main too soon.
        self.next_weather = 0.0
        self.source_inventory = None

    def new_id(self) -> str:
        logs = self.s.state / "logs"
        while True:
            value = uuid.uuid4().hex
            if not any(logs.glob(f"*-{value[:8]}*")):
                return value

    def event(self, name: str, **values) -> None:
        logs = self.s.state / "logs"
        identity = self.job_id or self.new_id()
        prefix = "job" if self.job_id else "event"
        record = {"at": utc(), "event": name, "id": identity, **values}
        if "error" in record:
            for key in MASKED_ERROR_KEYS:
                secret = os.getenv(key)
                if secret:
                    record["error"] = record["error"].replace(secret, "[redacted]")
        try:
            with (logs / f"{prefix}-{identity}.jsonl").open("a") as stream:
                stream.write(json.dumps(record) + "\n")
            if not self.job_id:
                standalone = sorted((p for p in logs.glob("event-*.jsonl")
                                     if re.fullmatch(r"event-[a-f0-9]{32}\.jsonl", p.name)
                                     and p.is_file() and not p.is_symlink()),
                                    key=lambda p: p.stat().st_mtime_ns)
                for path in standalone[:-10]:
                    path.unlink()
        except OSError:
            stamp = datetime.fromisoformat(record["at"]).astimezone(JST)
            print(f"{stamp:%H:%M:%S}  詳細ログの保存・整理に失敗  [{prefix}:{identity[:8]}]",
                  flush=True)
        message = summary(name, record)
        if message:
            if name in {"update_held", "update_failed", "update_superseded",
                        "updater_error", "msm_cache_cleanup_failed", "detail_cleanup_failed"}:
                message += f"  [{prefix}:{identity[:8]}]"
            timestamp = datetime.fromisoformat(record["at"]).astimezone(JST)
            print(f"{timestamp:%H:%M:%S}  {message}", flush=True)

    def source_validation(self, kind: str, sha: str, *, inventory: bool = True) -> dict | None:
        """CI failures hold new apps; active-SHA weather falls back to local checks."""
        from scripts.static_ops import source_ci

        client = source_ci.GitHub(os.getenv("LOCAL_SOURCE_CI_TOKEN", ""))
        started = time.monotonic()
        try:
            receipt = source_ci.require_success(client, sha, main_only=kind == "main")
        except source_ci.Unavailable:
            self.event("source_ci", kind=kind, sha=sha,
                       result="WAIT" if kind == "main" else "RERUN",
                       seconds=round(time.monotonic() - started, 3))
            if kind == "main":
                raise
            return None
        value = (source_ci.web_inventory(client, client.download, receipt, self.s.tooling)
                 if inventory else None)
        self.event("source_ci", kind=kind, **receipt, result="VERIFIED",
                   web_inventory=value is not None, seconds=round(time.monotonic() - started, 3))
        return value

    def save_status(self, **values) -> None:
        """Serialize heartbeat and job writes to private, atomically replaced status."""
        with self.mutex:
            self.status.update(values)
            self.status["heartbeat"] = time.time()
            atomic_json(self.s.state / "status.json", self.status)

    def desired(self) -> tuple[str, Path]:
        """Pin Git-sync's current worktree and verify its commit inside the source volume."""
        source = self.s.source.resolve(strict=True)
        if not source.is_relative_to(self.s.source.parent.resolve()):
            raise ValueError("Git synchronization escaped its volume")
        sha = subprocess.check_output(
            ["git", "-c", f"safe.directory={source}", "-C", str(source), "rev-parse", "HEAD"],
            text=True, timeout=10).strip()
        if not SHA.fullmatch(sha):
            raise ValueError("Invalid synchronized commit")
        return sha, source

    def run(self, args: list[str], cwd: Path, *, capture: bool = False) -> str:
        """Bound the entire job and kill descendants on timeout or container shutdown."""
        if self.stop.is_set():
            raise Stopped()
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Update exceeded 45 minutes")
        with subprocess.Popen(args, cwd=cwd, env=self.env, start_new_session=True,
                              stdout=subprocess.PIPE if capture else self.log,
                              stderr=self.log) as process:
            while True:
                try:
                    output, _ = process.communicate(timeout=min(2, remaining))
                    break
                except subprocess.TimeoutExpired:
                    remaining = self.deadline - time.monotonic()
                    if self.stop.is_set() or remaining <= 0:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.communicate()
                        if self.stop.is_set():
                            raise Stopped() from None
                        raise TimeoutError("Update exceeded 45 minutes") from None
            if process.returncode:
                raise RuntimeError(f"Step failed ({process.returncode}): {' '.join(args[:5])}")
        return output.decode() if capture else ""

    def clone(self, source: Path, destination: Path, sha: str) -> None:
        """Copy objects independently, trusting foreign ownership only in the job's HOME."""
        # Local clone's upload-pack does not inherit command-line safe.directory.
        # Its protected config lives ONLY in this job's disposable HOME, never on the host.
        home = Path(self.env["HOME"])
        if not home.is_relative_to(self.s.state / "work"):
            raise ValueError("Git configuration must stay in the isolated job HOME")
        git_dir = self.run(["git", "-c", f"safe.directory={source}", "-C", str(source),
                            "rev-parse", "--absolute-git-dir"], self.s.state,
                           capture=True).strip()
        for safe in (str(source), git_dir):
            self.run(["git", "config", "--global", "--add", "safe.directory", safe], self.s.state)
        self.run(["git", "-c", f"safe.directory={source}", "-c",
                  f"safe.directory={git_dir}",
                  "clone", "--no-hardlinks", "--no-checkout", str(source),
                  str(destination)], self.s.state)
        self.run(["git", "checkout", "--detach", sha], destination)

    def checked(self, phase: str, args: list[str], app: Path) -> None:
        started = time.monotonic()
        success = False
        try:
            self.run(args, app)
            success = True
        finally:
            seconds = round(time.monotonic() - started, 3)
            if phase == "e2e":
                self.e2e_seconds = seconds
            if not success:
                self.failed_phase = phase
            self.event("validation_phase", phase=phase, status="OK" if success else "BLOCKED",
                       seconds=seconds)

    def configuration(self, *, include_notam: bool = True) -> dict:
        """Keep development storage separate from production accounts and Legacy migration."""
        config = {}
        for key in PUBLIC_KEYS:
            if key in NOTAM_KEYS and (not include_notam or os.getenv("LOCAL_NOTAM_ENABLED") != "1"):
                continue
            value = os.getenv(key, "")
            if key in NOTAM_KEYS and value not in ("", "1"):
                raise ValueError(f"{key} must be empty or 1")
            if value:
                config[key] = value
        if os.getenv("LOCAL_SHARED_PROJECTS") == "1":
            if os.getenv("VITE_DEV_FIREBASE_PROJECT_ID") != "navmate-6b281":
                raise ValueError("Shared development requires the NavMate-dev Firebase project")
            for key in DEV_FIREBASE_KEYS:
                if not os.getenv(key, "").strip():
                    raise ValueError(f"Missing development Firebase setting: {key}")
                config[key] = os.environ[key]
            config["VITE_DEV_SHARED_PROJECTS"] = "1"
        return config

    def build(self, kind: str, sha: str, source: Path, job: Path) -> Path | None:
        """Reuse repository tools; always build app+feed together from one fixed SHA."""
        app, feed = job / "app", job / "feed"
        home = job / "home"
        home.mkdir()
        current = self.s.active()
        if kind == "weather" and current:
            config = self.configuration(include_notam=False)
            active_config = load(current / "release.json").get("configuration", {})
            config.update({key: active_config[key] for key in NOTAM_KEYS if key in active_config})
        else:
            config = self.configuration()
        self.env = {"PATH": os.environ["PATH"], "HOME": str(home),
                    "PLAYWRIGHT_BROWSERS_PATH": os.getenv("PLAYWRIGHT_BROWSERS_PATH",
                                                          "/opt/browsers"),
                    "PIP_DISABLE_PIP_VERSION_CHECK": "1", "PYTHONDONTWRITEBYTECODE": "1",
                    "PIP_CACHE_DIR": str(self.s.state / "cache/pip"),
                    "npm_config_cache": str(self.s.state / "cache/npm"),
                    **dict.fromkeys(NOTAM_KEYS, ""), **config}
        if os.getenv("LOCAL_NOTAM_ENABLED") == "1" or any(key in config for key in NOTAM_KEYS):
            self.env["LOCAL_NOTAM_ENABLED"] = "1"
        expected_run = None
        if kind == "weather" and current:
            raw = self.run([sys.executable, str(self.s.tooling /
                            "scripts/static_ops/preflight_feed.py"), "--catalog",
                            str(current / "weather/msm/catalog.json"),
                            "--github-output", str(job / "preflight-output")],
                           self.s.tooling, capture=True)
            preflight = json.loads(raw)
            if not preflight["proceed"]:
                self.event("weather_unchanged", sha=sha)
                return None
            self.event("weather_refresh", sha=sha)
            expected_run = preflight["upstream_run"]
        self.clone(source, app, sha)
        self.run([sys.executable, "-m", "venv", "--system-site-packages", str(job / "venv")],
                 self.s.state)
        python = str(job / "venv/bin/python")
        self.env["PATH"] = str(job / "venv/bin") + os.pathsep + self.env["PATH"]
        self.env["AUTONAVLOG_REFERENCE_PYTHON"] = python
        self.env["AUTONAVLOG_MSM_FEED"] = str(feed)
        wheels = list((app / "vendor").glob("jma_gpv_weather-*.whl"))
        if len(wheels) != 1 or not wheels[0].is_file():
            raise ValueError("Candidate must contain exactly one weather wheel")
        # Resolve the candidate's exact pyproject pin, independent of updater tooling.
        self.run([python, "-m", "pip", "install", "setuptools>=69", "wheel",
                  str(wheels[0].relative_to(app)), ".[msm,test]"], app)
        self.run(["npm", "--prefix", "web", "ci"], app)
        evidence = job / "source-ci-web.json"
        evidence.write_text(json.dumps(self.source_inventory))
        reused = set()
        for check in ("typecheck", "test:static-artifact") if self.source_inventory else ():
            # This trusted helper runs after the candidate's normal locked install.
            try:
                self.run(["node", str(self.s.tooling / "web/scripts/source-ci-inventory.mjs"),
                          "matches", str(evidence), check], app)
                reused.add(check)
            except RuntimeError:
                pass
        self.event("source_checks", sha=sha, reused=sorted(reused))
        if current:
            shutil.copytree(current / "weather/msm", feed)
        else:
            feed.mkdir()
        producer = app / "scripts/prepare_msm_feed.py"
        validator = [sys.executable, str(self.s.tooling / "scripts/static_ops/validate_feed.py")]
        report_file = job / "feed-report.json"
        reuse = None
        if kind == "main" and current:
            reuse = json.loads(self.run([*validator, str(feed), "--try-reuse-for", str(app)],
                                        self.s.tooling, capture=True))
        if reuse:
            report = json.dumps(reuse)
            self.event("msm_reused", sha=sha, **reuse)
        elif kind == "weather":
            report = self.run([python, str(self.s.tooling / "scripts/static_ops/refresh_feed.py"),
                               "--producer", str(producer), "--output", str(feed), "--cache",
                               str(self.s.state / "cache/msm"), "--expected-run", expected_run],
                              app, capture=True)
        else:
            report = self.run([python, str(producer), "--output", str(feed), "--cache",
                               str(self.s.state / "cache/msm"), "--hours", "25", "--full-run"],
                              app, capture=True)
        if not reuse:
            report_file.write_text(report)
            self.run([*validator, str(feed), str(report_file)], self.s.tooling)
        for args in ([python, "scripts/validate_release.py"],
                     [python, "scripts/validate_performance_data.py", "data/performance"],
                     [python, "scripts/validate_runtime_data.py", "data"],
                     [python, "scripts/export_schemas.py", "--check"],
                     [python, "-m", "pytest", "tests/unit/test_version.py"]):
            self.checked("source-validation", args, app)
        if "typecheck" not in reused:
            self.checked("source-validation", ["npm", "--prefix", "web", "run", "typecheck"], app)
        self.checked("static-build",
                     ["npm", "--prefix", "web", "run", "build:static", "--", "--local-runtime"],
                     app)
        if "test:static-artifact" not in reused:
            self.checked("artifact-tests",
                         ["npm", "--prefix", "web", "run", "test:static-artifact"], app)
        dist = app / "web/dist-static"
        self.run(["npm", "--prefix", "web", "exec", "--", "playwright", "install", "chromium"],
                 app)
        with local_server(dist) as origin:
            self.env["AUTONAVLOG_LOCAL_URL"] = origin
            self.checked("e2e", ["npm", "--prefix", "web", "run", "test:static"], app)
        # Browser checks can cross a forecast-hour boundary. Revalidate at publication time.
        report_file.write_text(report)
        self.run([*validator, str(dist / "weather/msm"), str(report_file),
                  *(["--reused"] if reuse else [])], self.s.tooling)
        self.run(["npm", "--prefix", str(self.s.tooling / "web"), "run", "check:static",
                  "--", str(dist), "--local-runtime"], self.s.tooling)
        release = load(dist / "release.json")
        if (release["commit"] != sha or release["dirty"] is not False
                or release["configuration"] != config):
            raise ValueError("Candidate identity/configuration mismatch")
        if kind == "main" and self.desired()[0] != sha:
            raise Superseded()
        archive = self.s.state / "sources" / sha
        if not archive.exists():
            temporary = job / "source-archive"
            self.clone(app, temporary, sha)
            temporary.replace(archive)
        return dist

    def promote(self, dist: Path, sha: str, kind: str) -> None:
        """Recheck candidate identity before switching the complete publication pointer."""
        if kind == "main":
            self.source_validation(kind, sha, inventory=False)
        old = self.s.active()
        if kind == "main" and self.desired()[0] != sha:
            raise Superseded()
        if kind == "weather" and (old is None or load(old / "release.json")["commit"] != sha):
            raise Superseded()
        target = self.s.published / "releases" / ("r-" + uuid.uuid4().hex)
        shutil.copytree(dist, target)
        for path in [target, *target.rglob("*")]:
            if path.is_symlink():
                raise ValueError("Symlink in publication")
            path.chmod(0o755 if path.is_dir() else 0o644)
        if kind == "main" and self.desired()[0] != sha:
            shutil.rmtree(target)
            raise Superseded()
        if old:
            pointer(self.s.published, "previous", old)
        pointer(self.s.published, "current", target)
        catalog = load(target / "weather/msm/catalog.json")
        self.save_status(active_sha=sha, last_success=utc(), expires_at=catalog["expires_at"],
                         last_error=None)
        self.event("published", kind=kind, sha=sha, release=target.name,
                   seconds=time.monotonic() - self.started, e2e_seconds=self.e2e_seconds,
                   expires_at=catalog["expires_at"], run=max(a["run"] for a in catalog["assets"]))

    def collect_msm_cache(self) -> None:
        """Report cleanup failures separately; they must not undo a valid publication."""
        try:
            result = prune_msm_cache(self.s.state / "cache/msm",
                                     maximum_bytes=self.s.msm_cache_max_bytes,
                                     maximum_age_days=self.s.msm_cache_max_age_days)
        except (OSError, ValueError) as error:
            self.event("msm_cache_cleanup_failed", error=str(error))
        else:
            self.event("msm_cache_collected", **result)

    def collect(self) -> None:
        """Bound generated histories and leave unrelated operator files untouched."""
        keep = {p for name in ("current", "previous") if (p := self.s.active(name))}
        for path in (self.s.published / "releases").iterdir():
            if RELEASE.fullmatch(path.name) and path.is_dir() and not path.is_symlink():
                if path not in keep:
                    shutil.rmtree(path)
        commits = {load(path / "release.json")["commit"] for path in keep}
        for path in (self.s.state / "sources").iterdir():
            if SHA.fullmatch(path.name) and path.is_dir() and not path.is_symlink():
                if path.name not in commits:
                    shutil.rmtree(path)
        logs = sorted((p for p in (self.s.state / "logs").iterdir()
                       if re.fullmatch(r"job-[a-f0-9]{32}\.log", p.name)
                       and p.is_file() and not p.is_symlink()), key=lambda p: p.stat().st_mtime)
        for path in logs[:-10]:
            path.unlink()
            try:
                path.with_suffix(".jsonl").unlink(missing_ok=True)
            except OSError as error:
                self.event("detail_cleanup_failed", error=str(error))
        self.collect_msm_cache()

    def attempt(self, kind: str, sha: str, source: Path) -> bool:
        """Isolate failures and enforce retention after success, failure and supersession."""
        # serve() holds updater.lock throughout this method. No child is running yet.
        self.job_id = self.new_id()
        name = "job-" + self.job_id
        self.started = time.monotonic()
        self.e2e_seconds = None
        self.failed_phase = None
        try:
            return self.run_attempt(kind, sha, source, name)
        finally:
            self.job_id = None

    def run_attempt(self, kind: str, sha: str, source: Path, name: str) -> bool:
        from scripts.static_ops.source_ci import Unavailable

        self.collect_msm_cache()
        job = self.s.state / "work" / name
        job.mkdir(mode=0o700)
        self.deadline = time.monotonic() + self.s.job_timeout
        self.event("update_started", kind=kind, sha=sha)
        self.save_status(running={"kind": kind, "sha": sha, "started_at": utc()})
        try:
            with (self.s.state / "logs" / (name + ".log")).open("wb") as stream:
                self.log = stream
                self.source_inventory = self.source_validation(kind, sha)
                dist = self.build(kind, sha, source, job)
                if dist is not None:
                    self.promote(dist, sha, kind)
            return True
        except Superseded:
            self.event("update_superseded", kind=kind, sha=sha)
            return True
        except Stopped:
            raise
        except Exception as error:
            self.save_status(last_error={"kind": kind, "sha": sha, "at": utc(),
                                         "message": str(error), "log": name + ".log"})
            held = kind == "main" and isinstance(error, Unavailable)
            self.event("update_held" if held else "update_failed", kind=kind, sha=sha,
                       error=str(error), log=name + ".log", phase=self.failed_phase)
            return False
        finally:
            self.log = None
            shutil.rmtree(job)
            self.collect()
            self.save_status(running=None)

    def tick(self, now: float) -> None:
        """Check active-SHA weather first; a rejected main has an independent retry clock."""
        active = self.s.active()
        if active and now >= self.next_weather:
            sha = load(active / "release.json")["commit"]
            success = self.attempt("weather", sha, self.s.state / "sources" / sha)
            self.next_weather = time.time() + (self.s.weather_interval if success else self.s.retry)
        try:
            desired, source = self.desired()
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            self.save_status(source_error=str(error))
            return
        self.save_status(desired_sha=desired, source_error=None)
        active = self.s.active()
        if active:
            release = load(active / "release.json")
            try:
                config = self.configuration()
            except ValueError:
                config = None  # Let the candidate attempt record the failure and apply backoff.
            if (release["commit"] == desired
                    and release.get("configuration", {}) == config):
                return
        if (self.status.get("failed_main_sha") == desired
                and now < self.status.get("retry_main_at", 0)):
            return
        success = self.attempt("main", desired, source)
        self.save_status(failed_main_sha=None if success else desired,
                         retry_main_at=0 if success else time.time() + self.s.retry)

    def serve(self) -> None:
        """Hold one volume-wide writer lock and keep heartbeat alive during child builds."""
        with (self.s.state / "updater.lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            for abandoned in (self.s.state / "work").iterdir():
                if (re.fullmatch(r"job-[a-f0-9]{32}", abandoned.name)
                        and abandoned.is_dir() and not abandoned.is_symlink()):
                    shutil.rmtree(abandoned)
            self.collect()

            def heartbeat():
                while not self.stop.wait(15):
                    self.save_status()

            self.save_status(running=None)
            threading.Thread(target=heartbeat, daemon=True).start()
            for sig in (signal.SIGTERM, signal.SIGINT):
                signal.signal(sig, lambda *_: self.stop.set())
            try:
                while not self.stop.is_set():
                    try:
                        self.tick(time.time())
                    except Stopped:
                        break
                    except Exception as error:
                        self.save_status(last_error={"at": utc(), "message": str(error)})
                        self.event("updater_error", error=str(error))
                    self.stop.wait(30)
            finally:
                self.stop.set()


def healthy(settings: Settings, mode: str) -> bool:
    """Keep Web liveness independent from forecast expiry, but surface stale updater data."""
    try:
        if mode == "health-web":
            with urlopen(f"http://127.0.0.1:{settings.port}/release.json", timeout=3) as response:
                value = json.load(response)
            return value["dirty"] is False and bool(SHA.fullmatch(value["commit"]))
        status = load(settings.state / "status.json")
        active = settings.active()
        if active is None or time.time() - status["heartbeat"] > 90:
            return False
        catalog = load(active / "weather/msm/catalog.json")
        return datetime.fromisoformat(catalog["expires_at"].replace("Z", "+00:00")) > (
            datetime.now(UTC))
    except (OSError, ValueError, KeyError):
        return False


def main() -> None:
    """Select a container role or internal health probe without a host deployment CLI."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("web", "updater", "health-web", "health-updater"))
    args = parser.parse_args()
    if "LOCAL_COMPOSE_PROFILE" in os.environ:
        profile = os.environ["LOCAL_COMPOSE_PROFILE"]
        if profile not in ("", "notam"):
            parser.error("COMPOSE_PROFILES must be empty or notam")
        os.environ["LOCAL_NOTAM_ENABLED"] = "1" if profile else "0"
    settings = Settings.environment()
    if args.mode.startswith("health-"):
        raise SystemExit(0 if healthy(settings, args.mode) else 1)
    if args.mode == "web":
        ThreadingHTTPServer(("0.0.0.0", settings.port), functools.partial(
            StaticHandler, settings=settings)).serve_forever()
    else:
        updater = Updater(settings)
        config = updater.configuration()
        if os.getenv("LOCAL_NOTAM_ENABLED") == "1" and not any(k in config for k in NOTAM_KEYS):
            parser.error("Set VITE_NOTAM_AIRPORTS or VITE_NOTAM_FIR to 1 in .env.local-static")
        updater.serve()


if __name__ == "__main__":
    main()
