# Used by open.py and sollumz_setup.py.
import bpy, dataclasses
from mathutils import Vector

# Collision often has two triangles on the same corners, one facing each way. Sollumz builds a Blender
# mesh, which keeps only one. Shifting the second by half a millimetre keeps both.
def keep_both_sides():
    from bl_ext.repo_sollumz_org.sollumz.ybn import ybnimport
    build = ybnimport.create_bound_geometry_triangle_mesh

    def patched(vertices, triangles, geometry_center, materials_cache=None):
        vertices, out, seen = list(vertices), [], {}
        for tri in triangles:
            corners = frozenset(tuple(vertices[i].co) for i in tri.vertices)
            times = seen.get(corners, 0)
            seen[corners] = times + 1
            if times and len(corners) == 3:
                first = len(vertices)
                vertices += [dataclasses.replace(vertices[i], co=vertices[i].co + Vector((0.0005 * times, 0, 0))) for i in tri.vertices]
                tri = dataclasses.replace(tri, vertices=(first, first + 1, first + 2))
            out.append(tri)
        return build(vertices, out, geometry_center, materials_cache)

    ybnimport.create_bound_geometry_triangle_mesh = patched


keep_both_sides()
