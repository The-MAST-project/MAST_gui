"""
Safety views - Safety monitoring.
"""

import asyncio
from datetime import UTC

from django.contrib.auth.decorators import login_required
from django.shortcuts import render

from common.api import SafetyApi
from common.mast_logging import get_logger
from mast_utils.permissions import capability_required

logger = get_logger(__name__)


@login_required
@capability_required("can_view")
def graphs(request):
    """Show Grafana dashboard iframe."""
    grafana_url = "http://10.23.1.25:3000/grafana/d/dk8DxsWVz/neot-smadar-weather?orgId=1&refresh=10s"
    context = {
        "grafana_url": grafana_url,
        "page_title": "Safety - Graphs",
    }
    return render(request, "safety/graphs.html", context)


def _reading_parts(value) -> tuple[str, str]:
    """A reading as the page shows it: the whole part right-aligned, and the ".xx" in a muted span.

    Rounded once and then split, so -0.5 keeps its sign ("-0" ".50") and 1.999 is "2" ".00", not "1" ".00".
    """
    if value is None:
        return "", ""
    if isinstance(value, float):
        whole, _, frac = f"{value:.2f}".partition(".")
        return f"{whole:>6}", f".{frac}" if frac else ""  # no fraction for nan / inf
    return f"{value:>6}", ""


async def _fetch_safety() -> dict:
    """What the page shows, from control's `/safety` endpoints: the verdict, and each sensor's state.

    Sequential, and it stops at the first answer that is not usable: `SafetyApi` is one shared object whose
    error list concurrent calls would overwrite, and a control that is down should cost one timeout.
    Raises `RuntimeError` with the reason.
    """
    api = SafetyApi()

    def usable(value, what: str):
        if value is None:
            raise RuntimeError("; ".join(api.errors) or f"{what}: no answer")
        return value

    is_safe = usable(await api.is_safe(), "is_safe")
    reasons = usable(await api.why_not_safe(), "why_not_safe")
    sensors = []
    for name in usable(await api.all_sensors(), "all_sensors"):
        sensor = usable(await api.sensor(name), f"sensor/{name}")
        readings = sensor.get("readings") or []
        sensor["latest"] = readings[-1] if readings else None
        sensor["reading_count"] = len(readings)
        if sensor["latest"]:
            sensor["latest"]["value_int"], sensor["latest"]["value_dec"] = _reading_parts(sensor["latest"]["value"])
        sensors.append(sensor)
    # The configuration is shown beside the sensors but must not hide them: an invalid `safety` document is
    # an answer with errors, and the page says so in the Configuration section.
    config = await api.config()
    config_error = None if config is not None else ("; ".join(api.errors) or "config: no answer")
    return {"is_safe": is_safe, "reasons": reasons, "sensors": sensors, "config": config, "config_error": config_error}


@login_required
@capability_required("can_view")
def data(request):
    """Show safety data: whether MAST is safe, why not, and each sensor's state and latest reading."""
    from datetime import datetime

    safety = None
    fetch_error = None
    try:
        safety = asyncio.run(_fetch_safety())
    except Exception as e:  # noqa: BLE001 -- the page reports a failure, it does not die of it
        logger.warning(f"safety data: {e}")
        fetch_error = str(e)

    context = {
        "page_title": "Safety - Data",
        "safety": safety,
        "sensors": safety["sensors"] if safety else [],
        "fetch_error": fetch_error,
        "updated_at": datetime.now(tz=UTC).strftime("%H:%M:%S UTC"),
    }
    template = "safety/_data_content.html" if request.headers.get("HX-Request") else "safety/data.html"
    return render(request, template, context)
