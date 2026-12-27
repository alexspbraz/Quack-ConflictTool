# Shared by merge_collision.py and the tests: Sollumz settings, loading and saving a collision file.
import bpy, os
from mathutils import Vector

TRIANGLES = 'sollumz_bound_poly_triangle'

settings = bpy.context.preferences.addons['bl_ext.repo_sollumz_org.sollumz'].preferences.export_settings
settings.target_formats, settings.target_versions = {'NATIVE'}, {'GEN8'}
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)


exec(open(os.path.join(here, 'keep_both_sides.py')).read())


def load(path):
    before = set(bpy.data.objects)
    bpy.ops.sollumz.import_assets(directory=os.path.dirname(path) + os.sep, files=[{'name': os.path.basename(path)}])
    root = next(o for o in set(bpy.data.objects) - before if o.sollum_type == 'sollumz_bound_composite')
    bpy.context.view_layer.update()
    return root


def export(root, name, out):
    keep = {root, *root.children_recursive}
    for o in list(bpy.data.objects):
        if o not in keep:
            bpy.data.objects.remove(o)
    root.name = name
    for o in keep:
        o.select_set(True)
    bpy.context.view_layer.objects.active = root
    bpy.ops.sollumz.export_assets(directory=out + os.sep, direct_export=True)
