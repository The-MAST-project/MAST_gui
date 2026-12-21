"""A notification updates the sender's status in the real `MastCache`.

The cache's `lock` is a pydantic *instance* field, so it is reached through the singleton,
`MastCache().lock`; on the class it raises ``AttributeError: 'lock'``. A stand-in cache with a
class-level `lock` hides that, so these tests use the real one.
"""

import pytest

from common.models.statuses import (
    BaseStatus,
    ControllerStatus,
    DeepspecStatus,
    GreateyesStatus,
    SitesStatus,
    SiteStatus,
    SpecStatus,
    WheelStatus,
)
from common.notifications import NotificationInitiator, UiCacheNotification, UiUpdateNotification, UiUpdateNotifications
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


def _activities(host: str, path: list[str], value: list[str]) -> UiUpdateNotifications:
    """What `Notifier.ui_notification` builds for a spec component: `[site, host, *path]`."""
    message = UiUpdateNotification(cache=UiCacheNotification(path=["ns", host, *path], value=value))
    return UiUpdateNotifications(
        initiator=NotificationInitiator(site="ns", type="spec", hostname=host),
        notifications=[message],
    )


@pytest.fixture
def spec(cache):
    """The real spec status in the cache, as control returns it when the spec is reachable."""
    status = SpecStatus(
        detected=True,
        deepspec=DeepspecStatus(cameras={"blue": GreateyesStatus(), "red": GreateyesStatus()}),
        wheels={"ThAr": WheelStatus(), "qTh": WheelStatus()},
    )
    cache.sites_status.sites["ns"].spec = status
    return status


def test_a_notification_reaches_a_member_of_a_dict(cache, spec):
    path = ["deepspec", "cameras", "blue", "activities_verbal"]
    assert handler.update_cache_from_update_request(_activities("mast-ns-spec", path, ["CoolingDown"])) is True
    assert spec.deepspec.cameras["blue"].activities_verbal == ["CoolingDown"]
    assert spec.deepspec.cameras["red"].activities_verbal is None


def test_a_notification_reaches_a_wheel_by_its_name(cache, spec):
    path = ["wheels", "qTh", "activities_verbal"]
    assert handler.update_cache_from_update_request(_activities("mast-ns-spec", path, ["Moving"])) is True
    assert spec.wheels["qTh"].activities_verbal == ["Moving"]
    assert spec.wheels["ThAr"].activities_verbal is None


def test_a_notification_reaches_the_specs_own_activities(cache, spec):
    assert (
        handler.update_cache_from_update_request(_activities("mast-ns-spec", ["activities_verbal"], ["StartingUp"])) is True
    )
    assert spec.activities_verbal == ["StartingUp"]


def test_a_key_the_dict_does_not_have_is_refused(cache, spec):
    path = ["deepspec", "cameras", "green", "activities_verbal"]
    assert handler.update_cache_from_update_request(_activities("mast-ns-spec", path, ["CoolingDown"])) is False
