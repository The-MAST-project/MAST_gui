"""Units URL patterns."""

from django.urls import path

from . import views

app_name = "units"

urlpatterns = [
    path("", views.units_list, name="site_dashboard"),
    path("enclosures/state/", views.enclosure_states, name="enclosure_states"),  # before <unit_name>
    path("<str:unit_name>/", views.unit_detail, name="detail"),
    path("<str:unit_name>/startup/", views.startup_unit, name="startup"),
    path("<str:unit_name>/shutdown/", views.shutdown_unit, name="shutdown"),
    path("<str:unit_name>/toggle/<str:outlet_id>/", views.toggle_outlet, name="toggle_outlet"),
    path("<str:unit_name>/config/<str:component>/save/", views.save_component_config, name="save_component_config"),
]
