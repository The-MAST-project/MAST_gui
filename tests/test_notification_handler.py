"""A notification updates the sender's status in the real `MastCache`.

The cache's `lock` is a pydantic *instance* field, so it is reached through the singleton,
`MastCache().lock`; on the class it raises ``AttributeError: 'lock'``. A stand-in cache with a
class-level `lock` hides that, so these tests use the real one.
"""

import pytest

from common.models.statuses import BaseStatus, ControllerStatus, SitesStatus, SiteStatus
from common.notifications import NotificationInitiator, UiUpdateNotifications
from MAST_gui import notification_handler as handler
from MAST_gui.context_processors import MastCache


@pytest.fixture
def cache():
    c = MastCache()
    saved = c.sites_status
    site = SiteStatus(
        controller=ControllerStatus(detected=True),
        units={},
        spec=BaseStatus(detected=False, operational=False),
    )
    c.sites_status = SitesStatus(timestamp="t", sites={"ns": site})
    yield c
    c.sites_status = saved


def _note(type_: str, host: str) -> UiUpdateNotifications:
    return UiUpdateNotifications(initiator=NotificationInitiator(site="ns", type=type_, hostname=host), notifications=[])


def test_lock_is_reached_through_the_instance():
    with pytest.raises(AttributeError):
        MastCache.lock  # noqa: B018
    with MastCache().lock:
        pass


def test_notification_marks_a_placeholder_spec_detected(cache):
    # a placeholder is what control makes up for a machine it cannot reach
    handler.update_cache_from_update_request(_note("spec", "mast-ns-spec"))
    assert cache.sites_status.sites["ns"].spec.detected is True
