from types import SimpleNamespace
from uuid import uuid4

import pytest

from autonavlog.application.navlog_display import (
    NavLogPhysicalLeg,
    _allocate_raw_largest_remainder_ticks,
    _display_distance_cells,
    _display_fuel_combined,
    build_navlog_display_rows,
    build_navlog_summary,
)
from autonavlog.domain.calculation import NavLogDisplayRow, SectionResult
from autonavlog.domain.enums import AdoptedSource, DisplayCellState, FlightPhase, ValueState
from autonavlog.domain.values import AdoptedValue
from autonavlog.nav.wind_triangle import solve_wind_triangle


def _automatic(value: float) -> AdoptedValue[float]:
    return AdoptedValue[float](
        automatic_value=value,
        automatic_status=ValueState.AUTO,
        adopted_source=AdoptedSource.AUTOMATIC,
    )


def test_fuel_parent_sums_rounded_children_and_subtracts_display_remaining() -> None:
    values = [_automatic(0.14), _automatic(0.14)]
    exact_remaining = _automatic(49.72)

    cell, display_remaining_tenths = _display_fuel_combined(
        values,
        exact_remaining,
        prior_display_remaining_tenths=500,
        fallback_reason="DISPLAY_FUEL_SUBTOTAL_UNAVAILABLE",
    )

    assert cell.state == DisplayCellState.DISPLAY_VALUE
    assert cell.text == "0.2 / 49.8"
    assert cell.effective_value == "0.28/49.72"
    assert display_remaining_tenths == 498
    assert [value.adopted() for value in values] == [0.14, 0.14]
    assert exact_remaining.adopted() == 49.72


def test_distance_children_allocate_the_rounded_parent_ticks_in_route_order() -> None:
    """A display total of 1.0 NM has two ticks, not three independently rounded zones."""
    zones = [SimpleNamespace(zone_distance_nm=_automatic(value)) for value in (0.3, 0.3, 0.4)]
    leg = NavLogPhysicalLeg(
        section_ids=(uuid4(),),
        phase=FlightPhase.CRUISE,
        start_name="FROM",
        end_name="TO",
        adopted_distance_nm=1.0,
    )

    parent, cumulative, children = _display_distance_cells(
        leg,
        zones,
        prior_display_cumulative=2.5,
    )

    assert parent.text == "1.0 / 3.5"
    assert cumulative == 3.5
    # The two equal fractional remainders use the earlier Zone as the tie-break.
    assert [cell.text for cell in children] == ["0.5", "0.0", "0.5"]
    assert [cell.effective_value for cell in children] == [0.3, 0.3, 0.4]
    assert all(cell.state == DisplayCellState.DISPLAY_VALUE for cell in children)


def test_distance_allocation_fails_closed_when_zone_distances_do_not_match_leg() -> None:
    zones = [SimpleNamespace(zone_distance_nm=_automatic(value)) for value in (0.3, 0.4)]
    leg = NavLogPhysicalLeg(
        section_ids=(uuid4(),),
        phase=FlightPhase.CRUISE,
        start_name="FROM",
        end_name="TO",
        adopted_distance_nm=1.0,
    )

    parent, cumulative, children = _display_distance_cells(
        leg,
        zones,
        prior_display_cumulative=0.0,
    )

    assert parent.state == DisplayCellState.UNAVAILABLE
    assert parent.reason_code == "DISPLAY_DISTANCE_ALLOCATION_UNAVAILABLE"
    assert cumulative is None
    assert all(cell.state == DisplayCellState.UNAVAILABLE for cell in children)


def test_rjfm_inbound_ete_keeps_raw_unit_largest_remainder_behavior() -> None:
    """ETE must not proportionally normalize the once-rounded profile total."""
    assert _allocate_raw_largest_remainder_ticks([0.25, 1.25], 2) == [1, 1]


def test_rjfm_inbound_ete_keeps_zero_duration_candidates() -> None:
    assert _allocate_raw_largest_remainder_ticks([0.0, 0.0], 0) == [0, 0]


