"""Bake the bone poses of Unity "animation only" FBX files (node hierarchies without a skeleton; Blender imports them as empties) into JSON (runs INSIDE Blender).

    blender -b --python bake_unity_anim.py -- OUT_DIR REST_FBX ANIM_FBX [ANIM_FBX ...]

For every file: the world rotation (quaternion w, x, y, z) of every node at every frame, and the world position of the pelvis (metres). The REST file is a static
character (the same node names, no animation): its single pose is the bind pose the deltas are measured from. Output: OUT_DIR/rest.json and OUT_DIR/<file stem>.json.
Nothing here depends on the render; `retarget.BakedSource` reads these files.
"""
import json
import sys
from pathlib import Path

import bpy

PELVIS = 'B_Pelvis'


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=str(path))
    return {o.name: o for o in bpy.data.objects if o.type == 'EMPTY' and o.name.startswith('B_')}


def quat(o):
    q = o.matrix_world.to_3x3().normalized().to_quaternion()
    return [round(q.w, 6), round(q.x, 6), round(q.y, 6), round(q.z, 6)]


def main():
    argv = sys.argv[sys.argv.index('--') + 1:]
    out, rest_fbx, anims = Path(argv[0]), argv[1], argv[2:]
    out.mkdir(parents=True, exist_ok=True)
    nodes = load(rest_fbx)
    bpy.context.view_layer.update()
    rest = {'rot': {n: quat(o) for n, o in nodes.items()}, 'pelvis': [round(x, 5) for x in nodes[PELVIS].matrix_world.translation],
            'pos': {n: [round(x, 5) for x in o.matrix_world.translation] for n, o in nodes.items()}}
    (out / 'rest.json').write_text(json.dumps(rest), encoding='utf-8', newline='\n')
    print('BAKED rest', len(nodes), 'nodes')
    for fbx in anims:
        nodes = load(fbx)
        scn = bpy.context.scene
        actions = list(bpy.data.actions)
        first = min(int(a.frame_range[0]) for a in actions)
        last = max(int(a.frame_range[1]) for a in actions)
        data = {'source': Path(fbx).name, 'first': first, 'last': last, 'fps': scn.render.fps, 'rot': {n: [] for n in nodes}, 'pelvis': [],
                'pos': {n: [] for n in nodes}}
        for f in range(first, last + 1):
            scn.frame_set(f)
            for n, o in nodes.items():
                data['rot'][n].append(quat(o))
                data['pos'][n].append([round(x, 5) for x in o.matrix_world.translation])
            data['pelvis'].append([round(x, 5) for x in nodes[PELVIS].matrix_world.translation])
        stem = Path(fbx).stem.split('@', 1)[-1]
        (out / (stem + '.json')).write_text(json.dumps(data), encoding='utf-8', newline='\n')
        print('BAKED', stem, first, last)


main()
