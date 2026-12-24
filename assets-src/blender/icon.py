"""App icon: the virus, close up. Blender -b -P icon.py -- germs.glb out.png"""
import sys

import bpy
from mathutils import Vector

src, out = sys.argv[sys.argv.index("--") + 1 :]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
s = bpy.context.scene
for o in list(s.objects):
    if o.type == "MESH" and o.name != "virus":
        o.hide_render = True
v = s.objects["virus"]
attr = v.data.color_attributes[0]
tint = (0.27, 0.68, 0.025)
for d in attr.data:
    r, g, b, a = d.color
    if max(abs(r - g), abs(g - b)) < 0.02:
        d.color = (r * tint[0], g * tint[1], b * tint[2], a)
mat = bpy.data.materials.new("icon")
mat.use_nodes = True
nt = mat.node_tree
bsdf = nt.nodes["Principled BSDF"]
col = nt.nodes.new("ShaderNodeVertexColor")
col.layer_name = attr.name
nt.links.new(col.outputs[0], bsdf.inputs["Base Color"])
bsdf.inputs["Roughness"].default_value = 0.42
v.data.materials.clear()
v.data.materials.append(mat)
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
s.collection.objects.link(cam)
cam.data.lens = 60
target = Vector((0, 0.1, 1.0))
cam.location = target + Vector((0.5, 3.0, 0.25))
cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
s.camera = cam
for loc, power, c in (((2, 3, 4), 230, (1, 0.96, 0.9)), ((-3, 2, 1), 120, (1, 0.75, 0.9)), ((0, -3, 3), 160, (0.8, 0.7, 1))):
    l = bpy.data.objects.new("l", bpy.data.lights.new("l", "AREA"))
    l.data.energy, l.data.color, l.data.size = power, c, 2
    l.location = loc
    l.rotation_euler = (target - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    s.collection.objects.link(l)
s.world = bpy.data.worlds.new("w")
s.world.use_nodes = True
s.world.node_tree.nodes["Background"].inputs[0].default_value = (0.9, 0.42, 0.6, 1)
s.render.engine = "CYCLES"
s.cycles.samples = 40
s.cycles.use_denoising = True
s.render.resolution_x = s.render.resolution_y = 512
s.view_settings.view_transform = "Standard"
s.render.filepath = out
bpy.ops.render.render(write_still=True)