def _summary_zone() -> SectionResult:
    """Only distance/time values are populated by each summary test."""
    return SectionResult(
        section_id=uuid4(),
        sequence=0,
        phase=FlightPhase.CLIMB,
        from_name="FROM",
        to_name="RCA",
        planned_altitude_ft_msl=_automatic_value(None),
        pressure_altitude_exact_ft=_automatic_value(None),
        pressure_altitude_planning_ft=_automatic_value(None),
        true_course_deg=_automatic_value(None),
        variation_deg_east=_automatic_value(None),
        magnetic_course_deg=_automatic_value(None),
        wind_direction_deg_from=_automatic_value(None),
        wind_speed_kt=_automatic_value(None),
        wca_deg=_automatic_value(None),
        magnetic_heading_deg=_automatic_value(None),
        temperature_c=_automatic_value(None),
        cas_kt=_automatic_value(None),
        tas_kt=_automatic_value(None),
        ground_speed_kt=_automatic_value(None),
        zone_distance_nm=_automatic_value(None),
        cumulative_distance_nm=_automatic_value(None),
        zone_ete_seconds=_automatic_value(None),
        cumulative_ete_seconds=_automatic_value(None),
        section_fuel_gal=_automatic_value(None),
        remaining_fuel_gal=_automatic_value(None),
    )


def _automatic_value(value: float | None) -> AdoptedValue[float]:
    return AdoptedValue(
        automatic_value=value,
        automatic_status=ValueState.AUTO if value is not None else ValueState.UNAVAILABLE,
        adopted_source=AdoptedSource.AUTOMATIC if value is not None else None,
    )


@pytest.mark.parametrize("rounding_mode", [False, True])
@pytest.mark.parametrize(
    "tc, variation, mc, expected",
    [
        (22.6, 7.6, 30.2, ("022", "+8", "030")),
        (258.6, 7.6, 266.2, ("258", "+8", "266")),
        (287.2, 7.6, 294.8, ("287", "+8", "295")),
        (292.2, 7.6, 299.8, ("292", "+8", "300")),
        (0.6, -7.5, 353.1, ("001", "-8", "353")),
        (7.4, -7.6, 359.8, ("008", "-8", "360")),
        (359.4, 7.4, 6.8, ("360", "+7", "007")),
        (352.6, 7.6, 0.2, ("352", "+8", "360")),
        (8.4, -7.6, 0.8, ("009", "-8", "001")),
        (22.6, None, 30.2, ("023", "未取得", "030")),
        (22.6, 7.6, None, ("023", "+8", "未取得")),
        (None, 7.6, 30.2, ("未取得", "+8", "030")),
    ],
)
def test_navlog_course_display(airports, rounding_mode, tc, variation, mc, expected):
    zone = _summary_zone().model_copy(update={
        "phase": FlightPhase.CRUISE,
        "true_course_deg": _automatic_value(tc),
        "variation_deg_east": _automatic_value(variation),
        "magnetic_course_deg": _automatic_value(mc),
    })
    rows = build_navlog_display_rows(
        [NavLogPhysicalLeg((zone.section_id,), zone.phase, "FROM", "TO")],
        [zone], airports.get("RJFM"), airports.get("RJFO"), None, None, None,
        total_usable_fuel_gal=90.0, run_up_included=False, rounding_mode=rounding_mode,
    )
    parent, child = rows[:2]
    assert (parent.tc.text, parent.variation.text, parent.mc.text) == expected
    assert parent.tc.effective_value == child.tc.effective_value == tc
    assert parent.variation.effective_value == variation
    assert parent.mc.effective_value == mc
    assert child.tc.state == DisplayCellState.INHERIT
    if tc is None:
        assert parent.tc.reason_code == "TRUE_COURSE_UNAVAILABLE"


def test_tc_inheritance_requires_the_same_display_course(airports):
    zone = _summary_zone().model_copy(update={
        "true_course_deg": _automatic(22.6),
        "variation_deg_east": _automatic(7.6),
        "magnetic_course_deg": _automatic(30.2),
    })
    leg = NavLogPhysicalLeg(
        (zone.section_id,), zone.phase, "FROM", "TO",
        summary_true_course_deg=22.6, summary_variation_deg_east=8.2,
        summary_magnetic_course_deg=30.8,
    )
    rows = build_navlog_display_rows(
        [leg], [zone], airports.get("RJFM"), airports.get("RJFO"), None, None, None,
        total_usable_fuel_gal=90.0, run_up_included=False,
    )
    parent, child = rows[:2]
    assert parent.tc.effective_value == child.tc.effective_value == 22.6
    assert (parent.tc.text, child.tc.text) == ("023", "022")


