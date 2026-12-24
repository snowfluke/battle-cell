"""Writes public/models/germs.glb and items.glb.
Blender -b --factory-startup -P assets-src/blender/build_all.py [-- germs items]"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
OUT = os.path.join(HERE, "..", "..", "public", "models")

import shapes  # noqa: E402

only = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else ["germs", "items"]
for name in only:
    shapes.export(os.path.join(OUT, f"{name}.glb"), __import__(name).build())
