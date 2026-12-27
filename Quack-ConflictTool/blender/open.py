# Opens the files of a "Prepare for Blender" folder with Sollumz, one collection per resource.
#   blender --python open.py
import bpy, json, os

here = os.path.dirname(os.path.abspath(__file__))
exec(open(os.path.join(here, 'keep_both_sides.py')).read())

# a fresh Blender starts with a cube, a camera and a light in the way. A saved file is left as it is
if not bpy.data.filepath:
    for o in [o for o in bpy.data.objects if o.name in ('Cube', 'Camera', 'Light')]:
        bpy.data.objects.remove(o)

with open(os.path.join(here, 'files.json'), encoding='utf-8') as f:
    files = json.load(f)

# textures and types first, so the models that follow can find them
ORDER = ['ytd', 'ytyp', 'ydr', 'ydd', 'yft', 'ybn', 'ymap']
# the files of one type in one folder go in one import: LOD lights need their distant lights beside them
batches = {}
for entry in files:
    folder, _, name = entry['copy'].rpartition('/')
    batches.setdefault((ORDER.index(name.rsplit('.', 1)[-1].lower()), entry['resource'], folder), []).append(name)

failed = []


def load(directory, folder, names):
    before = set(bpy.data.objects)
    try:
        bpy.ops.sollumz.import_assets(directory=directory, files=[{'name': name} for name in names])
    except Exception as error:
        # one bad file sinks its batch: take out what did arrive, then one at a time, so only that one is left out
        for partial in set(bpy.data.objects) - before:
            bpy.data.objects.remove(partial)
        if len(names) > 1:
            for name in names:
                load(directory, folder, [name])
        else:
            failed.append(f'{folder}/{names[0]}')
            print('could not open', failed[-1], str(error).strip().splitlines()[-1])


for (_, resource, folder), names in sorted(batches.items(), key=lambda batch: batch[0][0]):
    before = set(bpy.data.objects)
    load(os.path.join(here, *folder.split('/')) + os.sep, folder, names)
    new = set(bpy.data.objects) - before
    # Sollumz can give up on a file without saying so: a model or collision file has to have brought an object
    arrived = [o.name.lower() for o in new]
    for name in names:
        stem, ext = name.lower().rsplit('.', 1)
        if ext in ('ydr', 'yft', 'ybn') and not stem.endswith('_hi') and f'{folder}/{name}' not in failed \
                and not any(n == stem or n.startswith(stem + '.') for n in arrived):
            failed.append(f'{folder}/{name}')
            print('could not open', failed[-1])
    if not new:
        continue
    group = bpy.data.collections.get(resource)
    if not group:
        group = bpy.data.collections.new(resource)
        bpy.context.scene.collection.children.link(group)
    for o in new:
        for old in list(o.users_collection):
            old.objects.unlink(o)
        group.objects.link(o)

print('OPENED', json.dumps({'files': len(files) - len(failed), 'failed': failed,
                            'objects': {c.name: len(c.objects) for c in bpy.context.scene.collection.children}}))
