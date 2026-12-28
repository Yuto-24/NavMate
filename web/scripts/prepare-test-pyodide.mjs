import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const cache = "node_modules/.cache/test-pyodide";
const output = "public-local/test-pyodide";

export function collectDownloads(lock, version) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || lock.info.version !== version) {
    throw Error("pyodide-lock.json: version");
  }
  const downloads = new Map();
  const files = new Set();
  function include(name) {
    const pkg = lock.packages[name.replaceAll("_", "-")];
    if (downloads.has(pkg)) return;
    if (!pkg || typeof pkg.file_name !== "string" || !/^[\w][\w.+-]*\.whl$/.test(pkg.file_name) ||
        files.has(pkg.file_name) || typeof pkg.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(pkg.sha256) ||
        !Array.isArray(pkg.depends)) {
      throw Error(`pyodide-lock.json: ${name}`);
    }
    files.add(pkg.file_name);
    downloads.set(pkg, `https://cdn.jsdelivr.net/pyodide/v${version}/full/${pkg.file_name}`);
    pkg.depends.forEach(include);
  }
  ["pydantic", "micropip", "tzdata", "numpy"].forEach(include);
  for (const [path, sha256] of [
    ["07/6c/aa3f2f849e01cb6a001cd8554a88d4c77c5c1a31c95bdf1cf9301e6d9ef4/defusedxml-0.7.1-py2.py3-none-any.whl",
      "a352e7e428770286cc899e2542b6cdaedb2b4953ff269a210103ec58f6198a61"],
    ["31/b3/802576f2ea5dcb48501bb162e4c7b7b3ca5654a42b2c968ef98a797a4c79/geographiclib-2.1-py3-none-any.whl",
      "e2a873b9b9e7fc38721ad73d5f4e6c9ed140d428a339970f505c07056997d40b"],
  ]) {
    const file_name = path.split("/").at(-1);
    if (files.has(file_name)) throw Error(`pyodide-lock.json: ${file_name}`);
    const [name, version] = file_name.split("-");
    lock.packages[name] = { name, version, file_name, sha256, depends: [], imports: [name],
      install_dir: "site", package_type: "package" };
    downloads.set(lock.packages[name], `https://files.pythonhosted.org/packages/${path}`);
  }
  return downloads;
}

async function download(url, target) {
  await run("curl", ["-fsSL", "--retry", "2", "--retry-all-errors", "--connect-timeout", "10",
    "--max-time", "60", "--output", target, url]);
}

async function matches(path, pkg) {
  try {
    return createHash("sha256").update(await readFile(path)).digest("hex") === pkg.sha256;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function extractRelease(directory, version, packages) {
  const archive = `pyodide-${version}.tar.bz2`;
  await download(`https://github.com/pyodide/pyodide/releases/download/${version}/${archive}`, `${directory}/${archive}`);
  await run("python3", ["-c", `
import shutil, sys, tarfile
wanted = set(sys.argv[2:])
with tarfile.open(sys.argv[1], "r:bz2") as archive:
    for entry in archive:
        name = entry.name.removeprefix("./").removeprefix("pyodide/")
        if name in wanted and entry.isfile():
            with archive.extractfile(entry) as source, open(name, "xb") as target:
                shutil.copyfileobj(source, target)
            wanted.remove(name)
            if not wanted:
                break
if wanted:
    raise FileNotFoundError(sorted(wanted))
`, archive, ...packages.map(pkg => pkg.file_name)], { cwd: directory });
}

export async function prepareWheels(downloads, version) {
  await mkdir(cache, { recursive: true });
  const directory = await mkdtemp(`${cache}/tmp-`);
  const missing = [];
  async function store(pkg) {
    const path = `${directory}/${pkg.file_name}`;
    if (!await matches(path, pkg)) throw Error(`SHA-256: ${pkg.file_name}`);
    await rename(path, `${cache}/${pkg.file_name}`);
  }
  try {
    const results = await Promise.allSettled([...downloads].map(async ([pkg, url]) => {
      const cached = `${cache}/${pkg.file_name}`;
      if (await matches(cached, pkg)) return;
      const path = `${directory}/${pkg.file_name}`;
      if (await matches(`${output}/${pkg.file_name}`, pkg)) {
        await copyFile(`${output}/${pkg.file_name}`, path);
      } else {
        try {
          await download(url, path);
        } catch (error) {
          if (!url.startsWith("https://cdn.jsdelivr.net/")) throw error;
          console.warn(error.message);
          await rm(path, { force: true });
          missing.push(pkg);
          return;
        }
      }
      await store(pkg);
    }));
    for (const result of results) if (result.status === "rejected") throw result.reason;
    if (missing.length) {
      await extractRelease(directory, version, missing);
      for (const pkg of missing) await store(pkg);
    }
    for (const pkg of downloads.keys()) {
      await copyFile(`${cache}/${pkg.file_name}`, `${output}/${pkg.file_name}`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.env.AUTONAVLOG_TEST_FIXTURES === "1" && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const source = "node_modules/pyodide";
  await mkdir(output, { recursive: true });
  await rm(`${output}/pyodide-lock.json`, { force: true });
  const lock = JSON.parse(await readFile(`${source}/pyodide-lock.json`, "utf8"));
  const version = JSON.parse(await readFile("package.json", "utf8")).dependencies.pyodide;
  const downloads = collectDownloads(lock, version);
  for (const file of ["pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip"]) {
    await copyFile(`${source}/${file}`, `${output}/${file}`);
  }
  await prepareWheels(downloads, version);
  await writeFile(`${output}/pyodide-lock.json`, JSON.stringify(lock));
}
