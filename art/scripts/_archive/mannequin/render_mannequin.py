"""Render a rigged mannequin in chosen animation frames as pose-guide pictures (runs INSIDE Blender, headless).

    blender -b --python render_mannequin.py -- --config cfg.json --out DIR [--debug]

Reads a JSON config (see poses_default.json), imports the body and the animation library (glTF, same 65-bone
UE-style rig), and writes one transparent PNG cell per pose x direction: <out>/<pose>_<DIR>.png. The cells are
composed into sheets by `python -m sprite_pipeline mannequin sheet` (PIL lives outside Blender).

Camera: orthographic, fixed elevation, looking at the figure. Directions are the game's: S faces the viewer,
E faces screen-right, N faces away, W screen-left (the game draws W by mirroring E, so W is rarely rendered).
Everything is deterministic: no random, no timestamps.
"""
import json
import math
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import authored                                                           # noqa: E402  (next to this file)
import retarget                                                            # noqa: E402

YAW = {'S': 0.0, 'SE': 45.0, 'E': 90.0, 'NE': 135.0, 'N': 180.0, 'NW': 225.0, 'W': 270.0, 'SW': 315.0}   # the rig faces -Y = toward the camera = S


def parse_args():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {'config': None, 'out': None, 'debug': False}
    i = 0
    while i < len(argv):
        if argv[i] == '--config':
            out['config'] = argv[i + 1]; i += 2
        elif argv[i] == '--out':
            out['out'] = argv[i + 1]; i += 2
        elif argv[i] == '--debug':
            out['debug'] = True; i += 1
        else:
            raise SystemExit('unknown argument %s' % argv[i])
    if not out['config'] or not out['out']:
        raise SystemExit('usage: --config cfg.json --out DIR [--debug]')
    return out


def import_glb(path):
    """Import a glTF / FBX file; returns the new objects. A Mixamo FBX holds ONE action named 'Armature|mixamo.com|Layer0' in every file: it is renamed to the file stem."""
    path = Path(path)
    before, before_actions = set(bpy.data.objects), set(bpy.data.actions)
    if path.suffix.lower() == '.fbx':
        bpy.ops.import_scene.fbx(filepath=str(path))
        new = [a for a in bpy.data.actions if a not in before_actions]
        if len(new) == 1:
            new[0].name = path.stem
    else:
        bpy.ops.import_scene.gltf(filepath=str(path))
    return [o for o in bpy.data.objects if o not in before]


def find_armature(objs):
    return next(o for o in objs if o.type == 'ARMATURE')


def box_mesh(name, size, center, mat):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector(center), verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.data.materials.append(mat)
    return ob


