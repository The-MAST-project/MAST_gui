"""
Views for unit management and monitoring
"""

import asyncio
import json
import logging

from django.contrib.auth.decorators import login_required
from django.http import JsonResponse
from django.shortcuts import render
from django.views.decorators.http import require_http_methods

from common.api import ControllerApi
from common.config import Config
from common.config.focuser import FocuserConfig
from common.dlipowerswitch import PowerSwitchStatus
from common.mast_logging import get_logger
from common.models.statuses import BasicUnitStatus, FullUnitStatus, SitesStatus, StatusType, UnitStatus
from common.opmode import OpMode, OpState

from .config_utils import extract_field_metadata
from .enclosures import fetch_enclosure_views, simulate, simulation_from, simulation_query

# Set default log level to DEBUG for this module
logging.basicConfig(level=logging.DEBUG)
logger = get_logger(__name__)

#: The buildings that are enclosures, as the site config names them, and as MAST_control names its enclosures.
ENCLOSURE_BUILDINGS = ("north", "south")


def _lifecycle_buttons(unit_status: FullUnitStatus) -> dict:
    """What the unit's card offers: start it up, shut it down, or neither.

    Only a unit that reports an opstate is offered anything (not one on older code, which
    has nothing to read). While a startup or shutdown runs the opstate is still the old one
    (it changes only when the sequence completes), so the activity decides "in transition".
    `why_busy` of None is UNKNOWN, not idle: the stop button stays disabled.
    """
    opstate = unit_status.opstate
    in_transition = any(a in ("StartingUp", "ShuttingDown") for a in unit_status.activities_verbal or [])
    why_busy = unit_status.why_busy

    stop_disabled_reason = None
    if why_busy is None:
        stop_disabled_reason = "Busy (state unknown)"
    elif why_busy:
        stop_disabled_reason = "Busy: " + "; ".join(f"{owner}: {', '.join(why)}" for owner, why in why_busy.items())

    return {
        "in_transition": in_transition,
        "can_start": opstate in (OpState.SHUT_DOWN, OpState.INITIALIZED) and not in_transition,
        "can_stop": opstate == OpState.STARTED_UP and not in_transition,
        "stop_disabled_reason": stop_disabled_reason,
    }


def _simulation(request):
    """The enclosure simulation this request asks for (`?fake_roof=open`, see `units.enclosures`), or None.

    Anyone who can see the page may ask: it changes only what that request is shown, and the card says
    SIMULATED in red whenever it does.
    """
    return simulation_from(request.GET)


@login_required
def enclosure_states(request):
    """Every enclosure's roof and walls, as JSON, for the units page to refresh its enclosure frames with.

    Light and quick, so the page can ask every few seconds: a roof moves in about fifteen, and the page's own
    refresh, which rebuilds every unit card, comes only every thirty.
    """
    views = fetch_enclosure_views(ENCLOSURE_BUILDINGS)
    simulation = _simulation(request)
    return JsonResponse(simulate(views, simulation) if simulation else views)


