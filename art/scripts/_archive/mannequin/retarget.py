"""Retarget one pose of a KayKit Rig_Medium or Mixamo animation onto the Quaternius 65-bone mannequin (runs INSIDE Blender, imported by render_mannequin.py).

Both rigs rest in the same T-pose facing -Y, so the retarget is rotation-only in armature space: for every mapped bone

    delta   = R_src_posed * R_src_rest^-1                      (how the source bone turned in the world, from its rest)
    R_dst   = delta * R_dst_rest                               (the target bone turns by the same world rotation)

then each target bone's LOCAL pose is solved top-down from its already-posed parent. The hips travel is scaled by the ratio of the hip heights (the KayKit
mannequin is a chibi: short legs, big head), the three spine bones share the two source spine bones, the neck takes half of the head's turn, the fingers
are copied from a Quaternius pose that grips a sword. Feet are not planted: it is a pose guide for a painter, not a game animation.
"""
from mathutils import Matrix, Quaternion, Vector

def _unit3(m):
    """The rotation part of a (maybe scaled) matrix as a 3x3 with unit columns."""
    return m.to_3x3().normalized()


def _delta(src, name):
    """How the source bone's WORLD orientation turned from its rest (the source object may be rotated / scaled: Mixamo imports at 0.01 and 90 degrees)."""
    pb = src.pose.bones[name]
    posed = _unit3(src.matrix_world @ pb.matrix)
    rest = _unit3(src.matrix_world @ src.data.bones[name].matrix_local)
    return posed @ rest.inverted()


class ArmatureSource:
    """A source pose read from a posed armature object (KayKit, Mixamo)."""

    def __init__(self, arm, hips):
        self.arm, self.hips = arm, hips

    def delta(self, name):
        return _delta(self.arm, name)

    def hip_rest(self):
        return self.arm.matrix_world @ self.arm.data.bones[self.hips].head_local

    def hip_pos(self):
        return self.arm.matrix_world @ self.arm.pose.bones[self.hips].head


class BakedSource:
    """A source pose read from JSON written by bake_unity_anim.py: the world rotation of every node per frame, the bind pose in rest.json."""

    def __init__(self, rest, anim, frame):
        self.rest, self.anim, self.i = rest, anim, int(frame) - anim['first']
        if not 0 <= self.i <= anim['last'] - anim['first']:
            raise ValueError('frame %s outside %s..%s of %s' % (frame, anim['first'], anim['last'], anim.get('source')))

    def delta(self, name):
        posed = Quaternion(self.anim['rot'][name][self.i]).to_matrix()
        rest = Quaternion(self.rest['rot'][name]).to_matrix()
        return posed @ rest.inverted()

    def hip_rest(self):
        return Vector(self.rest['pelvis'])

    def hip_pos(self):
        return Vector(self.anim['pelvis'][self.i])


def _blend(d0, d1, w):
    q0, q1 = d0.to_quaternion(), d1.to_quaternion()
    return q0.slerp(q1, w).to_matrix()


def _expand(table, side):
    """The entries of `table` whose target name has {s}, for one side: {s} -> l / r, {S} -> L / R, {Side} -> Left / Right in the names."""
    def sub(x):
        return x.replace('{s}', side).replace('{S}', side.upper()).replace('{Side}', {'l': 'Left', 'r': 'Right'}[side])
    out = {}
    for dst, src in table.items():
        if '{s}' not in dst:
            continue
        out[sub(dst)] = None if src is None else sub(src) if isinstance(src, str) else (sub(src[0]), sub(src[1]), src[2])
    return out


# profile: target bone -> a source bone, or (source bone, source bone, weight toward the second) for a blend, or None = stays in its rest orientation.
# `{s}` in a target name is the side letter l / r, `{S}` in a source name its upper case, `{Side}` Left / Right.
KAYKIT = {
    'pelvis': 'hips', 'spine_01': 'spine', 'spine_02': ('spine', 'chest', 0.5), 'spine_03': 'chest', 'neck_01': ('chest', 'head', 0.5), 'Head': 'head',
    'clavicle_{s}': None, 'upperarm_{s}': 'upperarm.{s}', 'lowerarm_{s}': 'lowerarm.{s}', 'hand_{s}': 'hand.{s}',
    'thigh_{s}': 'upperleg.{s}', 'calf_{s}': 'lowerleg.{s}', 'foot_{s}': 'foot.{s}', 'ball_{s}': 'toes.{s}',
}
MIXAMO = {
    'pelvis': 'mixamorig:Hips', 'spine_01': 'mixamorig:Spine', 'spine_02': 'mixamorig:Spine1', 'spine_03': 'mixamorig:Spine2', 'neck_01': 'mixamorig:Neck', 'Head': 'mixamorig:Head',
    'clavicle_{s}': 'mixamorig:{Side}Shoulder', 'upperarm_{s}': 'mixamorig:{Side}Arm', 'lowerarm_{s}': 'mixamorig:{Side}ForeArm', 'hand_{s}': 'mixamorig:{Side}Hand',
    'thigh_{s}': 'mixamorig:{Side}UpLeg', 'calf_{s}': 'mixamorig:{Side}Leg', 'foot_{s}': 'mixamorig:{Side}Foot', 'ball_{s}': 'mixamorig:{Side}ToeBase',
}
for _f, _m in (('thumb', 'Thumb'), ('index', 'Index'), ('middle', 'Middle'), ('ring', 'Ring'), ('pinky', 'Pinky')):
    for _i in (1, 2, 3):
        MIXAMO['%s_0%d_{s}' % (_f, _i)] = 'mixamorig:{Side}Hand%s%d' % (_m, _i)