def join(objs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    return ob


def make_material(name, rgb):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (rgb[0], rgb[1], rgb[2], 1.0)   # Workbench "Material" colour source
    return m


def build_props(cfg):
    """A plain sword (blade along +Y from the grip origin) and a scabbard (along -Z). Returns (drawn, sheathed, scabbard)."""
    metal = make_material('guide_blade', cfg['prop_colors']['blade'])
    leather = make_material('guide_grip', cfg['prop_colors']['grip'])
    L = cfg['sword']['blade_len']
    drawn = join([
        box_mesh('s_blade', (0.045, L, 0.012), (0, 0.04 + L / 2, 0), metal),
        box_mesh('s_guard', (0.19, 0.03, 0.03), (0, 0.04, 0), leather),
        box_mesh('s_grip', (0.03, 0.14, 0.03), (0, -0.04, 0), leather),
        box_mesh('s_pommel', (0.05, 0.04, 0.05), (0, -0.12, 0), leather),
    ], 'prop_sword_drawn')
    # sheathed: only the hilt shows above the scabbard mouth; the scabbard itself is a separate piece
    sheathed = join([
        box_mesh('h_guard', (0.17, 0.03, 0.03), (0, 0, 0), leather),
        box_mesh('h_grip', (0.03, 0.14, 0.03), (0, -0.09, 0), leather),
        box_mesh('h_pommel', (0.05, 0.04, 0.05), (0, -0.18, 0), leather),
    ], 'prop_sword_sheathed')
    scab = join([box_mesh('sc_body', (0.055, L, 0.022), (0, L / 2, 0), leather)], 'prop_scabbard')
    return drawn, sheathed, scab


def setup_render(scn, cfg):
    scn.render.engine = 'BLENDER_WORKBENCH'
    scn.render.resolution_x = scn.render.resolution_y = cfg['cell']
    scn.render.resolution_percentage = 100
    scn.render.film_transparent = True
    scn.render.image_settings.file_format = 'PNG'
    scn.render.image_settings.color_mode = 'RGBA'
    scn.view_settings.view_transform = 'Standard'
    scn.display.render_aa = '8'
    sh = scn.display.shading
    sh.light = 'STUDIO'
    sh.color_type = 'MATERIAL'
    sh.show_object_outline = True
    sh.object_outline_color = (0.08, 0.08, 0.09)
    sh.show_shadows = False
    sh.show_cavity = False


def setup_camera(scn, cfg):
    cam_data = bpy.data.cameras.new('guide_cam')
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = cfg['camera']['ortho_scale']
    cam_data.clip_start = 0.1
    cam_data.clip_end = 100.0
    cam = bpy.data.objects.new('guide_cam', cam_data)
    scn.collection.objects.link(cam)
    el = math.radians(cfg['camera']['elevation'])
    d = 20.0
    tz = cfg['camera']['target_z']
    cam.location = Vector((0.0, -d * math.cos(el), tz + d * math.sin(el)))
    cam.rotation_euler = (math.radians(90.0 - cfg['camera']['elevation']), 0.0, 0.0)
    scn.camera = cam
    return cam


def hide_objects(objs, hidden):
    for o in objs:
        o.hide_render = hidden
        o.hide_viewport = hidden


def main():
    a = parse_args()
    cfg = json.loads(Path(a['config']).read_text(encoding='utf-8'))
    out = Path(a['out'])
    out.mkdir(parents=True, exist_ok=True)
    root = Path(cfg['assets_root'])
    rig = dict(RIG_DEFAULT, **(cfg.get('rig') or {}))

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scn = bpy.context.scene
    scn.render.fps = 24

    # body: its own armature + skinned meshes
    body_objs = import_glb(root / cfg['bodies'][cfg['body']])
    arm = find_armature(body_objs)
    for o in list(body_objs):
        if o.type == 'MESH' and o.name.startswith('Icosphere'):   # a widget the packs ship inside the file
            bpy.data.objects.remove(o, do_unlink=True)
    body_objs = list(bpy.data.objects)

    # animation libraries: only the actions are kept (their imported rigs/meshes are dropped)
    for lib in cfg['animation_files']:
        extra = import_glb(root / lib)
        for ac in bpy.data.actions:
            ac.use_fake_user = True
        for o in extra:
            bpy.data.objects.remove(o, do_unlink=True)
    scn.render.engine = 'BLENDER_WORKBENCH'

    # retarget sources (e.g. KayKit Rig_Medium): the source armature stays in the scene (its meshes are dropped), posed per frame by `retarget.apply`
    sources = {}
    for name, srcfg in (cfg.get('retarget_sources') or {}).items():
        if srcfg.get('type') == 'baked':                                  # JSON baked by bake_unity_anim.py: no armature in the scene
            continue
        before = set(bpy.data.objects)
        for fn in [srcfg['file']] + list(srcfg.get('extra_files') or []):
            objs = import_glb(root / fn)
            for ac in bpy.data.actions:
                ac.use_fake_user = True
            sarm = next((o for o in objs if o.type == 'ARMATURE'), None)
            if fn == srcfg['file']:
                sources[name] = sarm
                for o in objs:
                    if o.type == 'MESH':
                        bpy.data.objects.remove(o, do_unlink=True)
            else:
                for o in objs:
                    bpy.data.objects.remove(o, do_unlink=True)

    # body colour
    body_mat = make_material('guide_body', cfg['body_color'])
    for o in bpy.data.objects:
        if o.type == 'MESH' and o.parent == arm and o.name not in ('Eyes', 'Eyebrows'):
            o.data.materials.clear()
            o.data.materials.append(body_mat)
        elif o.type == 'MESH' and o.name in ('Eyes', 'Eyebrows'):
            o.hide_render = True

    drawn, sheathed, scab = build_props(cfg)
    setup_render(scn, cfg)
    setup_camera(scn, cfg)
    arm.animation_data_create()

    # rotate the whole rig about the world origin: an empty owns the rig
    pivot = bpy.data.objects.new('guide_pivot', None)
    scn.collection.objects.link(pivot)
    arm.parent = pivot
    for o in body_objs:
        if o.type == 'MESH' and o.parent is None and o.name in bpy.data.objects:
            o.parent = pivot

    poses = cfg['poses']
    dirs = cfg['dirs']
    auth, auth_fingers = None, None
    if any('authored' in v or any('authored' in o for o in (v.get('by_dir') or {}).values()) for v in poses.values()):
        auth = authored.Rig(scn, arm, rig['fist_bones'], pivot)
        gf = cfg.get('authored_fingers') or {'r': {'action': 'Sword_Regular_A', 'frame': 0}, 'l': {'action': 'Idle_Loop', 'frame': 0}}
        auth_fingers = {}
        for side, src in gf.items():                                      # a gripping right hand, a relaxed left hand, taken from native poses of the body
            act = bpy.data.actions[src['action']]
            arm.animation_data.action = act
            if act.slots:
                arm.animation_data.action_slot = act.slots[0]
            scn.frame_set(int(src['frame']))
            bpy.context.view_layer.update()
            for b in arm.pose.bones:
                if b.name.startswith(('thumb', 'index', 'middle', 'pinky', 'ring')) and b.name.endswith('_' + side):
                    auth_fingers[b.name] = (b.location.copy(), b.rotation_quaternion.copy(), b.scale.copy())
        arm.animation_data.action = None
    for pose_name, base in poses.items():
        posed = None
        for d in dirs:
            spec = dict(base, **(base.get('by_dir') or {}).get(d, {}))     # a pose may take another action/frame (even another hybrid) for one direction where the first is hard to read
            key = (spec.get('action'), spec.get('frame'), json.dumps(spec.get('arms_from'), sort_keys=True), json.dumps(spec.get('retarget'), sort_keys=True), spec.get('authored'))
            if key != posed and spec.get('authored'):
                posed = key
                arm.animation_data.action = None
                auth.apply(cfg['authored_poses'][spec['authored']], auth_fingers)
            elif key != posed and spec.get('retarget'):
                posed = key
                if auth:
                    auth.enable(False)
                apply_retarget(scn, arm, sources, cfg, spec['retarget'])
            elif key != posed:
                if auth:
                    auth.enable(False)
                posed = key
                arms = capture_arms(scn, arm, spec['arms_from'], rig['arm_prefixes'], sources, cfg) if spec.get('arms_from') else None   # the arms of another pose are taken first
                act = bpy.data.actions.get(spec['action'])
                if act is None:
                    raise SystemExit('action %r not found; available: %s' % (spec['action'], sorted(x.name for x in bpy.data.actions)))
                arm.animation_data.action = act
                if act.slots:
                    arm.animation_data.action_slot = act.slots[0]
                scn.frame_set(int(spec['frame']))
                bpy.context.view_layer.update()
                if arms:                                                    # a hybrid: the legs and the body of this action, the arms (hands, fingers) of another pose
                    write_arms(arm, arms)
            # props for this pose
            hide_objects([drawn], spec.get('sword') != 'drawn')
            hide_objects([sheathed], spec.get('sword') != 'sheathed')
            hide_objects([scab], not cfg['sword'].get('scabbard', True))
            hand_off = spec.get('hand_offset', cfg['sword']['hand_offset'])
            pivot.rotation_euler = (0.0, 0.0, math.radians(YAW[d]))
            # the props live in world space and follow the pivot rotation
            bpy.context.view_layer.update()
            place_prop(arm, drawn, rig['hand_bone'], hand_off, rig['fist_bones'])
            place_prop(arm, sheathed, rig['hip_bone'], cfg['sword']['hip_offset'])
            place_prop(arm, scab, rig['hip_bone'], cfg['sword']['hip_offset'])
            scn.render.filepath = str(out / ('%s_%s.png' % (pose_name, d)))
            bpy.ops.render.render(write_still=True)
            print('RENDERED', scn.render.filepath)


def apply_retarget(scn, arm, sources, cfg, rt):
    """Pose the body like frame `frame` of action `action` of a retarget source {source, action, frame}; the finger bones come from a body pose that grips a sword."""
    srcfg = cfg['retarget_sources'][rt['source']]
    fingers = None
    ff = srcfg.get('fingers_from')
    if ff:                                                                  # capture the gripping fingers of a native pose of the body
        act = bpy.data.actions.get(ff['action'])
        arm.animation_data.action = act
        if act.slots:
            arm.animation_data.action_slot = act.slots[0]
        scn.frame_set(int(ff['frame']))
        bpy.context.view_layer.update()
        fingers = {b.name: (b.location.copy(), b.rotation_quaternion.copy(), b.scale.copy())
                   for b in arm.pose.bones if b.name.startswith(('thumb', 'index', 'middle', 'pinky', 'ring'))}
    arm.animation_data.action = None
    if srcfg.get('type') == 'baked':
        src = retarget.BakedSource(baked_json(cfg, srcfg['rest']), baked_json(cfg, '%s/%s.json' % (srcfg['dir'], rt['action'])), rt['frame'])
    else:
        src = sources[rt['source']]
        act = bpy.data.actions.get(rt['action'])
        if act is None:
            raise SystemExit('retarget action %r not found' % rt['action'])
        if src.animation_data is None:
            src.animation_data_create()
        src.animation_data.action = act
        if act.slots:
            src.animation_data.action_slot = act.slots[0]
        scn.frame_set(int(rt['frame']))
        bpy.context.view_layer.update()
    retarget.apply(src, arm, fingers, srcfg.get('profile', 'kaykit'))
    bpy.context.view_layer.update()


_BAKED = {}


def baked_json(cfg, rel):
    """A baked animation / rest pose (JSON under assets_root), cached."""
    if rel not in _BAKED:
        _BAKED[rel] = json.loads((Path(cfg['assets_root']) / rel).read_text(encoding='utf-8'))
    return _BAKED[rel]


RIG_DEFAULT = {'hand_bone': 'hand_r', 'hip_bone': 'pelvis', 'fist_bones': ['index_02_r', 'middle_02_r', 'ring_02_r', 'pinky_02_r'],
               'arm_prefixes': ['clavicle', 'upperarm', 'lowerarm', 'hand', 'index', 'middle', 'pinky', 'ring', 'thumb']}   # the Quaternius UAL / Universal Base Characters rig


def capture_arms(scn, arm, src, prefixes, sources, cfg):
    """The local pose (location, rotation, scale) of every arm bone, taken from `src`: a body action {action, frame} or a retargeted pose {source, action, frame}.
    Leaves the body's action detached; the caller poses the main action next and writes the capture with `write_arms`."""
    names = [b.name for b in arm.pose.bones if b.name.startswith(tuple(prefixes))]
    if src.get('source'):
        apply_retarget(scn, arm, sources, cfg, src)
    else:
        act = bpy.data.actions.get(src['action'])
        if act is None:
            raise SystemExit('arms_from action %r not found' % src['action'])
        arm.animation_data.action = act
        if act.slots:
            arm.animation_data.action_slot = act.slots[0]
        scn.frame_set(int(src['frame']))
        bpy.context.view_layer.update()
    return {n: (arm.pose.bones[n].location.copy(), arm.pose.bones[n].rotation_quaternion.copy(), arm.pose.bones[n].scale.copy()) for n in names}


def write_arms(arm, keep):
    """Write a `capture_arms` result onto the current pose and detach the action so the copy stays (the caller re-assigns an action for the next pose)."""
    arm.animation_data.action = None
    for n, (loc, rot, sc) in keep.items():
        pb = arm.pose.bones[n]
        pb.location, pb.rotation_quaternion, pb.scale = loc, rot, sc
    bpy.context.view_layer.update()


def place_prop(arm, prop, bone, off, fist_bones=()):
    """Put a prop at a bone: world = armature @ bone matrix @ [fist centre] @ offset (translate + euler degrees) @ shift along the prop's own +Y.

    off.fist: the origin starts at the centre of the curled fingers (mean head of fist_bones in the current pose; the Quaternius fingers curl about the hand's local Z, the knuckle line) instead of the bone head, so a grip lies in the fist.
    off.shift: moves the prop along its own +Y after the rotation (the grip centre of the sword is 0.04 behind its origin)."""
    pb = arm.pose.bones[bone]
    loc = Vector(off['loc'])
    rot = Matrix.Rotation(math.radians(off['rot'][2]), 4, 'Z') @ Matrix.Rotation(math.radians(off['rot'][1]), 4, 'Y') @ Matrix.Rotation(math.radians(off['rot'][0]), 4, 'X')
    centre = Matrix.Identity(4)
    if off.get('fist') and fist_bones:
        c = sum((arm.pose.bones[n].head for n in fist_bones), Vector()) / len(fist_bones)
        centre = Matrix.Translation(pb.matrix.inverted() @ c)
    prop.matrix_world = arm.matrix_world @ pb.matrix @ centre @ Matrix.Translation(loc) @ rot @ Matrix.Translation((0.0, off.get('shift', 0.0), 0.0))


main()
