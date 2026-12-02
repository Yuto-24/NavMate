from __future__ import annotations

import pytest
from pydantic import ValidationError

from autonavlog.application.navlog_display import _bearing
from autonavlog.domain.enums import FlightPhase
from autonavlog.domain.project import ManualWind, ManualWindOverride, NavSection
from autonavlog.web.models import SectionUpdate


@pytest.mark.parametrize("value", [1, 359])
def test_manual_wind_accepts_integer_compass_directions(value: int) -> None:
    assert ManualWind(direction_deg_from=value, speed_kt=10).direction_deg_from == value


def test_manual_wind_accepts_360_and_normalizes_north_to_zero() -> None:
    assert ManualWind(direction_deg_from=360, speed_kt=10).direction_deg_from == 0


@pytest.mark.parametrize("value", [0, 1.5])
def test_manual_wind_rejects_zero_and_fractional_directions(value: float) -> None:
    with pytest.raises(ValidationError):
        ManualWind(direction_deg_from=value, speed_kt=10)


def test_section_update_uses_same_direction_contract() -> None:
    update = SectionUpdate(
        section_id="00000000-0000-0000-0000-000000000001",
        planned_altitude_ft_msl=5000,
        phase=FlightPhase.CRUISE,
        manual_wind_direction_deg=360,
        manual_wind_speed_kt=10,
    )
    assert update.manual_wind_direction_deg == 0
    with pytest.raises(ValidationError):
        SectionUpdate(
            section_id="00000000-0000-0000-0000-000000000001",
            planned_altitude_ft_msl=5000,
            phase=FlightPhase.CRUISE,
            manual_wind_direction_deg=0,
            manual_wind_speed_kt=10,
        )


@pytest.mark.parametrize(
    ("value", "text"),
    [(0.0, "360"), (360.0, "360"), (1.0, "001"), (359.0, "359")],
)
def test_bearing_display_uses_001_through_360(value: float, text: str) -> None:
    assert _bearing(value) == text


@pytest.mark.parametrize("direction,speed", [(360, None), (None, 17.0)])
def test_manual_wind_override_round_trips_one_component(direction, speed):
    override = ManualWindOverride(direction_deg_from=direction, speed_kt=speed)
    assert override.model_dump(mode="json") == {"direction_deg_from": direction, "speed_kt": speed}
    assert ManualWindOverride.model_validate_json(override.model_dump_json()) == override


@pytest.mark.parametrize("override,expected", [
    ({"speed_kt": 0}, (190, 0)),
    ({"direction_deg_from": 360}, (0, 12)),
])
def test_phase_wind_inherits_only_missing_components_of_same_leg(override, expected):
    section = NavSection(
        sequence=0, from_node_id="00000000-0000-0000-0000-000000000001",
        to_node_id="00000000-0000-0000-0000-000000000002", phase=FlightPhase.CLIMB,
        planned_altitude_ft_msl=5000, manual_wind_direction_deg=190, manual_wind_speed_kt=12,
        manual_wind_by_phase={FlightPhase.CLIMB: override, FlightPhase.CRUISE: override},
    )
    assert section.manual_wind_for_phase(FlightPhase.CLIMB) == expected
    assert section.manual_wind_for_phase(FlightPhase.CRUISE) == (
        0 if "direction_deg_from" in override else None, override.get("speed_kt"),
    )
