"""What the units page shows of each enclosure: its roof (open / closed) and its walls (raised / lowered).

The state comes from MAST_control, `GET /enclosure/list` and `/enclosure/state?enclosure=<name>`. This only
reads it, and decorates it for display with a label for each state and a list of the PLC's abnormal flags.

It never makes up a state. If control cannot be asked, or does not answer sensibly, every section is
`unknown`, which the page draws hatched and says in words; the one thing it must not do is show a roof as
closed because it could not find out. An enclosure that is not built yet is `not_yet`, shown as "Not yet".
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from typing import Any
from urllib.parse import urlencode

from common.api import ControllerApi
from common.mast_logging import get_logger

logger = get_logger(__name__)

#: How the states read on the page. The roof is open / closed, the walls raised / lowered.
LABELS = {
    "closed": "Closed",
    "open": "Open",
    "raised": "Raised",
    "lowered": "Lowered",
    "moving": "Moving",
    "fault": "Fault",
    "unknown": "Unknown",
    "not_yet": "Not yet",
}

#: Asked of control: it is on the same site, and the page must not wait long for it.
REQUEST_TIMEOUT = 3.0


def _section(state: Any) -> dict[str, str]:
    state = state if state in LABELS else "unknown"
    return {"state": state, "label": LABELS[state]}


def flags_of(state: dict[str, Any]) -> list[str]:
    """What the PLC reports that is not normal: a selector not in AUTO, an e-stop, no mains. Empty when all is well."""
    flags = []
    mode = state.get("mode")
    if isinstance(mode, str) and mode.upper() != "AUTO":
        flags.append(f"{mode.upper()} mode")
    if state.get("estop_normal") is False:
        flags.append("E-stop")
    if state.get("power_ok") is False:
        flags.append("No mains power")
    return flags


def unknown_view(reason: str | None = None) -> dict[str, Any]:
    """An enclosure that cannot be read now: nothing is claimed about it."""
    return {
        "installed": None,
        "roof": _section("unknown"),
        "walls": {"north": _section("unknown"), "east": _section("unknown")},
        "flags": [],
        "error": reason,
    }


def view_of(state: dict[str, Any]) -> dict[str, Any]:
    """One enclosure as the page draws it, from control's `EnclosureState` as JSON."""
    walls = state.get("walls") if isinstance(state.get("walls"), dict) else {}
    roof = state.get("roof") if isinstance(state.get("roof"), dict) else {}
    return {
        "installed": bool(state.get("installed")),
        "roof": _section(roof.get("state")),
        "walls": {
            "north": _section((walls.get("north") or {}).get("state")),
            "east": _section((walls.get("east") or {}).get("state")),
        },
        "flags": flags_of(state),
        "error": None,
    }


async def _fetch() -> dict[str, dict[str, Any]]:
    controller = ControllerApi()
    listing = await controller.get("enclosure/list", timeout=REQUEST_TIMEOUT)
    if listing.failed or not isinstance(listing.value, list):
        reason = "; ".join(listing.errors or []) or "no enclosure list"
        raise RuntimeError(reason)
    views: dict[str, dict[str, Any]] = {}
    for entry in listing.value:
        name = entry.get("name") if isinstance(entry, dict) else None
        if not isinstance(name, str):
            continue
        response = await controller.get("enclosure/state", params={"enclosure": name}, timeout=REQUEST_TIMEOUT)
        if response.failed or not isinstance(response.value, dict):
            views[name] = unknown_view("; ".join(response.errors or []) or "no state")
        else:
            views[name] = view_of(response.value)
    return views


def fetch_enclosure_views(names: tuple[str, ...] = ("north", "south")) -> dict[str, dict[str, Any]]:
    """`{enclosure name: view}` for `names`. Every name is present; whatever cannot be read is `unknown`."""
    try:
        views = asyncio.run(_fetch())
    except Exception as e:  # noqa: BLE001 -- the page must draw, saying "unknown", whatever went wrong
        logger.warning(f"enclosure state: {e}")
        return {name: unknown_view(str(e)) for name in names}
    return {name: views.get(name) or unknown_view("control did not list this enclosure") for name in names}