def test_departure_direct_summary_and_child_use_their_own_display_courses(airports):
    zone = _summary_zone().model_copy(update={
        "true_course_deg": AdoptedValue[float](
            manual_override=258.6, adopted_source=AdoptedSource.MANUAL,
        ),
        "variation_deg_east": _automatic(7.6),
        "magnetic_course_deg": _automatic(266.2),
    })
    leg = NavLogPhysicalLeg(
        (zone.section_id,), zone.phase, "FROM", "TO", show_child_courses=True,
        summary_true_course_deg=22.6, summary_variation_deg_east=7.6,
        summary_magnetic_course_deg=30.2,
    )
    rows = build_navlog_display_rows(
        [leg], [zone], airports.get("RJFM"), airports.get("RJFO"), None, None, None,
        total_usable_fuel_gal=90.0, run_up_included=False,
    )
    parent, child = rows[:2]
    assert (parent.tc.text, parent.variation.text, parent.mc.text) == ("022", "+8", "030")
    assert (child.tc.text, child.mc.text) == ("258", "266")
    assert child.variation.state == DisplayCellState.INHERIT
    assert parent.tc.effective_value == 22.6
    assert child.tc.effective_value == 258.6
    assert child.tc.manual and not parent.tc.manual


@pytest.mark.parametrize("temperature", [15.0, -5.0, None], ids=["equal", "different", "missing"])
def test_eoc_toat_boundary_resumes_inheritance_within_the_same_leg(airports, temperature):
    source = _summary_zone()
    # Missing values on both sides must also establish a visible boundary.
    cruise_temperature = None if temperature is None else 15.0
    zones = [
        source.model_copy(update={
            "sequence": index,
            "phase": phase,
            "from_name": start,
            "to_name": end,
            "temperature_c": _automatic_value(value),
            "zone_distance_nm": _automatic(1.0),
        })
        for index, (phase, start, end, value) in enumerate([
            (FlightPhase.CRUISE, "WP1", "CP: BEFORE", cruise_temperature),
            (FlightPhase.CRUISE, "CP: BEFORE", "EOC", cruise_temperature),
            (FlightPhase.DESCENT, "EOC", "CP: AFTER", temperature),
            (FlightPhase.DESCENT, "CP: AFTER", "WP2", temperature),
        ])
    ]
    rows = build_navlog_display_rows(
        [NavLogPhysicalLeg(
            section_ids=(source.section_id,),
            phase=FlightPhase.CRUISE,
            start_name="WP1",
            end_name="WP2",
            adopted_distance_nm=4.0,
        )],
        zones,
        airports.get("RJFM"),
        airports.get("RJFO"),
        None, None, None,
        total_usable_fuel_gal=90.0,
        run_up_included=False,
    )
    before, eoc, first_descent, later_descent = [
        row for row in rows if row.row_type == "CALCULATION_ZONE"
    ]
    for row in (before, eoc, later_descent):
        assert row.toat.state == DisplayCellState.INHERIT
        assert row.toat.text is None
    assert later_descent.toat.effective_value == temperature
    assert first_descent.toat.effective_value == temperature
    if temperature is None:
        assert first_descent.toat.state == DisplayCellState.UNAVAILABLE
        assert first_descent.toat.reason_code == "TEMPERATURE_UNAVAILABLE"
    else:
        assert first_descent.toat.state == DisplayCellState.DISPLAY_VALUE
        assert first_descent.toat.text == f"{temperature:.1f}"


