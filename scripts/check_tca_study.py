import re
import sys
import unittest
from pathlib import Path
from zipfile import ZipFile

import pymupdf
from tca_study import STATIONS, bearing, distance, generate, hit, ne


class StudyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = generate(archive)

    def test_wrong_edition(self):
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            generate(Path(__file__))

    def test_published_vor_positions(self):
        pages = {
            "MZE": ("RJFM", 9),
            "KGE": ("RJFK", 13),
            "SDE": ("RJSS", 14),
            "KUE": ("RJFT", 11),
            "OLE": ("RJFU", 11),
            "KTE": ("RJOT", 10),
            "MIS": ("RJSM", 11),
            "KMC": ("RJNK", 12),
            "DGC": ("RJFF", 26),
            "CBE": ("RJGG", 30),
            "KCC": ("RJNA", 11),
        }
        self.assertEqual(set(STATIONS), set(pages))
        with ZipFile(archive) as source:
            for station, (airport, page) in pages.items():
                with self.subTest(station=station):
                    entry = next(
                        f for f in source.namelist() if f.startswith(f"AD2_Combine/{airport}__")
                    )
                    with pymupdf.open(stream=source.read(entry), filetype="pdf") as pdf:
                        text = pdf[page - 1].get_text()
                    record = text.split("\n" + station + "\n", 1)[1]
                    coords = re.search(r"(\d{6}\.\d+)N/?\s*(\d{7}\.\d+)E", record)
                    self.assertIsNotNone(coords)
                    self.assertEqual(STATIONS[station], ne(*map(float, coords.groups())))

    def test_regions(self):
        true, mag = self.data["true"], self.data["magnetic"]
        self.assertEqual(set(true), set(self.data["trace"]))
        self.assertEqual(set(true), set(mag))
        self.assertEqual(
            {k: len(v) for k, v in true.items()},
            {
                "RJNH": 4,
                "RJST": 2,
                "RJFK": 30,
                "RJSS": 17,
                "RJFF": 27,
                "RJBB": 6,
                "RJSM": 5,
                "RJNK": 9,
            },
        )
        self.assertEqual({k for k in true if true[k] != mag[k]}, {"RJSS", "RJSM", "RJNK"})
        for key, station in [("RJSM", "MIS"), ("RJNK", "KMC")]:
            origin = STATIONS[station]
            self.assertAlmostEqual(
                bearing(origin, true[key][0][-1][::-1]) - bearing(origin, mag[key][0][-1][::-1]),
                8,
                5,
            )

    def test_miyazaki(self):
        m = STATIONS["MZE"]
        lines = self.data["true"]["RJFK"]
        for i, a in enumerate([23, 153]):
            self.assertAlmostEqual(bearing(m, lines[i][-1][::-1]), a, 5)
            self.assertAlmostEqual(distance(m, lines[i][-1][::-1]), 30, 5)
            self.assertIn(lines[i][-1], lines[9])
        for p in lines[9]:
            self.assertAlmostEqual(distance(m, p[::-1]), 30, 5)
        nyuta = ne(320501, 1312705)
        self.assertAlmostEqual(hit(m, 23, nyuta, 5, 0, 12), 8.765535, 5)
        self.assertAlmostEqual(hit(m, 23, nyuta, 5, 12, 20), 14.373135, 5)

    def test_sendai(self):
        s = STATIONS["SDE"]
        for mode, w in [("true", 0), ("magnetic", 9)]:
            lines = self.data[mode]["RJSS"]
            for i, az, radius in [(1, 180, 13.3), (3, 200, 17)]:
                pivot = lines[i][0][::-1]
                self.assertAlmostEqual(bearing(s, pivot), 265 - w, 5)
                self.assertAlmostEqual(distance(s, pivot), 11.4, 5)
                self.assertAlmostEqual(bearing(pivot, lines[i][-1][::-1]), az - w, 5)
                self.assertEqual(lines[i][-1], lines[i + 1][-1])
                for p in lines[i + 1]:
                    self.assertAlmostEqual(distance(s, p[::-1]), radius, 5)

    def test_chart_registration(self):
        rms = self.data["rms_m"]
        self.assertAlmostEqual(rms["MZE:23T"], 1810, delta=1)
        self.assertAlmostEqual(rms["MZE:153T"], 374, delta=1)
        self.assertAlmostEqual(rms["MZE:30NM"], 883, delta=1)
        self.assertLess(rms["SDE:0W"], rms["SDE:9W"])
        self.assertGreater(rms["SDE:0W:PCA"], rms["SDE:9W:PCA"])
        self.assertGreater(rms["DGC:origin"], 10000)

    def test_hamamatsu(self):
        kcc, cbe, north, south = self.data["true"]["RJNH"]
        self.assertEqual(kcc[-1], cbe[0])
        self.assertAlmostEqual(distance(STATIONS["KCC"], north[-1][::-1]), 40.051971, 5)
        self.assertAlmostEqual(distance(STATIONS["CBE"], south[0][::-1]), 33.046032, 5)
        self.assertNotEqual(kcc[0], north[-1])
        self.assertNotEqual(cbe[-1], south[0])


if __name__ == "__main__":
    archive = Path(sys.argv.pop(1))
    unittest.main()
