"""ASGI config for MAST_gui project.

This is what the `mast-gui` service runs under uvicorn (`uvicorn MAST_gui.asgi:application`). It does
what `MAST_gui/wsgi.py` does for the runserver / WSGI path, which uvicorn does not give for free:

- the URL prefix nginx serves the GUI under (`X-Proxy-Base: /mast-dash/`) becomes the request's script
  name, so `{% url %}`, redirects and `request.path` carry it -- see `detect_script_name`;
- `/static/` is served from the app, because nginx proxies it here rather than reading the files
  (runserver did that implicitly; a bare ASGI app does not).
"""

import os

from channels.routing import ProtocolTypeRouter
from django.contrib.staticfiles.handlers import ASGIStaticFilesHandler
from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "MAST_gui.settings")


def detect_script_name(scope) -> str:
    """The prefix this request is served under: nginx's X-Proxy-Base, else the server's root_path, else
    the MAST_SCRIPT_NAME environment variable, else none. Same order as `MAST_gui.wsgi`."""
    for name, value in scope.get("headers", []):
        if name == b"x-proxy-base" and value:
            prefix = value.decode("latin-1")
            return ("/" + prefix.lstrip("/")).rstrip("/")
    if scope.get("root_path"):
        return scope["root_path"].rstrip("/")
    env = os.environ.get("MAST_SCRIPT_NAME", "")
    return ("/" + env.lstrip("/")).rstrip("/") if env else ""


class ScriptNameDetectingASGI:
    """Sets each HTTP request's `root_path` (Django's script name) from `detect_script_name`."""

    def __init__(self, application):
        self.application = application

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            scope = {**scope, "root_path": detect_script_name(scope)}
        return await self.application(scope, receive, send)


application = ScriptNameDetectingASGI(
    ASGIStaticFilesHandler(
        ProtocolTypeRouter(
            {
                "http": get_asgi_application(),
                # WebSocket routing will be added here
            }
        )
    )
)