@login_required
def units_list(request):
    """
    Units page - shows all units for selected site with selector
    Periodic refresh of unit status is handled client-side via JS polling.
    """
    # Get current site from session
    current_site = request.session.get("selected_site", "wis")

    # Get site configuration from MongoDB
    config = Config()
    sites_config = config.get_sites()

    # Find the selected site
    site_config = None
    for s in sites_config:
        if s.name == current_site:
            site_config = s
            break
    else:
        return render(request, "units/list.html", {"error": f"Site {current_site} not found", "units": [], "buildings": {}})

    # Organize units by building
    buildings_data = {}

    # Get site status from cache
    from MAST_gui.context_processors import MastCache

    sites_status: SitesStatus | None = MastCache().sites_status

    error = None
    if sites_status is None:
        error = "No current sites status (yet?)"
    if not hasattr(sites_status, "sites") or sites_status is None or current_site not in sites_status.sites:
        error = f"No status for site '{current_site}' from '{site_config.controller_host}'"
    if error:
        return render(
            request,
            "units/list.html",
            {
                "error": error,
                "units": [],
                "buildings": {},
                "site": site_config,
            },
        )

    # site.buildings is a list[Building]
    for building in site_config.buildings:
        building_name = building.names[0] if building.names else "Unknown"

        buildings_data[building_name] = {
            "name": f"Enclosure: {building_name}",
            "units": [],
            "sort_order": 0 if "clamshell" in building_name.lower() else 1,  # Clamshell first
        }

        # building.units is a list[str] (unit IDs)
        for unit_id in building.units or []:
            unit_data = {
                "deployed": unit_id in site_config.deployed_units,
                "planned": unit_id in site_config.planned_units,
                "maintenance": unit_id in site_config.units_in_maintenance,
                "name": unit_id,
                "full_name": unit_id,
                "operational": True,
                "status": [],
                "building": building_name,
                "severity": "secondary",
                "info": [],
            }

            if unit_id in site_config.deployed_units:
                if (
                    sites_status is not None
                    and sites_status.sites
                    and current_site in sites_status.sites
                    and sites_status.sites[current_site].units is not None
                    and isinstance(sites_status.sites[current_site].units, dict)
                    and unit_id in sites_status.sites[current_site].units
                ):
                    unit_status: UnitStatus = sites_status.sites[current_site].units[unit_id]
                    unit_data["detected"] = unit_status.detected if hasattr(unit_status, "detected") else False

                    if unit_status.type == StatusType.BASIC:
                        # Controller couldn't reach unit
                        unit_data["detected"] = unit_status.detected if hasattr(unit_status, "detected") else False
                        unit_data["operational"] = False
                        if isinstance(unit_status.powered, bool) and not unit_status.powered:
                            unit_data["severity"] = "danger"
                            unit_data["status"] = ["Not powered"]
                        else:
                            unit_data["severity"] = "danger"
                            unit_data["status"] = ["Not detected"]
                    elif unit_status.type == StatusType.FULL:
                        # Full status from unit
                        unit_data["operational"] = unit_status.operational
                        unit_data["severity"] = "success" if unit_status.operational else "warning"
                        # A shut-down unit is not operational by construction; say so, rather than
                        # listing every component that is down.
                        unit_data["shut_down"] = unit_status.opstate == OpState.SHUT_DOWN
                        unit_data["awaiting_startup"] = unit_status.opstate == OpState.INITIALIZED
                        # None from a unit that does not report it: unknown is not "production".
                        unit_data["in_development"] = unit_status.opmode == OpMode.DEVELOPMENT
                        unit_data.update(_lifecycle_buttons(unit_status))
                        unit_data["why_not_operational"] = unit_status.why_not_operational or []
                        unit_data["detected"] = unit_status.detected if hasattr(unit_status, "detected") else False
            else:
                unit_data["operational"] = False
                unit_data["severity"] = "secondary"
                unit_data["why_not_operational"] = ["Bad unit name"]
                unit_data["detected"] = False

            buildings_data[building_name]["units"].append(unit_data)

        # Sort units for proper display order (upper right to lower left, alternating)
        # For North/South: units numbered 1,3,5,7,9 (row 1) and 2,4,6,8,10 (row 2)
        # Display order: 9,7,5,3,1 (row 1 right to left), then 10,8,6,4,2 (row 2 right to left)
        if len(buildings_data[building_name]["units"]) > 1:
            # Extract numeric part from unit names for sorting
            units = buildings_data[building_name]["units"]
            # Separate odd and even units
            odd_units = [u for u in units if int(u["name"].replace(site_config.project, "")) % 2 == 1]
            even_units = [u for u in units if int(u["name"].replace(site_config.project, "")) % 2 == 0]
            # Sort each row descending (right to left)
            odd_units.sort(key=lambda u: int(u["name"].replace(site_config.project, "")), reverse=True)
            even_units.sort(key=lambda u: int(u["name"].replace(site_config.project, "")), reverse=True)
            # Store in display order with row split
            buildings_data[building_name]["row1"] = odd_units
            buildings_data[building_name]["row2"] = even_units
            buildings_data[building_name]["units"] = odd_units + even_units

    simulation = _simulation(request)

    # The north and south buildings are enclosures: show their roof and walls. Only asked of control when the
    # site has one, and never guessed: what cannot be read is drawn as unknown.
    if any(name in ENCLOSURE_BUILDINGS for name in buildings_data):
        enclosure_views = fetch_enclosure_views()
        if simulation:
            enclosure_views = simulate(enclosure_views, simulation)
        for name, data in buildings_data.items():
            if name in ENCLOSURE_BUILDINGS:
                data["enclosure"] = enclosure_views[name]

    # Sort buildings: clamshell first, then others
    buildings_sorted = dict(sorted(buildings_data.items(), key=lambda x: x[1]["sort_order"]))

    # Prepare instrument room components
    instrument_room = {
        # 'spec': None,
        # 'controller': None,
    }

    if sites_status and hasattr(sites_status, "sites") and current_site in sites_status.sites:
        site_status = sites_status.sites[current_site]

        # Get each component's status
        for comp_name in ["spec", "controller"]:
            match comp_name:
                case "spec":
                    comp_status = getattr(site_status, "spec", None)
                    component_display_name = "Spec"
                case "controller":
                    comp_status = getattr(site_status, "controller", None)
                    component_display_name = "Controller"
                case _:
                    comp_status = getattr(site_status, comp_name, None)
                    component_display_name = "Unknown"

            detected = False if comp_status is None else getattr(comp_status, "detected", False)
            powered = False if comp_status is None else getattr(comp_status, "powered", False)
            severity = "error"
            if powered:
                if detected:
                    if isinstance(comp_status, FullUnitStatus) and comp_status.operational:
                        severity = "success"
                    else:
                        severity = "warning"
                else:
                    severity = "warning"
                    operational = False
            operational = False
            why_not_operational = []
            match comp_name:
                case "controller":
                    severity = "success"
                    operational = True
                    why_not_operational = []
                case "spec":
                    if comp_status is None:
                        severity = "danger"
                        operational = False
                        why_not_operational = ["No spec status"]
                    else:
                        operational = comp_status.operational
                        severity = "success" if operational else "warning"
                        why_not_operational = (
                            comp_status.why_not_operational if comp_status.why_not_operational is not None else []
                        )

            instrument_room[comp_name] = {
                "name": comp_name,
                "display_name": component_display_name,
                "detected": detected,
                "powered": powered,
                "severity": severity,
                "operational": operational,
                "why_not_operational": why_not_operational,
            }
            logger.debug(f"Instrument room component {comp_name}: {instrument_room[comp_name]}")

    return render(
        request,
        "units/list.html",
        {
            "buildings": buildings_sorted,
            "site": site_config,
            "instrument_room": instrument_room,
            "enclosure_query": simulation_query(simulation),  # keeps a simulation going across refreshes
        },
    )


