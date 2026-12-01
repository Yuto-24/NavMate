"""Rebuild the bundled ocean mask from the pinned MLIT 2021 JGD2011 archives.

Pass the directory containing the original L03-b-21_NNNN-jgd2011_GML.zip files.
Source: https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-L03-b-2021.html (CC BY 4.0).
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

ARCHIVES = {
    "4631": "e6338655907c4117abf5092a8cdf131edb9013881561f98f50efaae169f47fda",
    "4731": "40e571da54e4f640c65961353ecdebdc860af2d62fed4d9dece3ef7e73709e26",
    "4831": "017c7f3adab94a81c3a818acf2c6a9dedff634e7614a89f7a4641bef2a2c8f7d",
}
OUTPUT = Path(__file__).resolve().parents[2] / "web/src/seaMask2021.json"


def mask(path: Path, mesh: str) -> str:
    if hashlib.sha256(path.read_bytes()).hexdigest() != ARCHIVES[mesh]:
        raise ValueError(f"Unexpected archive for {mesh}")
    cells = [bytearray(800) for _ in range(800)]
    with ZipFile(path) as archive, archive.open(f"L03-b-21_{mesh}.geojson") as source:
        for line in source:
            if not line.startswith(b'{ "type": "Feature",'):
                continue
            properties = json.loads(line.rstrip().removesuffix(b","))["properties"]
            if properties["土地利用種別"] != "1500":
                continue
            code = properties["細分メッシュコード"]
            if len(code) != 10 or code[:4] != mesh:
                raise ValueError(f"Unexpected mesh code {code}")
            y, x, row, col, dy, dx = map(int, code[4:])
            cells[y * 100 + row * 10 + dy][x * 100 + col * 10 + dx] = 1
    # One bit per 4x4 block. Require the surrounding one-cell ring too.
    bits = bytearray(200 * 200 // 8)
    for row in range(1, 199):
        for col in range(1, 199):
            x, y = col * 4, row * 4
            if all(all(line[x-1:x+5]) for line in cells[y-1:y+5]):
                index = row * 200 + col
                bits[index // 8] |= 1 << (index % 8)
    return base64.b64encode(bits).decode("ascii")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    directory = parser.parse_args().directory
    masks = {mesh: mask(directory / f"L03-b-21_{mesh}-jgd2011_GML.zip", mesh)
             for mesh in ARCHIVES}
    OUTPUT.write_text(json.dumps(masks, indent=2) + "\n")
