import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

for (const [version, commit] of Object.entries({
  "v1.20.1": "a4de2a226dfa205b8be42fb62a710a1b06271ed8",
  "v2.2.2": "03cc463cf09192e1403f839df4165410c5db8d7b",
  "pre-aip": "c95e30a0b4ee0e42804fab832747601a172da4db",
})) {
  test(`historical storage adapters match the reviewed ${version} fixture`, () => {
    const directory = new URL(`./fixtures/${version}/`, import.meta.url);
    const provenance = JSON.parse(readFileSync(new URL("provenance.json", directory), "utf8"));
    expect(provenance.commit).toBe(commit);
    expect(Object.keys(provenance.files).sort()).toEqual([
      "accountProjectRepository.ts", "firestoreSyncRepository.ts", "localProjectRepository.ts",
    ]);
    for (const [name, hash] of Object.entries(provenance.files)) {
      const contents = readFileSync(new URL(name, directory));
      expect(createHash("sha256").update(contents).digest("hex"), name).toBe(hash);
    }
  });
}
