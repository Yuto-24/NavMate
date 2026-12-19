import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

if (process.env.AUTONAVLOG_TEST_FIXTURES !== "1") process.exit(0);

const source = "node_modules/pyodide";
const output = "public-local/test-pyodide";
const lock = JSON.parse(await readFile(`${source}/pyodide-lock.json`, "utf8"));
const version = JSON.parse(await readFile("package.json", "utf8")).dependencies.pyodide;
if (lock.info.version !== version) throw Error("pyodide-lock.json");
await mkdir(output);
for (const file of ["pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip"]) {
  await copyFile(`${source}/${file}`, `${output}/${file}`);
}

const downloads = new Map();
function include(name) {
  const pkg = lock.packages[name.replaceAll("_", "-")];
  if (downloads.has(pkg)) return;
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
  const [name, version] = file_name.split("-");
  lock.packages[name] = { name, version, file_name, sha256, depends: [], imports: [name],
    install_dir: "site", package_type: "package" };
  downloads.set(lock.packages[name], `https://files.pythonhosted.org/packages/${path}`);
}
await Promise.all([...downloads].map(async ([pkg, url]) => {
  const target = `${output}/${pkg.file_name}`;
  await promisify(execFile)("curl", ["-fsSL", "--retry", "2", "--retry-all-errors", "--connect-timeout", "10",
    "--max-time", "60", "--output", target, url]);
  if (createHash("sha256").update(await readFile(target)).digest("hex") !== pkg.sha256) throw Error(pkg.file_name);
}));
await writeFile(`${output}/pyodide-lock.json`, JSON.stringify(lock));
