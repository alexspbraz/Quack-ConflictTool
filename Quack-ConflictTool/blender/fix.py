# Merges the collision copies of a "Prepare for Blender" folder into fixed/. Nothing else is changed.
#   blender --background --python-exit-code 1 --python fix.py
# An original.ybn (the game's file) beside this script keeps cut out what a map cut out of it.
import bpy, json, math, os, shutil, subprocess, sys, tempfile

here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, 'fix.json'), encoding='utf-8') as f:
    fix = json.load(f)
original = os.path.join(here, 'original.ybn')


def merge(winner, loser, out):
    args = [bpy.app.binary_path, '--background', '--python', os.path.join(here, 'merge_collision.py'), '--',
            winner, loser, out] + ([original] if os.path.exists(original) else [])
    log = subprocess.run(args, capture_output=True, text=True, errors='replace').stdout
    line = next((l for l in log.splitlines() if l.startswith('MERGE ')), None)
    if not line or not os.path.exists(os.path.join(out, os.path.basename(winner))):
        sys.exit('Blender did not produce a file:\n' + log[-1500:])
    return json.loads(line[6:])


with tempfile.TemporaryDirectory() as tmp:
    first = fix['copies'][0]
    winner, stored = os.path.join(here, *first['copy'].split('/')), first['shapes']
    for n, other in enumerate(fix['copies'][1:]):
        loser = os.path.join(here, *other['copy'].split('/'))
        out = os.path.join(tmp, str(n))
        os.mkdir(out)
        result = merge(winner, loser, out)
        # a shortfall would be a hole in the floor: stop. Triangles with no size are the exception
        for name, has, read in ((winner, stored, result['read'][0]), (loser, other['shapes'], result['read'][1])):
            if has - read > math.ceil(has * 0.003):
                sys.exit(f'Sollumz read only {read} of the {has} shapes in {os.path.basename(name)}: nothing written, merge it in CodeWalker')
        print(f"{other['resource']}: added {result['added']}, cut {result['cut']}")
        winner, stored = os.path.join(out, os.path.basename(winner)), result['total']
    fixed = os.path.join(here, 'fixed')
    os.makedirs(fixed, exist_ok=True)
    shutil.copy(winner, fixed)
print('DONE: fixed/' + os.path.basename(winner) + '. The colour index of surfaces (dust and tyre marks) is 0 in it.')
