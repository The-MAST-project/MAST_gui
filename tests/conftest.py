import os
import sys
from pathlib import Path

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "MAST_gui.settings")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import django

django.setup()
