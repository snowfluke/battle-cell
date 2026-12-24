"""Contact sheet for checking models by eye:
Blender -b -P sheet.py -- models.glb out.png [name name ...]"""
import math
import sys

import bpy
from mathutils import Vector

src, out, *names = sys.argv[sys.argv.index("--") + 1 :]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
obs = [o for o in bpy.context.scene.objects if o.type == "MESH" and (not names or o.name in names) and not o.name.startswith("Icosphere")]
cols = math.ceil(math.sqrt(len(obs) * 1.6))
for i, o in enumerate(obs):
    top = o.parent or o
    dims = max(o.dimensions)
    k = 2.0 / dims
    top.scale = top.scale * k
    bpy.context.view_layer.update()
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    mid = sum(pts, Vector()) / 8
    top.location += Vector((i % cols * 2.5, 0, -(i // cols) * 2.5)) - mid
for o in list(bpy.context.scene.objects):
    if o.type == "MESH" and o not in obs:
        o.hide_render = True
rows = math.ceil(len(obs) / cols)
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
bpy.context.scene.collection.objects.link(cam)
cam.data.type = "ORTHO"
cam.data.ortho_scale = max(cols, rows * 1.6) * 2.5
centre = Vector(((cols - 1) * 1.25, 0, -(rows - 1) * 1.25))
view = Vector((-0.45, 1.0, 0.5)).normalized()
cam.location = centre + view * 60
cam.rotation_euler = (-view).to_track_quat("-Z", "Y").to_euler()
s = bpy.context.scene
s.camera = cam
s.render.engine = "BLENDER_WORKBENCH"
s.display.shading.light = "STUDIO"
s.display.shading.color_type = "VERTEX"
s.display.shading.show_specular_highlight = False
s.render.resolution_x, s.render.resolution_y = 1600, 1000
s.view_settings.view_transform = "Standard"
s.world = bpy.data.worlds.new("w")
s.render.filepath = out
bpy.ops.render.render(write_still=True)
print("ORDER", [o.name for o in obs])