def test_navlog_summary_uses_canonical_split_zones_and_hhmm_rounding() -> None:
    source = _summary_zone()
    first = source.model_copy(
        update={
            "sequence": 0,
            "zone_distance_nm": _automatic_value(1.2),
            "cumulative_distance_nm": _automatic_value(1.2),
            "zone_ete_seconds": _automatic_value(29.5 * 60),
            "cumulative_ete_seconds": _automatic_value(29.5 * 60),
        }
    )
    second = source.model_copy(
        update={
            "sequence": 1,
            "zone_distance_nm": _automatic_value(1.3),
            "cumulative_distance_nm": _automatic_value(2.5),
            "zone_ete_seconds": _automatic_value(30 * 60),
            "cumulative_ete_seconds": _automatic_value(59.5 * 60),
        }
    )
    summary = build_navlog_summary(
        [first, second],
        [
            NavLogPhysicalLeg(
                section_ids=(source.section_id,),
                phase=source.phase,
                start_name=source.from_name,
                end_name=source.to_name,
                adopted_distance_nm=2.5,
            )
        ],
    )

    assert summary.distance.text == "2.5"
    assert summary.time.text == "1:00"


def test_arita_split_keeps_original_distance_allocation_across_checkpoints(airports):
    # Each half rounds to 1.0 NM on its own, but the original 2.42 NM rounds to 2.5.
    omaru, umk, arita = uuid4(), uuid4(), uuid4()
    legs = [
        NavLogPhysicalLeg((omaru, umk), FlightPhase.CRUISE, "OMARU", "ARITA", 1.21),
        NavLogPhysicalLeg(
            (arita,), FlightPhase.VISUAL_ARRIVAL, "ARITA", "RJFM", 1.21, is_arita_arrival=True,
        ),
    ]
    source = _summary_zone()
    zones = [
        source.model_copy(update={
            "section_id": section, "sequence": index, "to_name": endpoint,
            "phase": phase, "zone_distance_nm": _automatic_value(distance),
        })
        for index, (section, endpoint, phase, distance) in enumerate([
            (omaru, "UMK", FlightPhase.CRUISE, 1.04),
            (umk, "ARITA", FlightPhase.DESCENT, 0.17),
            (arita, "CP", FlightPhase.VISUAL_ARRIVAL, 0.65),
            (arita, "RJFM", FlightPhase.VISUAL_ARRIVAL, 0.56),
        ])
    ]
    rows = build_navlog_display_rows(
        legs, zones, airports.get("RJFO"), airports.get("RJFM"), None, None, None,
        total_usable_fuel_gal=90, run_up_included=False,
    )
    assert [(r.to_name, r.distance.text) for r in rows if r.row_type == "CALCULATION_ZONE"] == [
        ("UMK", "1.0"), ("ARITA", "0.5"), ("CP", "0.5"),
    ]
    assert [r.distance.text for r in rows if r.row_type == "PHYSICAL_LEG_SUMMARY"] == [
        "1.5 / 1.5", "1.0 / 2.5",
    ]
    assert [(r.row_type, r.to_name) for r in rows if r.section_id == arita] == [
        ("PHYSICAL_LEG_SUMMARY", "RJFM"), ("CALCULATION_ZONE", "CP"), ("DESTINATION_INFO", "RJFM"),
    ]
    assert build_navlog_summary(zones, legs).distance.text == "2.5"


def test_navlog_summary_keeps_distance_when_an_early_ete_is_unavailable() -> None:
    first = _summary_zone()
    unavailable_first = first.model_copy(
        update={
            "zone_distance_nm": _automatic_value(1.2),
            "zone_ete_seconds": _automatic_value(None),
        }
    )
    available_second = first.model_copy(
        update={
            "section_id": uuid4(),
            "sequence": 1,
            "zone_distance_nm": _automatic_value(2.0),
            "zone_ete_seconds": _automatic_value(60.0),
        }
    )
    summary = build_navlog_summary(
        [unavailable_first, available_second],
        [
            NavLogPhysicalLeg(
                section_ids=(first.section_id,),
                phase=first.phase,
                start_name=first.from_name,
                end_name=first.to_name,
                adopted_distance_nm=1.2,
            ),
            NavLogPhysicalLeg(
                section_ids=(available_second.section_id,),
                phase=available_second.phase,
                start_name=available_second.from_name,
                end_name=available_second.to_name,
                adopted_distance_nm=2.0,
            ),
        ],
    )

    assert summary.distance.text == "3.0"
    assert summary.time.text == "未取得"
    assert summary.time.reason_code == "SUMMARY_TIME_UNAVAILABLE"


