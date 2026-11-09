"""Hand-authored poses on the Quaternius mannequin (runs INSIDE Blender, imported by render_mannequin.py).

No mocap: a pose says where things go, in the CHARACTER frame (right, forward, up in metres; origin on the ground between the feet; the rig faces -Y, so
world = (-right, -forward, up)):

    pelvis   {pos [r, f, u], yaw, lean, side}      the pelvis joint and its turn (degrees; lean + = forward, yaw + = toward the character's LEFT)
    spine    {lean, twist, side}                   shared by the three spine bones (30 / 30 / 40 %)
    head     {yaw, pitch}                          relative to the torso (pitch + = looking down)
    foot_l / foot_r   {pos [r, f, u], yaw, pitch, knee [r, f, u]}   the ANKLE, the toe direction, the heel lift (pitch + = toes down), a hint where the knee points
    hand_r   {grip [r, f, u], blade [r, f, u], roll, elbow [r, f, u]}   the sword hand: the centre of the fist, where the blade points, the roll of the hand about the blade
    hand_l   {wrist [r, f, u], fingers [r, f, u], roll, elbow [r, f, u]} the free hand

The mannequin's own IK does the rest: a two-bone IK on both arms and both legs (their targets are empties), the hands and feet take their orientation
from empties (Copy Rotation), the elbow / knee plane is found by trying pole angles until the joint lands next to its hint. Everything else is FK
solved top-down by `retarget.solve_pose`. The blade of a sword in `hand_r` lies along the hand's local +Z (the knuckle line), the fingers along +Y.
"""
import math
import os

import bpy
from mathutils import Matrix, Quaternion, Vector

import retarget

SPINE = (('spine_01', 0.3), ('spine_02', 0.3), ('spine_03', 0.4))
POLE_STEPS = 16


def rfu(v):
    """Character frame (right, forward, up) -> world / armature space."""
    return Vector((-v[0], -v[1], v[2]))


def rot_z(deg):
    return Matrix.Rotation(math.radians(deg), 3, 'Z')


def rot_x(deg):
    return Matrix.Rotation(math.radians(deg), 3, 'X')


def rot_y(deg):
    return Matrix.Rotation(math.radians(deg), 3, 'Y')


def frame_from(z_dir, y_hint, roll=0.0):
    """A right-handed frame with Z = z_dir and Y as close to y_hint as is perpendicular to Z, rolled about Z; returned as a 3x3 whose columns are X, Y, Z."""
    z = Vector(z_dir).normalized()
    y = Vector(y_hint) - Vector(y_hint).dot(z) * z
    if y.length < 1e-4:
        y = Vector((0.0, 0.0, -1.0)) - Vector((0.0, 0.0, -1.0)).dot(z) * z
    y = (Matrix.Rotation(math.radians(roll), 3, z) @ y.normalized()).normalized()
    x = y.cross(z)
    return Matrix((x, y, z)).transposed()


