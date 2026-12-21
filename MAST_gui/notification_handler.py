from pydantic import BaseModel

from common.mast_logging import get_logger
from common.models.statuses import BaseStatus, BasicUnitStatus
from common.notifications import NotificationCardType, NotificationInitiator, UiUpdateNotifications

from .context_processors import MastCache

logger = get_logger(__name__)

# What control makes up for a machine it cannot communicate with: a bare `BaseStatus` (the spec, the
# controller) or a `BasicUnitStatus` (a unit). Every status class is an *instance* of `BaseStatus`, so
# telling these from a full status takes the exact type.
PLACEHOLDER_STATUSES = (BaseStatus, BasicUnitStatus)


def _path_below_initiator(initiator, path: list[str]) -> list[str] | None:
    """The part of a notification's cache path that is inside the sender's own status.

    `Notifier.ui_notification` spells it `[site, "unit", hostname, ...]` for a unit and
    `[site, hostname, ...]` for the spec and the controller; the cache entry for that machine has
    already been found from the initiator, so only what follows is a path into it. None when the path
    does not start with the initiator's own.
    """
    prefix = [initiator.site, *(["unit"] if initiator.type == "unit" else []), initiator.hostname]
    if path[: len(prefix)] != prefix:
        return None
    return path[len(prefix) :]


def update_cache_from_update_request(update_notifications: UiUpdateNotifications):
    """
    Update in-memory cache from notification update request
    """

    # Get SitesStatus object
    # sites_status = _MAST_CACHE.get('status')
    sites_status = MastCache().sites_status
    if not sites_status or not hasattr(sites_status, "sites"):
        logger.warning("Cache status not initialized")
        return False

    # Do we have a cache entry for the update_notifications.initiator.site?
    if update_notifications.initiator.site not in sites_status.sites:
        logger.warning(f"Site {update_notifications.initiator.site} not found in cache")
        return False
    site_key = update_notifications.initiator.site
    if site_key not in sites_status.sites:
        logger.warning(f"Site {site_key} not found in cache")
        return False

    site_status = sites_status.sites[site_key]
    match update_notifications.initiator.type:
        case "unit":
            type_key = "units"
        case "controller" | "spec":
            type_key = update_notifications.initiator.type
        case _:
            logger.warning(f"Unknown initiator type: {update_notifications.initiator.type}")
            return False

    type_value = getattr(site_status, type_key, None)
    if type_value is None:
        logger.warning(f"Type {type_key} not found in site status")
        return False

    host_key = update_notifications.initiator.hostname
    if type_key == "units":
        if host_key not in type_value:
            logger.warning(f"Host {host_key} not found in units")
            return False
        target = type_value[host_key]
    else:
        target = type_value

    # A notification can only come from a machine that is running, so whatever the cache last
    # heard of it, it is detected now. The cache learns the rest (operational, components) at its
    # next refresh; until then a unit that was down when the status was fetched would be shown as
    # "Not Detected" for up to a refresh period (MastCache.TTL). `last_refresh` is deliberately
    # left alone: bumping it would postpone that refresh.
    if target.detected is not True:
        with MastCache().lock:
            target.detected = True
        logger.info(f"Cache updated: {type_key} {host_key or ''} detected = True (it sent a notification)")

    if type(target) in PLACEHOLDER_STATUSES:
        # What control makes up for a machine it cannot reach: it has no components to update.
        # The next refresh replaces it with the real status.
        logger.debug(f"Target for {type_key} {host_key} is a placeholder ({type(target).__name__}), nothing to update")
        return False

    updated = False
    for update_message in update_notifications.notifications:
        logger.debug(f"Update message: {update_message}")

        if not update_message.cache:
            logger.warning("No cache info in update message")
            continue

        if update_message.cache.path is None:
            continue

        try:
            dict_path = _path_below_initiator(update_notifications.initiator, update_message.cache.path)
            if not dict_path:
                logger.warning(
                    f"Cache path {update_message.cache.path} does not start with the initiator's own "
                    f"({update_notifications.initiator.site}/{host_key}), ignored"
                )
                continue
            value = update_message.cache.value

            # Walk dict_path to the leaf (all attributes in Pydantic models), from the status of the
            # machine that sent it, afresh for each notification.
            node = target
            for key in dict_path[:-1]:
                # `deepspec.cameras` and `wheels` are dicts, their members found by key
                if isinstance(node, dict):
                    if key not in node:
                        logger.warning(f"Key {key} not found in {sorted(node)}")
                        break
                    node = node[key]
                    continue
                if not hasattr(node, key):
                    logger.warning(f"Attribute {key} not found on {type(node).__name__}")
                    break
                node = getattr(node, key)
                if node is None:
                    logger.warning(f"Path element {key} is None")
                    break
            else:
                # Set final value (always attribute in Pydantic models)
                final_key = dict_path[-1]
                if not hasattr(node, final_key):
                    logger.warning(f"Final attribute {final_key} not found on {type(node).__name__}")
                    continue

                # `last_refresh` is not bumped: one field is not a refreshed cache, and bumping it
                # would postpone the refresh that brings in the rest.
                with MastCache().lock:
                    setattr(node, final_key, value)

                logger.info(f"Cache updated: {'.'.join(map(str, dict_path))} = {value}")
                updated = True

        except Exception as e:
            logger.error(f"Cache update error: {e}", exc_info=True)

    return updated


