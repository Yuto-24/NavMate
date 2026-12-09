"""Explicit GitHub Actions dispatch for the airport-only NOTAM Workers."""
from __future__ import annotations

import argparse
import csv
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Mapping
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

SERVICE = Path(__file__).resolve().parent
ROOT = SERVICE.parents[1]
ROUTE = {"pattern": "navmate.yuto24.com/api/notam/airports/*", "zone_name": "yuto24.com"}
SECRETS = {"ACCOUNT_ID": "NOTAM_S2019_ACCOUNT_ID", "PASSWORD": "NOTAM_S2019_PASSWORD"}


class ConfigError(ValueError):
    pass


def accepted_airports(root: Path = ROOT) -> set[str]:
    sources = (
        ("data/reference/default/airports.csv", 1),
        ("services/notam-s2019/airport-extra-codes.csv", 0),
    )
    codes = set()
    for filename, column in sources:
        with (root / filename).open(newline="", encoding="utf-8") as file:
            rows = csv.reader(file)
            next(rows)
            codes.update(row[column] for row in rows
                         if len(row) > column and re.fullmatch(r"[A-Z]{4}", row[column]))
    return codes


def operational_config(env: Mapping[str, str], known_airports: set[str]) -> tuple[dict, dict]:
    mode = env.get("NOTAM_OPERATION", "")
    if mode not in {"validate", "private", "publish", "disable"}:
        raise ConfigError("Unsupported NOTAM operation")
    parser = json.loads((SERVICE / "wrangler.airport-parser.jsonc").read_text())
    worker = json.loads((SERVICE / "wrangler.airport.jsonc").read_text())
    # Override, not merge, network exposure and the scheduler. This is not the FIR Worker.
    for config in (worker, parser):
        config.pop("route", None)
        config["routes"] = []
        config["workers_dev"] = config["preview_urls"] = False
    worker["triggers"] = {"crons": []}
    worker["vars"] = {
        "NOTAM_AIRPORT_FEED_ENABLED": "0",
        "NOTAM_S2019_DAILY_LIMIT": "",
        "NOTAM_REFRESH_AIRPORTS": "",
    }
    if mode == "disable":
        # No enable/publish flag or SWIM secret is needed in order to stop an incident.
        return parser, worker

    airports = env.get("NOTAM_REFRESH_AIRPORTS", "").split(",")
    if (not 1 <= len(airports) <= 8 or len(set(airports)) != len(airports)
            or any(airport not in known_airports for airport in airports)):
        raise ConfigError("Set NOTAM_REFRESH_AIRPORTS to 1-8 distinct, supported ICAO identifiers")
    period = env.get("NOTAM_REFRESH_MINUTES")
    if period != "15":
        raise ConfigError("NOTAM_REFRESH_MINUTES must be 15 for the current 15-minute slots / 30-minute TTL")
    limit = env.get("NOTAM_S2019_DAILY_LIMIT", "")
    if not re.fullmatch(r"[1-9][0-9]{0,5}", limit) or int(limit) < 2 * len(airports):
        raise ConfigError("Daily limit must be positive and cover at least one full refresh")
    if mode != "validate" and env.get("NOTAM_AIRPORT_DEPLOY_ENABLED") != "true":
        raise ConfigError("Explicitly set NOTAM_AIRPORT_DEPLOY_ENABLED=true to start retrieval")
    if mode == "publish" and env.get("NOTAM_AIRPORT_PUBLIC_ENABLED") != "true":
        raise ConfigError("Explicitly set NOTAM_AIRPORT_PUBLIC_ENABLED=true to expose airport data")
    if mode == "publish" and int(limit) < 192 * len(airports):
        raise ConfigError("The public route requires capacity for 96 daily refreshes per airport")
    # Validate the same active private profile without uploading anything.
    if mode in {"validate", "private", "publish"}:
        worker["vars"] = {
            "NOTAM_AIRPORT_FEED_ENABLED": "1",
            "NOTAM_S2019_DAILY_LIMIT": limit,
            "NOTAM_REFRESH_AIRPORTS": ",".join(airports),
        }
        worker["triggers"] = {"crons": ["*/15 * * * *"]}
    if mode == "publish":
        worker["routes"] = [ROUTE]
    return parser, worker


def secret_values(env: Mapping[str, str]) -> dict[str, str]:
    secrets = {}
    for binding, key in SECRETS.items():
        value = env.get(key, "")
        if not value or len(value) > 4096 or any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ConfigError(f"Set the {key} Actions Environment Secret")
        secrets[binding] = value
    return secrets


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def cf_api(method: str, endpoint: str, token: str):
    request = Request("https://api.cloudflare.com/client/v4" + endpoint, method=method,
                      headers={"Authorization": "Bearer " + token, "Accept": "application/json"})
    try:
        with build_opener(NoRedirect).open(request, timeout=15) as response:
            data = response.read(2 * 1024 * 1024 + 1)
        if len(data) > 2 * 1024 * 1024:
            raise ValueError("Oversized Cloudflare response")
        body = json.loads(data)
        if not body.get("success"):
            raise ValueError("Cloudflare reported failure")
        return body["result"]
    except (OSError, ValueError, TypeError, KeyError) as exc:
        raise ConfigError(f"Cloudflare zone route reconciliation failed ({method})") from exc


