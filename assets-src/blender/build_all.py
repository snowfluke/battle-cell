import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
OUT = os.path.join(HERE, "..", "..", "public", "models")

import kit  # noqa: E402

only = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else ["props", "items", "host", "germs", "cells"]
for name in only:
    module = __import__(name)
    kit.reset()
    kit.export(os.path.join(OUT, f"{name}.glb"), module.build())
