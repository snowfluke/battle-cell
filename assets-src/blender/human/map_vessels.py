# assets-src/blender/human/vessels.json -> client/ui/vessels.ts (front view only, x and y in metres).
import json, sys
src, out = sys.argv[1:3]
d = json.load(open(src))
r = lambda v: f"{round(v, 3):g}"
flat = lambda pts: "[" + ",".join(f"{r(p[0])},{r(p[1])}" for p in pts) + "]"
V = {v["name"]: v["points"] for v in d["arteries"] + d["veins"]}
# The source has no spleen. It sits high under the left ribs, opposite the liver.
spleen = [0.088, 1.185]
V["splenic_artery"] = [V["aorta"][10], [0.05, 1.19], spleen]
V["splenic_vein"] = [spleen, [0.04, 1.162], [-0.0175, 1.172]]
veins = {v["name"] for v in d["veins"]} | {"splenic_vein"}

def at(name, x, y):
    """Index of the point of a vessel nearest to x, y."""
    p = V[name]
    return min(range(len(p)), key=lambda i: (p[i][0] - x) ** 2 + (p[i][1] - y) ** 2)

A = V["aorta"]
arch = A[4]
carotid = V["carotid_L"][:4]
arm = V["subclavian_L"][:5]
ivc = V["inferior_vena_cava"]
svc = V["superior_vena_cava"]
bv = V["brachiocephalic_vein_L"]
# The loop of shared/world.ts, as a walk over real vessels. The fractions are where the openings sit on the
# game's trunk tube (assets-src/world/trunk.ts): out on the artery side, back again on the vein side.
loop = [
    (0.000, [A[0]]),
    (0.054, A[:3]),                                                   # lungs rejoin
    (0.118, A[2:5] + carotid),                                        # brain
    (0.196, carotid[::-1] + arm),                                     # arm
    (0.273, arm[::-1] + A[4:10]),                                     # liver
    (0.349, A[9:11]),                                                 # spleen
    (0.500, A[10:] + V["iliac_L"] + V["femoral_L"][1:]),              # legs
    (0.648, V["femoral_vein_L"] + V["iliac_vein_L"][1:] + ivc[1:4]),  # spleen again
    (0.725, ivc[3:5]),                                                # liver again
    (0.801, ivc[4:] + svc[::-1][1:] + bv[::-1][1:] + V["subclavian_vein_L"][::-1][1:3]),  # arm again
    (0.879, V["subclavian_vein_L"][::-1][:3][::-1] + V["jugular_L"][::-1][:4]),            # brain again
    (0.939, V["jugular_L"][::-1][:4][::-1] + bv[1:] + svc[1:]),       # to the lungs
    (0.970, V["pulmonary_artery_L"]),
    (1.000, V["pulmonary_vein_L"]),
]
organs = {k: d["organs"][k] for k in ("skin", "brain", "liver", "lungs")}
organs["spleen"] = spleen
lines = []
lines.append("/**")
lines.append(" * The large vessels of the figure in public/ui/body.webp, seen from the front, in metres.")
lines.append(" * Generated from assets-src/blender/human/vessels.json; the spleen's two vessels are added here.")
lines.append(" * x grows towards the character's left, which is the viewer's right. y is height above the floor.")
lines.append(" */")
lines.append('import type { OrganId } from "../../shared/world.ts";')
lines.append("")
lines.append("/** What the picture covers. Must match the render window of the figure. */")
lines.append("export const FIGURE = { x0: -0.5, x1: 0.5, y0: -0.02, y1: 1.8, src: \"/ui/body.webp\" } as const;")
lines.append(f"export const HEART: readonly [number, number] = [{r(d['heart'][0])}, {r(d['heart'][1])}];")
lines.append("export const ORGAN_AT: Record<OrganId, readonly [number, number]> = {")
for k, v in organs.items():
    lines.append(f"  {k}: [{r(v[0])}, {r(v[1])}],")
lines.append("};")
lines.append("/** The second lung. */")
lines.append(f"export const LUNG_LEFT: readonly [number, number] = [{r(d['lungs_both'][1][0])}, {r(d['lungs_both'][1][1])}];")
lines.append("/** x, y repeated. */")
for label, pick in (("ARTERIES", lambda n: n not in veins), ("VEINS", lambda n: n in veins)):
    lines.append(f"export const {label}: readonly (readonly number[])[] = [")
    for n, p in V.items():
        if pick(n):
            lines.append(f"  {flat(p)}, // {n}")
    lines.append("];")
lines.append("/** MapSpot.loop to a place on the figure: each stretch ends at `to` of the way round and starts where the one before ends. */")
lines.append("export const LOOP: readonly { to: number; pts: readonly number[] }[] = [")
for to, pts in loop:
    lines.append(f"  {{ to: {to:g}, pts: {flat(pts)} }},")
lines.append("];")
open(out, "w").write("\n".join(lines) + "\n")
print("ok", len(V), "vessels")
