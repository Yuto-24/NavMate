"""Temporary #281 read-only diagnostic. A reserved workflow slot permits one attempt."""

import http.client
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

PERMISSION = "monitoring.timeSeries.list"


def allowed(env, now):
    try:
        slot = env.get("IAM_ONCE_SLOT", "")
        if not re.fullmatch(r"[1-9][0-9]*:[1-9][0-9]*:[1-9][0-9]*", slot):
            return False
        number, opens, expires = map(int, slot.split(":"))
        actor = env.get("GITHUB_ACTOR", "")
        return (
            env.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and env.get("GITHUB_REF") == "refs/heads/main"
            and bool(actor) and actor.casefold() == env.get("IAM_ONCE_OWNER", "").casefold()
            and env.get("IAM_ONCE_ENABLED") == "true"
            and env.get("IAM_ONCE_SELECTED") == "true"
            and env.get("GITHUB_RUN_ATTEMPT") == "1"
            and env.get("GITHUB_RUN_NUMBER") == str(number)
            and 0 < opens <= now < expires <= opens + 600
        )
    except (ValueError, TypeError):
        return False


def classify(status, body):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError
        return result

    try:
        if status != 200 or len(body) > 4096:
            return "unknown"
        value = json.loads(body.decode("utf-8"), object_pairs_hook=unique)
        if value == {"permissions": [PERMISSION]}:
            return "yes"
        if value in ({}, {"permissions": []}):
            return "no"
    except (ValueError, UnicodeError):
        pass
    return "unknown"


def post_once(project, token, timeout, before_send):
    connection = http.client.HTTPSConnection(
        "cloudresourcemanager.googleapis.com", timeout=timeout
    )
    try:
        # Connect and finish TLS before rechecking the reserved slot. No redirects,
        # proxies or automatic HTTP retries are involved.
        connection.connect()
        remaining = before_send()
        if remaining <= 0:
            return 0, b""
        connection.sock.settimeout(min(10, remaining))
        connection.request(
            "POST",
            f"/v1/projects/{project}:testIamPermissions",
            body=json.dumps({"permissions": [PERMISSION]}).encode("ascii"),
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        )
        with connection.getresponse() as response:
            return response.status, response.read(4097)
    finally:
        connection.close()


def authenticate(env):
    # The pinned action can include response bodies in setFailed(). Keep both
    # streams private and read its multiline output only in memory on Ubuntu.
    with os.fdopen(os.memfd_create("iam-once"), "rb") as output:
        fd = output.fileno()
        subprocess.run(
            ["node", "iam-once-auth/dist/main/index.js"],
            env={**env, "GITHUB_OUTPUT": f"/proc/self/fd/{fd}"},
            pass_fds=(fd,), check=True, timeout=45,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        output.seek(0)
        tokens = re.findall(rb"^access_token<<(\S+)\n(\S+)\n\1$", output.read(), re.MULTILINE)
        return tokens[0][1].decode("ascii") if len(tokens) == 1 else ""


def query(env, clock=time.time, post=post_once):
    attempted = False
    try:
        if not allowed(env, clock()):
            return attempted, "unknown"
        project = env.get("INPUT_PROJECT_ID", "")
        if not re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", project):
            return attempted, "unknown"
        root = Path(env["RUNNER_TEMP"])
        with (root / "navmate-281-iam-once.claim").open("xb") as marker:
            marker.write(b"claimed\n")
        if not allowed(env, clock()):
            return attempted, "unknown"
        token = authenticate(env)
        now = clock()
        if not token or not allowed(env, now):
            return attempted, "unknown"
        expires = int(env["IAM_ONCE_SLOT"].split(":")[2])

        def before_send():
            nonlocal attempted
            now = clock()
            if attempted or not allowed(env, now):
                return 0
            attempted = True
            return expires - now

        status, body = post(project, token, min(10, expires - now), before_send)
        return attempted, classify(status, body)
    except Exception:  # Never expose provider errors or retry a possibly sent request.
        return attempted, "unknown"


def main():
    if sys.argv[1:] == ["--gate"]:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write("allowed=" + str(allowed(os.environ, time.time())).lower() + "\n")
    elif sys.argv[1:] == ["--query"]:
        attempted, result = query(os.environ)
        line = ("IAM one-time diagnostic: attempted=" + ("yes" if attempted else "no")
                + "; permission=" + result)
        print(line)
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            print(line, file=f)
    else:
        raise SystemExit(2)


if __name__ == "__main__":
    main()
