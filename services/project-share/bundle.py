from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def prepare(out: Path) -> None:
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    version = (ROOT / "VERSION").read_text().strip()
    (out / "pyproject.toml").write_text(
        f'[project]\nname="navmate-share-trial"\nversion="{version}"\n'
        'requires-python=">=3.14"\n'
        'dependencies=["pydantic>=2.10,<3","geographiclib==2.1","defusedxml","tzdata","pyjwt"]\n'
    )
    (out / "wrangler.jsonc").write_text(json.dumps({
        "name": "demo-navmate-320", "main": "api.py", "compatibility_date": "2026-09-16",
        "compatibility_flags": ["python_workers"], "workers_dev": False,
    }))
    for name in ("api.py", "gateway.mjs", "quota.mjs", "pylock.toml"):
        shutil.copyfile(HERE / name, out / name)
    subprocess.run(
        ["uvx", "--from", "workers-py==1.17.10", "pywrangler", "sync", "--no-allow-build"],
        cwd=out, env={**os.environ, "WRANGLER_SEND_METRICS": "false"}, check=True,
    )
    if (out / "pylock.toml").read_bytes() != (HERE / "pylock.toml").read_bytes():
        raise RuntimeError("pylock.toml")
    metadata = out / f"autonavlog-{version}.dist-info" / "METADATA"
    metadata.parent.mkdir()
    metadata.write_text(f"Name: autonavlog\nVersion: {version}\n")
    files = [out / "api.py", metadata]
    files.extend(p for p in (out / "python_modules").rglob("*")
                 if p.is_file() and (p.suffix in {".py", ".so", ".pth"}
                                     or p.name in {"METADATA", "Tokyo"}))
    paths = subprocess.check_output(
        ["git", "ls-files", "-z", "--", "src/autonavlog", "data/performance",
         "data/reference/default", "data/reference/rjfm"], cwd=ROOT, text=True,
    )
    for path in sorted(set(paths.split("\0"))):
        source = ROOT / path
        if source.is_symlink() or source.suffix.lower() not in {".py", ".cof", ".csv", ".json"}:
            continue
        dest = out / path.removeprefix("src/")
        dest.parent.mkdir(parents=True, exist_ok=True)
        files.append(shutil.copyfile(source, dest))
    modules = []
    for file in files:
        name = json.dumps(file.relative_to(out).as_posix())
        kind = "pythonModule" if file.suffix == ".py" else "data"
        modules.append(f"(name={name}, {kind}=embed {name})")
    template = (HERE / "edge.capnp.in").read_text()
    config = template.replace("PYTHON_MODULES", ",\n".join(modules))
    (out / "edge.capnp").write_text(config)
    write_binding_test(out, config)
    print(json.dumps({"files": len(files), "bytes": sum(p.stat().st_size for p in files)}))


def write_binding_test(out: Path, config: str) -> None:
    example = json.loads((HERE / "firestore.dev.example.json").read_text())
    [credential] = example["federated_credentials"]
    if (example["vars"]["PROJECT"] != "navmate-6b281"
            or credential["provider"] != "gcp"
            or credential["scopes"] != ["https://www.googleapis.com/auth/datastore"]
            or example["workers_dev"] or example["preview_urls"]):
        raise ValueError("unexpected binding")
    shutil.copyfile(HERE / "test_binding.mjs", out / "test_binding.mjs")
    # The offline test has no sockets, emulator credential or external services.
    workers, marker, _ = config.partition('    (name = "identity", external')
    if not marker or "external =" in workers or "sockets =" in workers:
        raise ValueError("unexpected service layout")
    workers = workers.replace("demo-autonavlog-sync", example["vars"]["PROJECT"])
    workers = workers.replace('service = "identity"', 'service = "stub"')
    workers = workers.replace('service = "emulator"', 'service = "stub"')
    if f'(name = "{credential["binding"]}", service = "stub")' not in workers:
        raise ValueError("missing binding")
    (out / "binding-test.capnp").write_text(workers + '''
    (name = "stub", worker = (
      compatibilityDate = "2026-09-16",
      bindings = [
        (name = "API", durableObjectNamespace = (className = "ShareAPI", serviceName = "python"))
      ],
      modules = [(name = "test_binding.mjs", esModule = embed "test_binding.mjs")]
    ))
  ]
);
''')


if __name__ == "__main__":
    prepare(Path(sys.argv[1]).resolve())