@login_required
def unit_detail(request, unit_name):
    """
    Unit detail page - shows power supply and component accordion
    """
    # Get current site from session
    current_site = request.session.get("selected_site", "wis")

    # --- Find building name for this unit ---
    config = Config()
    sites = config.get_sites()
    site_obj = next((s for s in sites if s.name == current_site), None)
    building_name = None
    if site_obj:
        for building in getattr(site_obj, "buildings", []):
            if unit_name in getattr(building, "units", []):
                building_name = building.names[0] if getattr(building, "names", []) else "Unknown"
                break

    # Check if user has control permissions
    user_can_control = request.user.has_perm("auth.canUseControls")

    # Get unit status from ControllerApi (for unit operational info)
    controller = ControllerApi(site_name=current_site)
    status_response = asyncio.run(controller.get(f"unit/{current_site}/{unit_name}/status"))

    unit_operational = False
    unit_info = {}
    component_statuses = {}

    if status_response.succeeded and status_response.value:
        # response.value is discriminated union UnitStatus
        # logger.info(f"Unit {unit_name} status response: {status_response.value}")
        status = (
            BasicUnitStatus(**status_response.value)
            if status_response.value["type"] == StatusType.BASIC
            else FullUnitStatus(**status_response.value)
        )
        unit_status = status

        if unit_status.type == StatusType.BASIC:
            # Controller couldn't reach unit - show limited info
            unit_operational = unit_status.operational
            unit_info = {
                "type": StatusType.BASIC,
                "powered": unit_status.powered,
                "detected": unit_status.detected,
                "operational": unit_status.operational,
            }

        elif isinstance(unit_status, FullUnitStatus):
            # Full status from unit - use all available data
            unit_operational = unit_status.operational

            # Convert activities_verbal to list if it's a string
            activities_list = []
            if unit_status is not None:
                activities_list = unit_status.activities_verbal or []
                if isinstance(activities_list, str):
                    # If it's a single string, wrap it in a list
                    activities_list = [activities_list]

            unit_info = {
                "type": StatusType.FULL,
                "powered": unit_status.powered,
                "detected": unit_status.detected,
                "operational": unit_status.operational,
                "guiding": unit_status.guiding,
                "autofocusing": unit_status.autofocusing,
                "activities_verbal": activities_list or [],  # Now guaranteed to be a list
                "status": unit_status.why_not_operational or [],
            }

            # Extract component statuses from full status
            if unit_status.mount:
                # Convert mount activities to list as well
                mount_activities = unit_status.mount.activities_verbal or []
                if isinstance(mount_activities, str):
                    mount_activities = [mount_activities]

                component_statuses["mount"] = {
                    "powered": unit_status.mount.powered,
                    "detected": unit_status.mount.detected,
                    "operational": unit_status.mount.operational,
                    "tracking": unit_status.mount.tracking,
                    "slewing": unit_status.mount.slewing,
                    "ra_j2000_hours": unit_status.mount.ra_j2000_hours,
                    "dec_j2000_degs": unit_status.mount.dec_j2000_degs,
                    "target_verbal": unit_status.mount.target_verbal,
                    "activities_verbal": mount_activities,  # Guaranteed to be a list
                }

            if unit_status.imager:
                imager_activities = getattr(unit_status.imager, "activities_verbal", None) or []
                if isinstance(imager_activities, str):
                    imager_activities = [imager_activities]

                component_statuses["imager"] = {
                    "powered": getattr(unit_status.imager, "powered", None),
                    "detected": getattr(unit_status.imager, "detected", None),
                    "operational": unit_status.imager.operational,
                    "activities_verbal": imager_activities,
                    "status": getattr(unit_status.imager, "status", []),
                }

            if unit_status.focuser:
                focuser_activities = unit_status.focuser.activities_verbal or []
                if isinstance(focuser_activities, str):
                    focuser_activities = [focuser_activities]

                component_statuses["focuser"] = {
                    "powered": unit_status.focuser.powered,
                    "detected": unit_status.focuser.detected,
                    "operational": unit_status.focuser.operational,
                    "position": unit_status.focuser.position,
                    "target": unit_status.focuser.target,
                    "target_verbal": unit_status.focuser.target_verbal,
                    "moving": unit_status.focuser.moving,
                    "activities_verbal": focuser_activities,
                }

            if unit_status.stage:
                stage_activities = unit_status.stage.activities_verbal or []
                if isinstance(stage_activities, str):
                    stage_activities = [stage_activities]

                component_statuses["stage"] = {
                    "powered": unit_status.stage.powered,
                    "detected": unit_status.stage.detected,
                    "operational": unit_status.stage.operational,
                    "position": unit_status.stage.position,
                    "at_preset": unit_status.stage.at_preset,
                    "target_verbal": unit_status.stage.target_verbal,
                    "activities_verbal": stage_activities,
                }

            if unit_status.covers:
                covers_activities = unit_status.covers.activities_verbal or []
                if isinstance(covers_activities, str):
                    covers_activities = [covers_activities]

                component_statuses["covers"] = {
                    "powered": unit_status.covers.powered,
                    "detected": unit_status.covers.detected,
                    "operational": unit_status.covers.operational,
                    "state": unit_status.covers.state.name if unit_status.covers.state else None,
                    "state_verbal": unit_status.covers.state_verbal,
                    "target_verbal": unit_status.covers.target_verbal,
                    "activities_verbal": covers_activities,
                }

            if unit_status.guider:
                guider_activities = unit_status.guider.activities_verbal or []
                if isinstance(guider_activities, str):
                    guider_activities = [guider_activities]

                component_statuses["guider"] = {
                    "activities": unit_status.guider.activities,
                    "activities_verbal": guider_activities,
                    "backend": unit_status.guider.backend.model_dump() if unit_status.guider.backend else None,
                }

    # Always get power switch status from controller endpoint
    # (separate from unit status, works even when unit not operational)
    power_response = asyncio.run(controller.get(f"unit/{current_site}/{unit_name}/power_switch/status"))

    outlets = []
    if power_response.succeeded and power_response.value:
        # power_response.value is PowerSwitchStatus with outlets list
        power_switch_status: PowerSwitchStatus = PowerSwitchStatus(**power_response.value)

        # power_switch_status.outlets is a list of outlet objects with name and state
        for outlet in power_switch_status.outlets:
            # Use outlet.id if available, otherwise use the name
            outlet_id = getattr(outlet, "id", outlet.name)

            # Computer outlet cannot be toggled - must use Unit controls
            is_computer = outlet.name is not None and outlet.name.lower() == "computer"

            outlets.append(
                {
                    "id": outlet_id,  # Keep original ID from backend
                    "name": outlet.name,  # Display name
                    "status": "on" if outlet.state else "off",
                    "can_control": user_can_control and not is_computer,
                    "is_computer": is_computer,
                }
            )
    else:
        # Handle error - use generic outlet names with unknown status
        for i in range(8):
            outlets.append(
                {
                    "id": f"outlet{i + 1}",
                    "name": f"Outlet {i + 1}",
                    "status": "unknown",
                    "can_control": False,
                    "is_computer": False,
                }
            )

    # --- Fetch unit configuration from ControllerApi ---
    focuser_config_values = {}
    focuser_config_schema = {}
    unit_config_focuser = ""
    unit_config_dump = ""

    controller = ControllerApi(site_name=current_site)
    config_response = asyncio.run(controller.get(f"config/get_unit/{current_site}/{unit_name}"))

    if config_response.succeeded and config_response.value:
        unit_config = config_response.value
        # Dump the whole unit config for debugging
        try:
            import pprint

            unit_config_dump = pprint.pformat(unit_config)
        except Exception:
            unit_config_dump = str(unit_config)

        # Try to extract focuser config robustly
        focuser_obj = None
        # If unit_config is a dict, try key lookup
        if isinstance(unit_config, dict):
            focuser_obj = unit_config.get("focuser", None)
        else:
            # Try attribute access
            focuser_obj = getattr(unit_config, "focuser", None)
            # If still None, try dict conversion
            if focuser_obj is None and hasattr(unit_config, "__dict__"):
                focuser_obj = unit_config.__dict__.get("focuser", None)

        unit_config_focuser = str(focuser_obj)
        if focuser_obj:
            if hasattr(focuser_obj, "model_dump"):
                focuser_config_values = focuser_obj.model_dump()
            elif hasattr(focuser_obj, "dict"):
                focuser_config_values = focuser_obj.dict()
            elif isinstance(focuser_obj, dict):
                focuser_config_values = focuser_obj
            else:
                # Last resort: try __dict__
                focuser_config_values = getattr(focuser_obj, "__dict__", {})
            focuser_config_schema = extract_field_metadata(FocuserConfig)

    logger.debug(f"{unit_info=}")
    logger.debug(f"{component_statuses=}")
    return render(
        request,
        "units/detail.html",
        {
            "unit_name": unit_name,
            "site": current_site,
            "building_name": building_name,
            "outlets": outlets,
            "unit_operational": unit_operational,
            "unit_info": unit_info,
            "component_statuses": component_statuses,
            "focuser_config_values": json.dumps(focuser_config_values),
            "focuser_config_schema": json.dumps(focuser_config_schema),
            "unit_config_focuser": unit_config_focuser,
            "unit_config_dump": unit_config_dump,
        },
    )