# ---- a simulation, so the other states can be seen without moving a roof ----
#
# On the units page:
#
#   ?fake_roof=open&fake_north=lowered&fake_east=raised[&fake_enclosure=south]    the enclosure as if it were so
#   ?fake_sequence=open|close[&fake_duration=15]                                  the roof opening, or closing,
#                                                                                 over 15 seconds
#
# It is for looking at the page: per request, nothing stored, and always marked SIMULATED in red in the card
# header, on the page and on every refresh, so it cannot be taken for the real state.
#
# A sequence is played by the browser, by its clock (enclosure_card.js): the roof is `moving` with an openness
# that grows from 0 to 1 (or shrinks), the grey becoming the sky as it does, and it ends `open` (or `closed`).
# The server only says that one is running, and for how long.

SIMULATED_FLAG = "SIMULATED, not real"
SEQUENCE_SECONDS = 15.0
_ROOF_STATES = ("closed", "open", "moving", "fault", "unknown")
_WALL_STATES = ("raised", "lowered", "moving", "fault", "unknown")
_ENCLOSURES = ("north", "south")
_SEQUENCES = ("open", "close")
_SEQUENCE_BOUNDS = (5.0, 900.0)  # the duration may be shortened, to look at one quickly


def simulation_from(query: Mapping[str, str]) -> dict[str, str] | None:
    """What a request asks to be simulated, or None. Unknown names and states are ignored, not guessed at."""
    wanted: dict[str, str] = {}
    for part, allowed in (("roof", _ROOF_STATES), ("north", _WALL_STATES), ("east", _WALL_STATES)):
        value = query.get(f"fake_{part}")
        if value in allowed:
            wanted[part] = value
    sequence = query.get("fake_sequence")
    if sequence in _SEQUENCES:
        wanted["sequence"] = sequence
        try:
            duration = float(query.get("fake_duration", SEQUENCE_SECONDS))
        except (TypeError, ValueError):
            duration = SEQUENCE_SECONDS
        low, high = _SEQUENCE_BOUNDS
        wanted["duration"] = f"{min(max(duration, low), high):g}"
    if not wanted:
        return None
    enclosure = query.get("fake_enclosure")
    wanted["enclosure"] = enclosure if enclosure in _ENCLOSURES else "north"
    return wanted


def simulate(views: dict[str, dict[str, Any]], simulation: Mapping[str, str]) -> dict[str, dict[str, Any]]:
    """`views` with the simulated sections of one enclosure replaced, and that enclosure flagged SIMULATED."""
    out = dict(views)
    name = simulation["enclosure"]
    view = dict(out.get(name) or unknown_view())
    view["installed"] = True  # simulating one: it exists for the purpose of looking at it
    roof = simulation.get("roof", view["roof"]["state"])
    sequence = simulation.get("sequence")
    if sequence:
        roof = "closed" if sequence == "open" else "open"  # where it starts; the browser takes it from there
        view["sequence"] = {"kind": sequence, "duration_s": float(simulation["duration"])}
    view["roof"] = _section(roof)
    view["walls"] = {
        "north": _section(simulation.get("north", view["walls"]["north"]["state"])),
        "east": _section(simulation.get("east", view["walls"]["east"]["state"])),
    }
    view["flags"] = [*view.get("flags", []), SIMULATED_FLAG]
    view["error"] = None
    out[name] = view
    return out


def simulation_query(simulation: Mapping[str, str] | None) -> str:
    """The query string that keeps a simulation going across the page's own refreshes, or ''."""
    if not simulation:
        return ""
    params = {f"fake_{k}": v for k, v in simulation.items() if k != "enclosure"}
    params["fake_enclosure"] = simulation["enclosure"]
    return "?" + urlencode(params)