@pytest.mark.parametrize("wind,missing", [(0, False), (20, False), (20, True)])
def test_cut_is_entry_parent_only_uses_adopted_values_and_preserves_zones(airports, wind, missing):
    from autonavlog.application.thirty_degree_cut import solve_thirty_degree_cut

    nodes = [uuid4() for _ in range(3)]
    section_ids = [uuid4(), uuid4()]
    zones = []
    for index, (course, variation) in enumerate([(0.0, -6.0), (90.0, -7.0)]):
        heading = solve_wind_triangle(course, 120, 270, wind).true_heading_deg
        for offset in range(2):
            zone = _summary_zone().model_copy(update={
                "section_id": section_ids[index], "sequence": index * 2 + offset,
                "phase": FlightPhase.CRUISE,
                "from_node_id": nodes[index] if offset == 0 else None,
                "to_node_id": nodes[index + 1] if offset == 1 else None,
                "true_course_deg": _automatic(course),
                "variation_deg_east": _automatic(variation),
                "magnetic_course_deg": _automatic((course + variation) % 360),
                "magnetic_heading_deg": _automatic((heading + variation) % 360),
                "tas_kt": _automatic(120),
                "wind_speed_kt": _automatic(wind),
                # CALM needs no direction, non-calm must have one.
                "wind_direction_deg_from": _automatic_value(None if wind == 0 or missing else 270),
                "zone_distance_nm": _automatic(5),
            })
            zones.append(zone)
    legs = [NavLogPhysicalLeg(
        section_ids=(section_ids[index],), phase=FlightPhase.CRUISE,
        start_name=str(index), end_name=str(index + 1),
        start_node_id=nodes[index], end_node_id=nodes[index + 1], adopted_distance_nm=10,
    ) for index in range(2)]
    original = [zone.model_dump() for zone in zones]
    rows = build_navlog_display_rows(
        legs, zones, airports.get("RJFM"), airports.get("RJFO"), None, None, None,
        total_usable_fuel_gal=90, run_up_included=False,
    )
    parents = [row for row in rows if row.row_type == "PHYSICAL_LEG_SUMMARY"]
    assert parents[0].thirty_degree_cut_seconds is None
    assert all(row.thirty_degree_cut_seconds is None for row in rows
               if row.row_type != "PHYSICAL_LEG_SUMMARY")
    if missing:
        assert parents[1].thirty_degree_cut_seconds is None
    else:
        expected = solve_thirty_degree_cut(
            inbound_course_deg=0,
            inbound_heading_deg=solve_wind_triangle(0, 120, 270, wind).true_heading_deg,
            course_deg=90, heading_deg=90, tas_kt=120,
            wind_direction_deg_from=270, wind_speed_kt=wind, distance_nm=10,
        )
        assert expected is not None
        assert parents[1].thirty_degree_cut_seconds == round(expected.straight_seconds)
    assert [zone.model_dump() for zone in zones] == original
    from autonavlog.application.navlog_display import refresh_thirty_degree_cut

    expected_rows = [row.model_dump() for row in rows]
    for row in rows:
        row.thirty_degree_cut_seconds = 999
    outcome = SimpleNamespace(display_rows=rows, sections=zones)
    refresh_thirty_degree_cut(outcome)
    assert [row.model_dump() for row in rows] == expected_rows
    refresh_thirty_degree_cut(outcome)
    assert [row.model_dump() for row in rows] == expected_rows
    # Both saved JSON with the field and pre-feature JSON without it are accepted.
    parent = parents[1]
    assert NavLogDisplayRow.model_validate_json(parent.model_dump_json()) == parent
    legacy = parent.model_dump()
    del legacy["thirty_degree_cut_seconds"]
    assert NavLogDisplayRow.model_validate(legacy).thirty_degree_cut_seconds is None