class CardSSEMessage(BaseModel):
    """
    Allows initiator to request a card notification be displayed in the UI
    """

    type: NotificationCardType = "info"  # 'info'|'error'|'warning'|'start'|'end'
    message: str | None = None
    details: list[str] = []
    duration: str | None = None  # For 'end' type cards
    component: str | None = None
    data: dict | None = None  # Machine-readable payload (e.g. motion target)


def card_sses_from_update_request(update_request: UiUpdateNotifications) -> list[CardSSEMessage] | None:
    """
    Generate toast card data from notification

    Returns list of CardSSEMessage dicts
    """
    card_sse_messages = []  # Change: create a list

    for notification in update_request.notifications:
        if not notification.card:
            continue  # No card in this message

        try:
            card_sse_message = CardSSEMessage(
                type=notification.card.type,
                message=notification.card.message,
                details=notification.card.details or [],
                duration=notification.card.duration,
                component=notification.card.component,
                data=notification.card.data,
            )

            card_sse_messages.append(card_sse_message.model_dump())  # Change: append to list

        except Exception as e:
            logger.error(f"Error generating toast card: {e}", exc_info=True)
            continue  # Change: continue to next message instead of return

    return card_sse_messages if card_sse_messages else None  # Change: return list or None


class DomSSEMessage(BaseModel):
    id: str
    text: str | None = None
    html: str | None = None


def dom_sses_from_update_request(update_request: UiUpdateNotifications) -> list[DomSSEMessage] | None:
    """
    Generate DOM update messages from notification
    """
    dom_sse_messages = []

    for notification in update_request.notifications:
        if not notification.dom:
            continue  # No DOM update in this message

        dom_update_message = notification.dom

        try:
            id = dom_update_message.id
            match dom_update_message.render_as:
                case "text":
                    dom_sse_message = DomSSEMessage(
                        id=id,
                        text=str(notification.cache.value) if notification.cache else "",
                    )
                case "badge":
                    html = ""
                    if notification.cache is not None and isinstance(notification.cache.value, list):
                        values = notification.cache.value
                        for value in values:
                            html += f'<span class="badge bg-primary me-1">{value!s}</span>'

                    dom_sse_message = DomSSEMessage(
                        id=id,
                        html=html if len(html) > 0 else '<span class="badge bg-secondary me-1">Idle</span>',
                    )
                case _:
                    logger.warning(f"Unknown DOM render_as: '{dom_update_message.render_as}'")
                    continue

            dom_sse_messages.append(dom_sse_message.model_dump())

        except Exception as e:
            logger.error(f"Error generating DOM update message: {e}", exc_info=True)
            return None

    return dom_sse_messages if dom_sse_messages else None


class UpdateSSEMessage(BaseModel):
    initiator: NotificationInitiator | None = None
    cards: list[CardSSEMessage] | None = None
    doms: list[DomSSEMessage] | None = None


def update_sse_message_from_update_request(update_request: UiUpdateNotifications) -> UpdateSSEMessage | None:
    """
    Generate SSE message from notification update request
    """
    try:
        update_sse_message = UpdateSSEMessage(
            initiator=update_request.initiator,
            cards=card_sses_from_update_request(update_request),
            doms=dom_sses_from_update_request(update_request),
        )
        if len(update_sse_message.cards or []) == 0 and len(update_sse_message.doms or []) == 0:
            return None

        return update_sse_message

    except Exception as e:
        logger.error(f"Error generating SSE message from update request: {e}", exc_info=True)
        return None


def broadcast_activity_indicators_update():
    """
    Broadcast activity indicator updates for all sites after cache refresh.
    Called after periodic cache refresh in apps.py.
    """
    # from .context_processors import _MAST_CACHE
    from .sse_manager import sse_manager

    # sites_status = _MAST_CACHE.get('status')
    sites_status = MastCache().sites_status
    if not sites_status or not hasattr(sites_status, "sites"):
        logger.warning("No status in cache, skipping activity indicators broadcast")
        return

    for site_name, site_status in sites_status.sites.items():
        # Build update message with all component activities for this site
        activities_update = {"type": "activity_indicators_refresh", "site": site_name, "components": {}}

        # Add controller activities
        if hasattr(site_status, "controller") and site_status.controller:
            activities_update["components"]["controller"] = getattr(site_status.controller, "activities_verbal", [])

        # Add spec activities
        if hasattr(site_status, "spec") and site_status.spec:
            activities_update["components"]["spec"] = getattr(site_status.spec, "activities_verbal", [])

        # Add unit activities
        if hasattr(site_status, "units") and site_status.units:
            for unit_name, unit_status in site_status.units.items():
                activities_update["components"][unit_name] = getattr(unit_status, "activities_verbal", [])

        # Broadcast to all connected clients
        sse_manager.broadcast("activity_refresh", activities_update)
        logger.debug(f"Broadcast activity refresh for site {site_name}: {len(activities_update['components'])} components")
