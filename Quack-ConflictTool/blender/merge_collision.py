# Merges two collision files that share a name. Run by merge-collision.js:
#   blender --background --python merge_collision.py -- <winner.ybn> <loser.ybn> <out folder> [original.ybn]
# The winner's triangles stay, the loser's extra ones are added. With the original game file, what
# either map cut out of it stays cut out. Needs Blender 5 with the Sollumz extension.
import bpy, bmesh, dataclasses, json, os, sys
from mathutils import Vector
from mathutils.kdtree import KDTree

TOLERANCE = 0.05  # metres: large files store corners to a few cm. Pairing is one to one, closest first

winner, loser, out = sys.argv[sys.argv.index('--') + 1:][:3]
original = (sys.argv[sys.argv.index('--') + 4:] or [None])[0]

here = os.path.dirname(os.path.abspath(__file__))
exec(open(os.path.join(here, 'sollumz_setup.py')).read())


def shapes(root):
    return [o for o in root.children_recursive if o.sollum_type and o.sollum_type.startswith('sollumz_bound')
            and o.sollum_type not in (TRIANGLES, 'sollumz_bound_geometrybvh', 'sollumz_bound_geometry', 'sollumz_bound_composite')]


def meshes(root):
    return [o for o in root.children_recursive if o.type == 'MESH' and o.sollum_type == TRIANGLES]


# every triangle and shape of a file: (object, face index or None, kind, corners in world space)
def items(root):
    found = []
    for o in meshes(root):
        verts = [o.matrix_world @ v.co for v in o.data.vertices]
        found.extend((o, p.index, 'triangle', [verts[v] for v in p.vertices]) for p in o.data.polygons)
    for o in shapes(root):
        corners = [o.matrix_world @ Vector(c) for c in o.bound_box] if o.type == 'MESH' else [o.matrix_world.translation.copy()]
        found.append((o, None, o.sollum_type, corners))
    return found


def centre(corners):
    return sum(corners, Vector()) / len(corners)


# the same corners in the same facing order (a double-sided wall is two triangles). A box or a cylinder
# is a solid: one trip through Blender can list its corners in another order
def same(a, b, solid=False):
    n = len(a)
    if solid:
        # both ways: all corners of a thin box are also near corners of a thicker one
        return n == len(b) and all(any((p - q).length <= TOLERANCE for q in ys) for xs, ys in ((a, b), (b, a)) for p in xs)
    return n == len(b) and any(all((a[i] - b[(i + r) % n]).length <= TOLERANCE for i in range(n)) for r in range(n))


# indices of `xs` that have their own partner in `ys`: one each, closest first
def paired(xs, ys):
    if not ys:
        return set()
    tree = KDTree(len(ys))
    for i, y in enumerate(ys):
        tree.insert(centre(y[3]), i)
    tree.balance()
    pairs = []
    for i, x in enumerate(xs):
        for _, j, d in tree.find_range(centre(x[3]), TOLERANCE):
            if x[2] == ys[j][2] and same(x[3], ys[j][3], x[1] is None):
                pairs.append((d, i, j))
    done, used = set(), set()
    for _, i, j in sorted(pairs):
        if i not in done and j not in used:
            done.add(i)
            used.add(j)
    return done


def unpaired(xs, ys):
    done = paired(xs, ys)
    return [x for i, x in enumerate(xs) if i not in done]


def strip(gone):
    faces = {}
    for o, face, _, _ in gone:
        if face is None:
            bpy.data.objects.remove(o)
        else:
            faces.setdefault(o, set()).add(face)
    for o, indices in faces.items():
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[bm.faces[i] for i in indices], context='FACES')
        bm.to_mesh(o.data)
        bm.free()
        if not o.data.polygons:
            bpy.data.objects.remove(o)


def count(root):
    return sum(len(o.data.polygons) for o in meshes(root)) + len(shapes(root))


a, b = load(winner), load(loser)
base = items(load(original)) if original else []
in_a, in_b = items(a), items(b)
# how much of each file came through, for the caller to compare with what the file holds: polygons of
# geometry only, since a shape placed straight in the composite is not counted there
def polygons(xs):
    return sum(1 for o, face, _, _ in xs if face is not None or
               (o.parent and o.parent.sollum_type in ('sollumz_bound_geometry', 'sollumz_bound_geometrybvh')))


read = [polygons(x) for x in ([in_a, in_b, base] if original else [in_a, in_b])]

# what each side added, and what the loser cut from the original, worked out before anything is removed
extra = unpaired(in_b, in_a)
extra = unpaired(extra, unpaired(base, in_a))  # in the original but not in the winner: the winner cut it
dropped = unpaired(base, in_b)
kept_b = {(x[0], x[1]) for x in extra}
gone_b = [x for x in in_b if (x[0], x[1]) not in kept_b]
# first set aside what the loser still has of the original: a cut triangle must not take its near twin
free = unpaired(in_a, [base[i] for i in paired(base, in_b)])
hit = paired(free, dropped)
gone_a = [x for i, x in enumerate(free) if i in hit]

cut = len(gone_a)
strip(gone_a)
strip(gone_b)
# a geometry whose last triangle was cut is left as an empty shell, which Sollumz refuses to export
for o in [o for o in a.children_recursive if o.sollum_type in ('sollumz_bound_geometry', 'sollumz_bound_geometrybvh')]:
    if not o.children:
        bpy.data.objects.remove(o)
added = count(b)
# whole children move over, so each keeps its own collision flags
for child in list(b.children):
    if not (child.type == 'MESH' or child.children_recursive):
        continue
    world = child.matrix_world.copy()
    child.parent = a
    child.matrix_world = world
bpy.context.view_layer.update()
total = count(a)

export(a, os.path.splitext(os.path.basename(winner))[0], out)
print('MERGE ' + json.dumps({'added': added, 'cut': cut, 'total': total, 'read': read}))