def test_vor_tc_correction_preserves_physical_thirty_degree_cut():
    from autonavlog.application.navlog_display import _cut_from_zones

    # Use a feasible CUT scenario already covered by the wind-correction test:
    # 0° -> 90° with a 20 kt westerly wind and 10 NM available.
    inbound_heading = solve_wind_triangle(0, 120, 270, 20).true_heading_deg
    before = _summary_zone().model_copy(update={
        "true_course_deg": _automatic(0),
        "variation_deg_east": _automatic(7),
        "magnetic_course_deg": _automatic(7),
        "magnetic_heading_deg": _automatic((inbound_heading + 7) % 360),
    })
    after = _summary_zone().model_copy(update={
        "true_course_deg": _automatic(90),
        "variation_deg_east": _automatic(8),
        "magnetic_course_deg": _automatic(98),
        "magnetic_heading_deg": _automatic(98),
        "tas_kt": _automatic(120),
        "wind_direction_deg_from": _automatic(270),
        "wind_speed_kt": _automatic(20),
        "zone_distance_nm": _automatic(10),
    })
    original = _cut_from_zones([before], [after])
    assert original is not None

    corrected = before.model_copy(update={
        "true_course_deg": _automatic(359).model_copy(update={
            "automatic_metadata": {"vor_tracking_tc_correction_deg": 1.0},
        }),
        "variation_deg_east": _automatic(8),
    })
    assert _cut_from_zones([corrected], [after]) == original


def test_merged_parent_cut_cannot_use_distance_after_an_internal_course_change(airports):
    from autonavlog.application.navlog_display import _thirty_degree_cut

    node = uuid4()
    ids = [uuid4() for _ in range(3)]
    source = _summary_zone()
    before = source.model_copy(update={
        "section_id": ids[0], "true_course_deg": _automatic(0),
        "magnetic_heading_deg": _automatic(0), "variation_deg_east": _automatic(0),
    })
    after = source.model_copy(update={
        "section_id": ids[1], "magnetic_course_deg": _automatic(90),
        "magnetic_heading_deg": _automatic(90), "variation_deg_east": _automatic(0),
        "tas_kt": _automatic(120), "wind_speed_kt": _automatic(0),
        "zone_distance_nm": _automatic(0.1),
    })
    later = after.model_copy(update={"section_id": ids[2], "zone_distance_nm": _automatic(20)})
    legs = [
        NavLogPhysicalLeg((ids[0],), FlightPhase.CRUISE, "A", "B", end_node_id=node),
        NavLogPhysicalLeg(tuple(ids[1:]), FlightPhase.CRUISE, "B", "D", start_node_id=node,
                          show_child_courses=True, adopted_distance_nm=20.1),
    ]
    assert _thirty_degree_cut(1, legs, [before, after, later]) is None
    after.zone_distance_nm = _automatic(5)
    assert _thirty_degree_cut(1, legs, [before, after, later]) == 14
    from autonavlog.application.navlog_display import refresh_thirty_degree_cut

    for index, zone in enumerate([before, after, later]):
        zone.sequence = index
    rows = build_navlog_display_rows(
        legs, [before, after, later], airports.get("RJFM"), airports.get("RJFO"),
        None, None, None, total_usable_fuel_gal=90, run_up_included=False,
    )
    expected = [row.model_dump() for row in rows]
    for row in rows:
        row.thirty_degree_cut_seconds = 999
    refresh_thirty_degree_cut(SimpleNamespace(display_rows=rows, sections=[before, after, later]))
    assert [row.model_dump() for row in rows] == expected


@pytest.mark.parametrize("seconds", [0.0, 0.49, 0.5])
def test_cut_rounding_preserves_valid_zero(monkeypatch, seconds):
    from autonavlog.application import navlog_display
    from autonavlog.application.thirty_degree_cut import CutSolution

    zone = _summary_zone().model_copy(update={
        "true_course_deg": _automatic(0), "magnetic_course_deg": _automatic(90),
        "magnetic_heading_deg": _automatic(90), "variation_deg_east": _automatic(0),
        "tas_kt": _automatic(120), "wind_speed_kt": _automatic(0),
        "zone_distance_nm": _automatic(10),
    })
    monkeypatch.setattr(navlog_display, "solve_thirty_degree_cut",
                        lambda **kwargs: CutSolution(60 + seconds, seconds, 1))
    assert navlog_display._cut_from_zones([zone], [zone]) == (1 if seconds == 0.5 else 0)
