# Renders public/models/figure.glb as a front-view glass figure for the body map.
import bpy, sys, math
from mathutils import Vector

glb, out = sys.argv[sys.argv.index("--") + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
pts = [o.matrix_world @ v.co for o in meshes for v in o.data.vertices]
lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
print("BOUNDS", tuple(round(c, 3) for c in lo), tuple(round(c, 3) for c in hi))

# The picture covers exactly this window in metres; client/ui/vessels.ts uses the same numbers.
X0, X1, Y0, Y1 = -0.5, 0.5, -0.02, 1.80
H = 1000
W = round(H * (X1 - X0) / (Y1 - Y0))
print("SIZE", W, H)

mat = bpy.data.materials.new("glass")
mat.use_nodes = True
nt = mat.node_tree
nt.nodes.clear()
N = nt.nodes.new
out_n = N("ShaderNodeOutputMaterial")
lw = N("ShaderNodeLayerWeight")
lw.inputs["Blend"].default_value = 0.5
geo = N("ShaderNodeNewGeometry")

def ramp(stops):
    r = N("ShaderNodeValToRGB")
    els = r.color_ramp.elements
    els[0].position, els[0].color = stops[0]
    els[1].position, els[1].color = stops[-1]
    for pos, col in stops[1:-1]:
        e = els.new(pos); e.color = col
    nt.links.new(lw.outputs["Facing"], r.inputs["Fac"])
    return r

def lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [((v / 12.92) if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4) for v in c] + [1]

col = ramp([(0.0, lin("#8a66a6")), (0.55, lin("#ac8cc6")), (0.8, lin("#dcc8f0")), (1.0, lin("#f4ecff"))])
g = lambda v: (v, v, v, 1)
alpha = ramp([(0.0, g(0.2)), (0.35, g(0.25)), (0.6, g(0.42)), (0.8, g(0.82)), (1.0, g(1.0))])
# Only the near side of the skin is drawn, so the far side does not double the glow.
front = N("ShaderNodeMath"); front.operation = "SUBTRACT"; front.inputs[0].default_value = 1
nt.links.new(geo.outputs["Backfacing"], front.inputs[1])
fac = N("ShaderNodeMath"); fac.operation = "MULTIPLY"
# Lips and eyelids turn away from the camera and would be rim-lit like the outline: keep the face quiet.
calm = N("ShaderNodeAttribute"); calm.attribute_name = "calm"
quiet = N("ShaderNodeMix"); quiet.data_type = "FLOAT"
nt.links.new(calm.outputs["Fac"], quiet.inputs["Factor"])
nt.links.new(alpha.outputs["Color"], quiet.inputs["A"])
quiet.inputs["B"].default_value = 0.22
nt.links.new(quiet.outputs["Result"], fac.inputs[0])
# Only the first surface along each ray, so the inside of the mouth and eye sockets never shows through.
path = N("ShaderNodeLightPath")
first = N("ShaderNodeMath"); first.operation = "LESS_THAN"; first.inputs[1].default_value = 0.5
nt.links.new(path.outputs["Transparent Depth"], first.inputs[0])
both = N("ShaderNodeMath"); both.operation = "MULTIPLY"
nt.links.new(front.outputs[0], both.inputs[0])
nt.links.new(first.outputs[0], both.inputs[1])
nt.links.new(both.outputs[0], fac.inputs[1])
em = N("ShaderNodeEmission")
nt.links.new(col.outputs["Color"], em.inputs["Color"])
tr = N("ShaderNodeBsdfTransparent")
mix = N("ShaderNodeMixShader")
nt.links.new(fac.outputs[0], mix.inputs["Fac"])
nt.links.new(tr.outputs[0], mix.inputs[1])
nt.links.new(em.outputs[0], mix.inputs[2])
nt.links.new(mix.outputs[0], out_n.inputs["Surface"])
top = [o.matrix_world @ v.co for o in meshes for v in o.data.vertices if (o.matrix_world @ v.co).z > 1.55]
head_x = sum(p.x for p in top) / len(top)

# A map figure needs no face: lips and eyelids read as a gaping mouth at this size.
import bmesh
for o in meshes:
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0002)
    face = [v for v in bm.verts if 1.47 < (o.matrix_world @ v.co).z < 1.69 and (o.matrix_world @ v.co).y < -0.015]
    for _ in range(8):
        bmesh.ops.smooth_vert(bm, verts=face, factor=0.6, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bm.to_mesh(o.data); bm.free()
for o in meshes:
    o.data.materials.clear()
    o.data.materials.append(mat)
    for p in o.data.polygons:
        p.use_smooth = True
    m = o.modifiers.new("smooth", "SUBSURF")
    m.levels = m.render_levels = 2

for o in meshes:
    att = o.data.attributes.new("calm", "FLOAT", "POINT")
    for v in o.data.vertices:
        w = o.matrix_world @ v.co
        side = max(0.0, min(1.0, (0.066 - abs(w.x - head_x)) / 0.022))
        high = max(0.0, min(1.0, min(w.z - 1.485, 1.69 - w.z) / 0.02))
        att.data[v.index].value = side * high if w.y < -0.03 else 0.0

sc = bpy.context.scene
cam = bpy.data.cameras.new("c")
cam.type = "ORTHO"
cam.ortho_scale = Y1 - Y0
co = bpy.data.objects.new("c", cam)
sc.collection.objects.link(co)
# glTF faces +Z, which is -Y here, so the camera stands at -Y and the character's left is on the right.
co.location = ((X0 + X1) / 2, -5, (Y0 + Y1) / 2)
co.rotation_euler = (math.pi / 2, 0, 0)
sc.camera = co
sc.render.engine = "CYCLES"
sc.cycles.samples = 48
sc.cycles.use_denoising = False
sc.cycles.transparent_max_bounces = 32
sc.cycles.filter_width = 1.2
sc.render.film_transparent = True
sc.render.resolution_x, sc.render.resolution_y = W, H
sc.view_settings.view_transform = "Standard"
sc.render.image_settings.file_format = "WEBP" if out.endswith(".webp") else "PNG"
sc.render.image_settings.color_mode = "RGBA"
sc.render.image_settings.quality = 82
sc.render.filepath = out
bpy.ops.render.render(write_still=True)
print("DONE", out)
