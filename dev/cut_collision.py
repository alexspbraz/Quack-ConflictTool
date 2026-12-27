# Test helper: an edited copy of a collision file, made the way a mapper would (Blender + Sollumz):
#   blender --background --python cut_collision.py -- <in.ybn> <out folder> <first|last> <count>
import bpy, bmesh, os, sys

src, out, end, n = sys.argv[sys.argv.index('--') + 1:]
here = os.path.dirname(os.path.abspath(__file__))
# the same import patch the merge tool uses, so the copy keeps both sides of double-sided walls
here = os.path.abspath(os.path.join(here, '..', 'Quack-ConflictTool', 'blender'))
exec(open(os.path.join(here, 'sollumz_setup.py')).read())
load(src)
meshes = sorted((o for o in bpy.data.objects if o.type == 'MESH' and o.sollum_type == TRIANGLES), key=lambda o: o.name)
target = max(meshes, key=lambda o: len(o.data.polygons))
bm = bmesh.new()
bm.from_mesh(target.data)
faces = list(bm.faces)
print('FACES', len(faces))
bmesh.ops.delete(bm, geom=faces[:int(n)] if end == 'first' else faces[-int(n):], context='FACES')
bm.to_mesh(target.data)
bm.free()
root = next(o for o in bpy.data.objects if o.sollum_type == 'sollumz_bound_composite')
export(root, os.path.splitext(os.path.basename(src))[0], out)