def reconcile_route(mode: str, worker_name: str, env: Mapping[str, str]) -> None:
    """Do not touch another script's route, including the broader #623 relay."""
    token = env["CLOUDFLARE_API_TOKEN"]
    query = urlencode({"name": ROUTE["zone_name"], "account.id": env["CLOUDFLARE_ACCOUNT_ID"]})
    zones = cf_api("GET", "/zones?" + query, token)
    if (not isinstance(zones, list) or len(zones) != 1
            or zones[0].get("name") != ROUTE["zone_name"]
            or zones[0].get("account", {}).get("id") != env["CLOUDFLARE_ACCOUNT_ID"]
            or not re.fullmatch(r"[0-9a-f]{32}", zones[0].get("id", ""))):
        raise ConfigError("Could not confirm the exact NavMate DNS zone and account")
    path = f"/zones/{zones[0]['id']}/workers/routes"

    def owned():
        routes = cf_api("GET", path, token)
        return [entry for entry in routes if entry.get("pattern") == ROUTE["pattern"]
                and entry.get("script") == worker_name]

    exact = owned()
    if mode == "private" and exact:
        raise ConfigError("A public route is already active; use disable before restarting privately")
    if mode != "disable":
        return
    for entry in exact:
        route_id = entry.get("id", "")
        if not re.fullmatch(r"[0-9a-f]{32}", route_id):
            raise ConfigError("Cloudflare returned an invalid airport route identifier")
        cf_api("DELETE", f"{path}/{route_id}", token)
    if owned():
        raise ConfigError("The airport Worker route is still present; retrieval was turned off")


def write_private(directory: Path, name: str, data: dict) -> Path:
    path = directory / name
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as file:
        json.dump(data, file)
    return path


def run(env: Mapping[str, str], cli: Path) -> None:
    mode = env.get("NOTAM_OPERATION", "")
    parser, worker = operational_config(env, accepted_airports())
    if mode != "validate" and (not re.fullmatch(r"[0-9a-f]{32}", env.get("CLOUDFLARE_ACCOUNT_ID", ""))
                               or not env.get("CLOUDFLARE_API_TOKEN")):
        raise ConfigError("Set CLOUDFLARE_ACCOUNT_ID and the NOTAM_CLOUDFLARE_WORKERS_TOKEN secret")
    values = secret_values(env) if mode in {"private", "publish"} else None
    child_env = {key: value for key, value in env.items() if key not in SECRETS.values()}
    if mode == "validate":
        child_env.pop("CLOUDFLARE_API_TOKEN", None)
        child_env.pop("CLOUDFLARE_ACCOUNT_ID", None)

    # Compile only pinned source modules. Keep secrets and output outside module discovery.
    with tempfile.TemporaryDirectory(prefix="navmate-notam-deploy-") as path:
        staging = Path(path)
        directory = staging / "code/services/notam-s2019"
        directory.mkdir(parents=True)
        airports = staging / "code/data/reference/default/airports.csv"
        airports.parent.mkdir(parents=True)
        shutil.copyfile(ROOT / "data/reference/default/airports.csv", airports)
        for name in ("airport-worker.mjs", "airport-extra-codes.csv", "airport_parser.py",
                     "airport_parser_core.py", "s2019.py"):
            shutil.copyfile(SERVICE / name, directory / name)
        parser_path = write_private(directory, "parser.json", parser)
        worker_path = write_private(directory, "worker.json", worker)
        secrets = write_private(staging, "secrets.json", values) if values is not None else None

        def deploy(config_path: Path, secret_file: Path | None = None):
            command = [str(cli), "deploy", "--no-autoconfig", "--config", str(config_path)]
            if mode == "validate":
                command += ["--dry-run", "--outdir", str(staging / config_path.stem)]
            if secret_file is not None:
                command += ["--secrets-file", str(secret_file)]
            subprocess.run(command, env=child_env, cwd=directory, check=True)

        try:
            if mode == "private":
                reconcile_route(mode, worker["name"], env)
            if mode != "disable":
                deploy(parser_path)
            deploy(worker_path, secrets)
            if mode == "disable":
                # Wrangler 4.152.0 does not publish empty route lists. Explicitly
                # remove the one owned path after acquisition and HTTP reads are off.
                reconcile_route(mode, worker["name"], env)
        finally:
            if secrets is not None:
                secrets.unlink(missing_ok=True)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--wrangler", type=Path, default=ROOT / "services/msm-trigger/node_modules/.bin/wrangler")
    args = ap.parse_args()
    try:
        run(os.environ, args.wrangler.resolve())
    except ConfigError as exc:
        print(f"NOTAM configuration: {exc}", file=sys.stderr)
        return 1
    except subprocess.CalledProcessError:
        print("Wrangler failed; inspect the failed stage before retrying", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
