"""Build a current, synthetic Saved envelope from a frozen outcome without running the solver."""
import sys
from pathlib import Path
from uuid import uuid4

from autonavlog.application.sea import SeaTerrain, SeaUpdate, apply_sea, sea_plan
from autonavlog.local import LocalApplication
from autonavlog.local_persistence import migrate_record
from autonavlog.web.models import WorkingCalculation

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "web/e2e/fixtures"


def recorded_calculation(mode, readiness):
    path = FIXTURES / f"calculated-{mode}.json"
    sample = WorkingCalculation.model_validate_json(path.read_bytes())
    sample.project.id = sample.outcome.project_id = uuid4()
    # Freshness includes the app version. Consumers need a current input/result pair;
    # the recorded numbers themselves must never be refreshed by a presentation test.
    state = readiness.ui_state(sample.project)
    assert state is not None
    fingerprint = readiness.fingerprints(sample.project, sample.outcome, state).calculation_input
    sample.project.metadata["ui_state"]["calculated_against_fingerprint"] = fingerprint
    sample.calculation_fingerprint = fingerprint
    return sample


def main(mode):
    app = LocalApplication(ROOT / "data")
    try:
        source = "ftd" if mode == "ftd-with-terrain" else mode
        sample = recorded_calculation(source, app.session.readiness_service)
        if mode == "ftd-with-terrain":
            # Loading or editing can select either the full-route or cruise geometry.
            terrain = SeaTerrain(complete=True, evaluated=True, maximum_m=30, required=1, valid=1)
            for sections in (None, sample.outcome.sections):
                plan = sea_plan(sample.project, cruise_results=sections)
                update = SeaUpdate(
                    project_id=sample.project.id,
                    geometry_key=plan["geometry_key"],
                    terrain={
                        item["key"]: terrain for item in plan["intervals"] if item["geometry_valid"]
                    },
                )
                apply_sea(sample.project, update, cruise_results=sections)
        print(migrate_record({
            "schemaVersion": 2, "id": sample.project.id, "token": uuid4(),
            "checkpoint": sample.project, "draft": sample.project, "lastCalculation": sample,
            "updatedAt": sample.project.updated_at,
        }).model_dump_json())
    finally:
        app.close()


if __name__ == "__main__":
    main(sys.argv[1])
