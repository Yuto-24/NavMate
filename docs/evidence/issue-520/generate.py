"""Generate synthetic FTD snapshots for CP ruler acceptance, without live services."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from runpy import run_path

from geographiclib.geodesic import Geodesic

from autonavlog.local import LocalApplication
from scripts.local_reference import reference_state

ROOT = Path(__file__).resolve().parents[3]


def main(output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    app = LocalApplication(ROOT / "data")
    try:
        state = reference_state(local=True, manual=True)
        app.dispatch("bootstrap", state["workingRecovery"])
        project = state["project"]
        nodes = {n["id"]: n for n in project["route_nodes"]}
        points = []
        for index, leg in enumerate(project["sections"][:2]):
            start, end = nodes[leg["from_node_id"]], nodes[leg["to_node_id"]]
            line = Geodesic.WGS84.InverseLine(
                start["latitude_deg"], start["longitude_deg"],
                end["latitude_deg"], end["longitude_deg"],
            )
            for fraction, offset in ((0.35, 0), (0.65, 1.5)):
                center = line.Position(line.s13 * fraction)
                actual = Geodesic.WGS84.Direct(
                    center["lat2"], center["lon2"], center["azi2"] + 90, offset * 1852,
                )
                points.append({"name": f"CP-{index + 1}-{fraction}",
                               "linked_section_id": leg["id"],
                               "latitude_deg": actual["lat2"], "longitude_deg": actual["lon2"]})
        app.dispatch("replaceCheckPoints", {"check_points": points})
        state = json.loads(app.dispatch("calculate"))
        cases = {"multi-cp": state}
        # Change adopted DIST only; the geometry must remain identical.
        app.session.project.route_nodes[0].manual_distance_nm = 55
        cases["manual-dist"] = json.loads(app.dispatch("calculate"))
        old = cases["manual-dist"]["verticalProfile"]
        edited = json.loads(app.dispatch("replaceCheckPoints", {"check_points": []}))
        assert edited["verticalProfileStale"] and edited["verticalProfile"] == old
        cases["stale"] = edited
        return_state = run_path(str(ROOT / "docs/evidence/issue-173/generate.py"))["return_state"]
        for rate in (500, 1000):
            cases[f"rjfm-return-{rate}"] = return_state(rate)
        for name, result in cases.items():
            assert result["verticalProfile"] is not None
            saved = result["workingRecovery"]["last_calculation"]
            for suffix, value in (("profile", result["verticalProfile"]),
                                  ("last-calculation", saved)):
                (output / f"{name}.{suffix}.json").write_text(
                    json.dumps(value, ensure_ascii=False, indent=2) + "\n",
                )
    finally:
        app.close()


if __name__ == "__main__":
    main(Path(sys.argv[1]))
