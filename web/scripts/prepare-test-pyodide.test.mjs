import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { collectDownloads, prepareWheels } from "./prepare-test-pyodide.mjs";

const exec = promisify(execFile);
const version = "0.27.7";
const output = "public-local/test-pyodide";
const cache = "node_modules/.cache/test-pyodide";
const script = fileURLToPath(new URL("./prepare-test-pyodide.mjs", import.meta.url));
const sha = data => createHash("sha256").update(data).digest("hex");
const cdn = `https://cdn.jsdelivr.net/pyodide/v${version}/full/`;
const release = `https://github.com/pyodide/pyodide/releases/download/${version}/pyodide-${version}.tar.bz2`;

function lockfile() {
  const packages = {};
  for (const name of ["pydantic", "pydantic-core", "micropip", "tzdata", "numpy"]) {
    packages[name] = { file_name: name + ".whl", sha256: sha(name), depends: [] };
  }
  packages.pydantic.depends = ["pydantic_core"];
  return { info: { version }, packages };
}

function fixture(t) {
  const cwd = process.cwd();
  const path = process.env.PATH;
  const root = mkdtempSync(join(tmpdir(), "test-pyodide-"));
  t.after(() => {
    process.chdir(cwd);
    process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  process.env.PATH = `${root}:${path}`;
  mkdirSync(output, { recursive: true });
  writeFileSync("curl", `#!/bin/sh
while [ "$1" != "--output" ]; do shift; done
echo "$3" >> calls
case "$3" in
  https://github.com/*) cp release.tar.bz2 "$2" ;;
  *) name=$(basename "$3" .whl)
     if [ -f "$name.403" ]; then echo partial > "$2"; echo 403 >&2; exit 22; fi
     if [ -f "$name.bad" ]; then name=corrupt; fi
     printf %s "$name" > "$2" ;;
esac
`, { mode: 0o755 });
  const downloads = collectDownloads(lockfile(), version);
  for (const [pkg, url] of downloads) {
    if (!url.startsWith(cdn)) pkg.sha256 = sha(pkg.file_name.slice(0, -4));
  }
  return () => prepareWheels(downloads, version);
}

async function archive(names, corrupt = false) {
  mkdirSync("pyodide");
  for (const name of names) writeFileSync(`pyodide/${name}.whl`, corrupt ? "wrong" : name);
  await exec("python3", ["-m", "tarfile", "-c", "release.tar.bz2", "pyodide"]);
}

const calls = () => readFileSync("calls", "utf8").trim().split("\n");

test("CDN and PyPI, clean rebuild, corrupt and missing cache entries", async t => {
  const prepare = fixture(t);
  await prepare();
  assert.equal(calls().length, 7);
  assert.ok(calls().includes(cdn + "pydantic-core.whl"));
  assert.equal(calls().filter(url => url.startsWith("https://files.pythonhosted.org/")).length, 2);
  rmSync("calls");
  rmSync(output, { recursive: true });
  mkdirSync(output);
  await prepare();
  assert.equal(existsSync("calls"), false);
  assert.equal(readFileSync(`${output}/numpy.whl`, "utf8"), "numpy");
  rmSync(`${cache}/numpy.whl`);
  await prepare();
  assert.equal(existsSync("calls"), false);
  writeFileSync(`${cache}/numpy.whl`, "corrupt");
  writeFileSync(`${output}/numpy.whl`, "corrupt");
  await prepare();
  assert.deepEqual(calls(), [cdn + "numpy.whl"]);
  assert.equal(readFileSync(`${cache}/numpy.whl`, "utf8"), "numpy");
});

test("concurrent HTTP 403s share one release and cache only requested wheels", async t => {
  const prepare = fixture(t);
  for (const name of ["numpy", "pydantic-core"]) writeFileSync(name + ".403", "");
  await archive(["numpy", "pydantic-core", "unrelated"]);
  await prepare();
  assert.deepEqual(calls().filter(url => url.startsWith("https://github.com/")), [release]);
  assert.equal(readdirSync(cache).length, 7);
  assert.equal(readFileSync(`${output}/numpy.whl`, "utf8"), "numpy");
  rmSync("calls");
  await prepare();
  assert.equal(existsSync("calls"), false);
});

for (const mode of ["both unavailable", "missing member", "corrupt release wheel", "corrupt CDN wheel", "PyPI unavailable"]) {
  test(mode, async t => {
    const prepare = fixture(t);
    if (mode === "PyPI unavailable") {
      writeFileSync("defusedxml-0.7.1-py2.py3-none-any.403", "");
    } else if (mode === "corrupt CDN wheel") {
      writeFileSync("numpy.bad", "");
    } else {
      writeFileSync("numpy.403", "");
      if (mode === "missing member") await archive(["unrelated"]);
      if (mode === "corrupt release wheel") await archive(["numpy"], true);
    }
    await assert.rejects(prepare(), mode.startsWith("corrupt") ? /SHA-256/ : /Command failed/);
    assert.equal(calls().includes(release), !["corrupt CDN wheel", "PyPI unavailable"].includes(mode));
    assert.ok(readdirSync(cache).every(file => file.endsWith(".whl")));
    assert.deepEqual(readdirSync(output), []);
  });
}

test("lockfile version, dependency, filename and digest are mandatory", () => {
  for (const change of [
    lock => delete lock.info.version,
    lock => lock.info.version = "0.27.8",
    lock => delete lock.packages["pydantic-core"],
    lock => delete lock.packages.numpy.depends,
    lock => lock.packages.numpy.file_name = "../numpy.whl",
    lock => lock.packages.numpy.file_name = "tzdata.whl",
    lock => lock.packages.numpy.sha256 = "bad",
  ]) {
    const lock = lockfile();
    change(lock);
    assert.throws(() => collectDownloads(lock, version), /pyodide-lock.json/);
  }
});

test("fixtures disabled skip preparation, failed preparation leaves no stale lock", async t => {
  fixture(t);
  const run = flag => exec(process.execPath, [script], {
    env: { ...process.env, AUTONAVLOG_TEST_FIXTURES: flag },
  });
  writeFileSync(`${output}/pyodide-lock.json`, "old");
  await run("0");
  assert.equal(readFileSync(`${output}/pyodide-lock.json`, "utf8"), "old");
  await assert.rejects(run("1"), /pyodide-lock.json/);
  assert.equal(existsSync(`${output}/pyodide-lock.json`), false);
});
