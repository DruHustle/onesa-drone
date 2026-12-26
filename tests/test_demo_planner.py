"""The public web demo carries a small copy of the planning rules. Keep both in step.

The web unit tests check the copy against the same recorded cases.
"""

import json
from pathlib import Path

import pytest

from autonomy.mission_planning.planner import plan_route
from autonomy.navigation.geometry import geo

REFERENCE = json.loads(
    (Path(__file__).parent / "fixtures/demo_planner_reference.json").read_text(encoding="utf-8")
)
HOME = REFERENCE["home"]


@pytest.mark.parametrize("case", REFERENCE["cases"], ids=lambda case: f"{case['aircraft']['category']}-{case['to']}")
def test_recorded_demo_cases_match_the_planner(case):
    destination = geo(*case["to"], HOME)
    if "refused" in case:
        with pytest.raises(ValueError) as refusal:
            plan_route(HOME, destination, case["aircraft"], case["weight"])
        assert str(refusal.value) == case["refused"]
        return
    plan = plan_route(HOME, destination, case["aircraft"], case["weight"])
    assert [
        {
            "distance_m": route["distance_m"],
            "duration_min": route["duration_min"],
            "energy_percent": route["energy_percent"],
            "points": len(route["waypoints"]),
        }
        for route in plan["alternatives"]
    ] == case["routes"]