EXPLOSIVE = {
    'pelvis': 'B_Pelvis', 'spine_01': 'B_Spine', 'spine_02': 'B_Spine1', 'spine_03': 'B_Spine2', 'neck_01': 'B_Neck', 'Head': 'B_Head',
    'clavicle_{s}': 'B_{S}_Clavicle', 'upperarm_{s}': 'B_{S}_UpperArm', 'lowerarm_{s}': 'B_{S}_Forearm', 'hand_{s}': 'B_{S}_Hand',
    'thigh_{s}': 'B_{S}_Thigh', 'calf_{s}': 'B_{S}_Calf', 'foot_{s}': 'B_{S}_Foot', 'ball_{s}': 'B_{S}_Toe0',
}
for _f, _n in (('thumb', '0'), ('index', '1'), ('middle', '2'), ('ring', '3'), ('pinky', '4')):
    for _i, _suffix in ((1, ''), (2, '1'), (3, '2')):
        EXPLOSIVE['%s_0%d_{s}' % (_f, _i)] = 'B_{S}_Finger%s%s' % (_n, _suffix)
PROFILES = {'kaykit': {'map': KAYKIT, 'hips': 'hips'}, 'mixamo': {'map': MIXAMO, 'hips': 'mixamorig:Hips'}, 'explosive': {'map': EXPLOSIVE, 'hips': 'B_Pelvis'}}


def desired_rotations(src, dst, profile='kaykit'):
    """{target bone: 3x3 rotation (target armature space) it should have} for the pose of `src` (an ArmatureSource / BakedSource, or an armature object)."""
    src = _as_source(src, profile)
    prof = PROFILES[profile]
    want = {}
    for side in ('l', 'r'):
        for dst_name, source in _expand(prof['map'], side).items():
            if dst_name not in dst.data.bones:
                continue
            if source is None:
                want[dst_name] = Matrix.Identity(3)
            elif isinstance(source, str):
                want[dst_name] = src.delta(source)
            else:
                want[dst_name] = _blend(src.delta(source[0]), src.delta(source[1]), source[2])
    for dst_name, source in prof['map'].items():
        if '{s}' in dst_name:
            continue
        if isinstance(source, str):
            want[dst_name] = src.delta(source)
        else:
            want[dst_name] = _blend(src.delta(source[0]), src.delta(source[1]), source[2])
    return {n: d @ dst.data.bones[n].matrix_local.to_3x3() for n, d in want.items()}


def _as_source(src, profile):
    return src if hasattr(src, 'delta') else ArmatureSource(src, PROFILES[profile]['hips'])


def apply(src, dst, fingers=None, profile='kaykit'):
    """Pose `dst` like the pose of `src` (an armature object, an ArmatureSource or a BakedSource). `fingers` = {bone name: (location, quaternion, scale)} copied onto the finger
    bones that the profile does not map. The caller must have detached dst's action (animation_data.action = None) so the values stay."""
    src = _as_source(src, profile)
    rots = desired_rotations(src, dst, profile)
    rest_hips = src.hip_rest()
    hip_ratio = dst.data.bones['pelvis'].head_local.z / rest_hips.z
    hip_move = (src.hip_pos() - rest_hips) * hip_ratio
    solve_pose(dst, rots, hip_move, fingers)


def solve_pose(dst, rots, pelvis_move, fingers=None):
    """Set the local pose of every bone of `dst` so that each bone in `rots` ({name: 3x3 armature-space rotation}) gets that world rotation, the pelvis is moved by
    `pelvis_move` (armature space) and every bone not in `rots` keeps its rest relation to its (posed) parent; `fingers` = {name: (loc, quat, scale)} are copied as they are."""
    posed = {}
    for pb in dst.pose.bones:                                         # the bones come parents first
        bone = pb.bone
        if bone.parent is None:
            base = bone.matrix_local.copy()
        else:
            base = posed[bone.parent.name] @ (bone.parent.matrix_local.inverted() @ bone.matrix_local)
        if pb.name == 'pelvis':
            base = Matrix.Translation(pelvis_move) @ base
        if pb.name in rots:
            want = Matrix.Translation(base.to_translation()) @ rots[pb.name].to_4x4()
            basis = base.inverted() @ want
            pb.location = (0.0, 0.0, 0.0)
            pb.rotation_quaternion = basis.to_quaternion()
            pb.scale = (1.0, 1.0, 1.0)
            posed[pb.name] = want
        elif fingers and pb.name in fingers:
            loc, rot, sc = fingers[pb.name]
            pb.location, pb.rotation_quaternion, pb.scale = loc, rot, sc
            basis = Matrix.LocRotScale(loc, rot, sc)
            posed[pb.name] = base @ basis
        else:                                                         # root, widgets, anything unmapped: rest relative to the parent
            pb.location = (0.0, 0.0, 0.0)
            pb.rotation_quaternion = Quaternion((1.0, 0.0, 0.0, 0.0))
            pb.scale = (1.0, 1.0, 1.0)
            posed[pb.name] = base