def _unit_lifecycle(request, unit_name: str, action: str):
    """Ask control to start up / shut down a unit. The GUI never talks to the unit itself;
    control decides whether it may (deployed, not in maintenance, idle for a shutdown)."""
    if not request.user.has_perm("auth.canUseControls"):
        return JsonResponse({"error": "Not authorized"}, status=403)

    current_site = request.session.get("selected_site", "wis")
    logger.info(f"{request.user} requests {action} of {current_site}:{unit_name}")

    response = asyncio.run(ControllerApi(site_name=current_site).put(f"unit/{current_site}/{unit_name}/{action}"))
    if not response.succeeded:
        errors = response.errors or [f"{action} failed"]
        logger.error(f"{action} of {current_site}:{unit_name} failed: {errors}")
        return JsonResponse({"error": "; ".join(errors)}, status=400)
    return JsonResponse({"ok": True})


@login_required
@require_http_methods(["POST"])
def startup_unit(request, unit_name):
    return _unit_lifecycle(request, unit_name, "startup")


@login_required
@require_http_methods(["POST"])
def shutdown_unit(request, unit_name):
    return _unit_lifecycle(request, unit_name, "shutdown")


@login_required
@require_http_methods(["POST"])
def toggle_outlet(request, unit_name, outlet_id):
    """
    Toggle power outlet state via ControllerApi
    Uses /unit/{unit_name}/power_switch/set_outlet/{outlet_id}/toggle endpoint
    """
    # Check if user has control permissions
    if not request.user.has_perm("auth.canUseControls"):
        return JsonResponse({"error": "Not authorized"}, status=403)

    # Get current site from session
    current_site = request.session.get("selected_site", "wis")

    # Toggle the outlet using controller endpoint
    # Returns the new state directly
    controller_api = ControllerApi(site_name=current_site)
    response = asyncio.run(controller_api.put(f"unit/{current_site}/{unit_name}/power_switch/set_outlet/{outlet_id}/toggle"))

    if not response.succeeded:
        return JsonResponse({"error": "Failed to toggle outlet"}, status=500)

    # response.value contains the new state (bool or None)
    new_state = "unknown" if response.value is None else "on" if response.value else "off"

    # Get power switch status to get outlet name
    power_response = asyncio.run(controller_api.get(f"unit/{current_site}/{unit_name}/power_switch/status"))

    if power_response.succeeded and power_response.value:
        power_switch_status = PowerSwitchStatus(**power_response.value)

        # Find the outlet that was toggled
        outlet = None
        for o in power_switch_status.outlets:
            if getattr(o, "id", o.name) == outlet_id:
                outlet = o
                break

        if outlet:
            is_computer = outlet.name is not None and outlet.name.lower() == "computer"
            user_can_control = request.user.has_perm("auth.canUseControls")

            # Return the complete outlet HTML for swap
            from django.http import HttpResponse
            from django.template.loader import render_to_string

            html = render_to_string(
                "units/components/outlet_button.html",
                {
                    "outlet": {
                        "id": outlet_id,
                        "name": outlet.name,
                        "status": new_state,
                        "can_control": user_can_control and not is_computer,
                        "is_computer": is_computer,
                    },
                    "unit_name": unit_name,
                },
            )

            return HttpResponse(html)

    return JsonResponse({"error": "Failed to get outlet info"}, status=500)


