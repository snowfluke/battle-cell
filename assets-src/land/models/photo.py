"""Pictures of the near models with their colours and baked shade, to look at them without the game. One picture for each variant."""
import os

import bpy
import numpy as np
from mathutils import Vector


def take(meshes, folder):
    os.makedirs(folder, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    shading = scene.display.shading
    shading.light = "STUDIO"
    shading.color_type = "VERTEX"
    shading.show_cavity = True
    scene.display_settings.display_device = "sRGB"
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x = scene.render.resolution_y = 500
    scene.render.film_transparent = False
    world = bpy.data.worlds.new("w")
    world.color = (0.05, 0.03, 0.035)
    scene.world = world
    cam = bpy.data.cameras.new("c")
    cam.lens = 70
    eye = bpy.data.objects.new("c", cam)
    scene.collection.objects.link(eye)
    scene.camera = eye
    for name, m in meshes.items():
        if not name.endswith("_0") or name.startswith("rib"):
            continue
        for o in list(bpy.data.objects):
            if o.type == "MESH":
                bpy.data.objects.remove(o)
        me = bpy.data.meshes.new(name)
        # The game has y up, Blender z.
        me.from_pydata([(p[0], -p[2], p[1]) for p in m.v.tolist()], [], m.f.tolist())
        layer = me.color_attributes.new("c", "FLOAT_COLOR", "POINT")
        col = np.concatenate([m.col * m.shade[:, None], np.ones((m.n, 1))], axis=1)
        layer.data.foreach_set("color", col.astype(np.float32).reshape(-1))
        me.color_attributes.active_color = layer
        ob = bpy.data.objects.new(name, me)
        scene.collection.objects.link(ob)
        v = m.v
        lo, hi = v.min(axis=0), v.max(axis=0)
        lo[1] = max(lo[1], 0)
        if name.startswith("hair"):
            hi[1] = 60
        c = (lo + hi) / 2
        r = float(np.linalg.norm(hi - lo)) / 2
        target = Vector((c[0], -c[2], c[1]))
        d = Vector((0.45, -1.0, 0.55)).normalized()
        eye.location = target + d * r * 3.6
        eye.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
        cam.clip_end = r * 20
        scene.render.filepath = os.path.join(folder, name + ".png")
        bpy.ops.render.render(write_still=True)