class Rig:
    """The IK / orientation empties and constraints of one armature; `apply` poses it, `enable(False)` mutes everything so action-driven poses stay untouched."""

    def __init__(self, scn, arm, fist_bones, pivot):
        """`pivot` is the empty that turns the whole rig to a viewing direction: the target empties are its children, so they turn with the body."""
        self.scn, self.arm, self.fist_bones, self.pivot = scn, arm, list(fist_bones), pivot
        self.empties = {}
        self.cons = []
        for side in ('r', 'l'):
            for key in ('hand_t', 'hand_o', 'foot_t', 'foot_o', 'elbow_p', 'knee_p'):
                self.empties['%s_%s' % (key, side)] = self._empty('guide_%s_%s' % (key, side))
        for side in ('r', 'l'):
            self.cons.append(self._ik('lowerarm_' + side, 'hand_t_' + side, 'elbow_p_' + side))
            self.cons.append(self._copy_rot('hand_' + side, 'hand_o_' + side))
            self.cons.append(self._ik('calf_' + side, 'foot_t_' + side, 'knee_p_' + side))
            self.cons.append(self._copy_rot('foot_' + side, 'foot_o_' + side))
        self.enable(False)
        self.fist_c = None                                              # the fist centre in the hand frame (computed with the curled fingers, once)

    # ------------------------------------------------------------------------------------------------------------------------------- setup
    def _empty(self, name):
        e = bpy.data.objects.new(name, None)
        self.scn.collection.objects.link(e)
        e.parent = self.pivot                                            # the pivot is at the identity when the rig is built, so the parent inverse stays identity
        return e

    def _ik(self, bone, target, pole):
        c = self.arm.pose.bones[bone].constraints.new('IK')
        c.target, c.pole_target = self.empties[target], self.empties[pole]
        c.pole_angle, c.chain_count, c.use_stretch = 0.0, 2, False
        c.iterations = 200
        return c

    def _copy_rot(self, bone, target):
        c = self.arm.pose.bones[bone].constraints.new('COPY_ROTATION')
        c.target = self.empties[target]
        c.target_space, c.owner_space, c.mix_mode = 'WORLD', 'WORLD', 'REPLACE'
        return c

    def enable(self, on):
        for c in self.cons:
            c.enabled = bool(on)
        bpy.context.view_layer.update()

    def _rest(self, name):
        return self.arm.data.bones[name].matrix_local.to_3x3()

    # ------------------------------------------------------------------------------------------------------------------------------- fist centre
    def measure_fist(self, fingers):
        """The centre of the curled fingers in the hand frame: constant, measured once on a neutral pose with the constraints off."""
        self.enable(False)
        retarget.solve_pose(self.arm, {}, Vector((0.0, 0.0, 0.0)), fingers)
        bpy.context.view_layer.update()
        hand = self.arm.pose.bones['hand_r']
        c = sum((self.arm.pose.bones[n].head for n in self.fist_bones), Vector()) / len(self.fist_bones)
        self.fist_c = hand.matrix.inverted() @ c

    # ------------------------------------------------------------------------------------------------------------------------------- the pose
    def apply(self, spec, fingers):
        arm = self.arm
        self.pivot.rotation_euler = (0.0, 0.0, 0.0)                       # pose in the character frame (facing -Y); the caller turns the pivot afterwards
        bpy.context.view_layer.update()
        if self.fist_c is None:
            self.measure_fist(fingers)
        self.enable(False)
        pel = spec.get('pelvis') or {}
        pos = rfu(pel.get('pos', (0.0, -0.05, 0.917)))                        # rest: the pelvis joint is 5 cm behind the centre line
        rp = rot_z(pel.get('yaw', 0.0)) @ rot_x(pel.get('lean', 0.0)) @ rot_y(pel.get('side', 0.0))
        rots = {'pelvis': rp @ self._rest('pelvis')}
        sp = spec.get('spine') or {}
        cum = rp
        for name, frac in SPINE:
            cum = cum @ rot_z(sp.get('twist', 0.0) * frac) @ rot_x(sp.get('lean', 0.0) * frac) @ rot_y(sp.get('side', 0.0) * frac)
            rots[name] = cum @ self._rest(name)
        hd = spec.get('head') or {}
        rots['neck_01'] = cum @ rot_z(hd.get('yaw', 0.0) * 0.4) @ rot_x(hd.get('pitch', 0.0) * 0.4) @ self._rest('neck_01')
        rots['Head'] = cum @ rot_z(hd.get('yaw', 0.0)) @ rot_x(hd.get('pitch', 0.0)) @ self._rest('Head')
        retarget.solve_pose(arm, rots, pos - arm.data.bones['pelvis'].head_local, fingers)
        bpy.context.view_layer.update()

        hints = {}
        for side in ('r', 'l'):
            foot = spec.get('foot_' + side) or {}
            ankle = rfu(foot.get('pos', (0.09 * (1 if side == 'r' else -1), 0.0, 0.104)))
            yaw_m = rot_z(foot.get('yaw', 0.0)) @ rot_x(foot.get('pitch', 0.0))
            self._place(self.empties['foot_t_' + side], ankle, None)
            self._place(self.empties['foot_o_' + side], ankle, yaw_m @ self._rest('foot_' + side))
            hip = arm.pose.bones['thigh_' + side].head
            knee_dir = rfu(foot['knee']) if foot.get('knee') else ((hip + ankle) / 2 + yaw_m @ Vector((0.0, -0.35, 0.0)))
            self._place(self.empties['knee_p_' + side], knee_dir, None)
            hints['calf_' + side] = ('thigh_' + side, 'calf_' + side, knee_dir)

        sword = spec.get('hand_r') or {}
        free = spec.get('hand_l') or {}
        for side, hand in (('r', sword), ('l', free)):
            clav = arm.pose.bones['clavicle_' + side].tail
            elbow_hint = rfu(hand['elbow']) if hand.get('elbow') else clav + Vector((0.0, 0.25, -0.30)) + Vector((0.12 if side == 'l' else -0.12, 0.0, 0.0))
            if side == 'r':
                blade = rfu(hand.get('blade', (0.0, 0.7, 0.7)))
                grip = rfu(hand.get('grip', (0.28, 0.30, 1.05)))
                fdir = grip - elbow_hint
                m = frame_from(blade, fdir, hand.get('roll', 0.0))
                wrist = grip - m @ self.fist_c
            else:
                wrist = rfu(hand.get('wrist', (-0.28, 0.10, 0.95)))
                fdir = rfu(hand['fingers']) if hand.get('fingers') else (wrist - elbow_hint)
                rest_y = self._rest('hand_l') @ Vector((0.0, 1.0, 0.0))
                m = Matrix.Rotation(math.radians(hand.get('roll', 0.0)), 3, fdir.normalized()) @ (rest_y.rotation_difference(fdir.normalized()).to_matrix() @ self._rest('hand_l'))
            self._place(self.empties['hand_t_' + side], wrist, None)
            self._place(self.empties['hand_o_' + side], wrist, m)
            self._place(self.empties['elbow_p_' + side], elbow_hint, None)
            hints['lowerarm_' + side] = ('upperarm_' + side, 'lowerarm_' + side, elbow_hint)

        self.enable(True)
        for bone, (_, joint, hint) in hints.items():                       # find the pole angle that puts the elbow / knee next to its hint
            con = next(c for c in arm.pose.bones[bone].constraints if c.type == 'IK')
            best, best_d = 0.0, 1e9
            for i in range(POLE_STEPS):
                ang = -math.pi + i * 2 * math.pi / POLE_STEPS
                con.pole_angle = ang
                bpy.context.view_layer.update()
                d = (arm.pose.bones[joint].head - hint).length
                if d < best_d:
                    best, best_d = ang, d
            con.pole_angle = best
        bpy.context.view_layer.update()
        if os.environ.get('MANNEQUIN_DEBUG'):
            self._debug(spec, hints)

    def _debug(self, spec, hints):
        arm = self.arm
        for side in ('r', 'l'):
            hb = arm.pose.bones['hand_' + side]
            fist = sum((arm.pose.bones[n.replace('_r', '_' + side)].head for n in self.fist_bones), Vector()) / len(self.fist_bones)
            print('DBG', side, 'hand Z', tuple(round(x, 2) for x in hb.matrix.col[2].xyz), 'hand Y', tuple(round(x, 2) for x in hb.matrix.col[1].xyz),
                  'fist', tuple(round(x, 2) for x in fist), 'wrist', tuple(round(x, 2) for x in hb.head), 'target wrist', tuple(round(x, 2) for x in self.empties['hand_t_' + side].matrix_world.translation),
                  'want M Z', tuple(round(x, 2) for x in self.empties['hand_o_' + side].matrix_world.col[2].xyz))
        for bone, (_, joint, hint) in hints.items():
            print('DBG joint', bone, tuple(round(x, 2) for x in arm.pose.bones[joint].head), 'hint', tuple(round(x, 2) for x in hint))
        for side in ('r', 'l'):
            print('DBG foot', side, tuple(round(x, 2) for x in arm.pose.bones['foot_' + side].head), 'target', tuple(round(x, 2) for x in self.empties['foot_t_' + side].matrix_world.translation))

    def _place(self, empty, loc, rot3):
        m = Matrix.Translation(loc)
        if rot3 is not None:
            m = m @ rot3.to_4x4()
        empty.matrix_world = m