@login_required
@require_http_methods(["POST"])
def save_component_config(request, unit_name, component):
    """
    Save component configuration via ControllerApi
    """
    # Check if user has configuration permission
    if not request.user.has_perm("auth.canChangeConfiguration"):
        return JsonResponse({"error": "Not authorized"}, status=403)

    # Get current site from session
    current_site = request.session.get("selected_site", "wis")

    try:
        # Parse request body
        config_data = json.loads(request.body)

        # Get current unit config
        controller_api = ControllerApi(site_name=current_site)
        get_response = asyncio.run(controller_api.get(f"config/get_unit/{current_site}/{unit_name}"))

        if not get_response.succeeded:
            return JsonResponse({"error": "Failed to get current config"}, status=500)

        # Update the specific component config
        unit_config = get_response.value

        if (
            component == "focuser"
            and unit_config is not None
            and hasattr(unit_config, "focuser")
            and unit_config.focuser is not None
        ):
            # Validate with Pydantic
            from common.config.focuser import FocuserConfig

            updated_focuser = FocuserConfig(**config_data)
            unit_config.focuser = updated_focuser
        else:
            return JsonResponse({"error": f"Unknown component: {component}"}, status=400)

        # Save via ControllerApi
        save_response = asyncio.run(
            controller_api.put(f"config/set_unit/{current_site}/{unit_name}", json=unit_config.model_dump())
        )

        if save_response.succeeded:
            return JsonResponse({"success": True})
        else:
            return JsonResponse({"error": save_response.errors}, status=400)
    except Exception as e:
        return JsonResponse({"error": str(e)}, status=400)


# @login_required
# def controller_status_check(request):
#     """
#     Endpoint for polling controller status.
#     Returns basic health/status info for the controller.
#     """
#     # You can expand this with real health checks as needed
#     status = {
#         "controller": "online",
#         "message": "Controller is running",
#         "timestamp": str(datetime.datetime.utcnow()),
#     }
#     return JsonResponse(status)
