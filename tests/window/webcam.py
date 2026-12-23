"""Blender: what a webcam on top of the screen sees while a head moves in front of it.
blender -b --python tests/window/webcam.py -- job.json
job: { out, width, height, fov, samples, camera: [x, y, z], tilt: degrees down, frames: [{ eye: [x, y, z], yaw, pitch, roll }] }
Metres. Origin = middle of the screen, x = the user's right, y = up, z = toward the user. The head is drawn, nobody real."""
import bpy, json, math, os, sys
from mathutils import Matrix, Vector

job = json.load(open(sys.argv[sys.argv.index('--') + 1])); here = os.path.dirname(os.path.abspath(__file__))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene; link = scene.collection.objects.link

def paint(name, rgb, rough=.55, emit=0):
    m = bpy.data.materials.new(name); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1); b.inputs['Roughness'].default_value = rough
    if emit: b.inputs['Emission Color'].default_value = (*rgb, 1); b.inputs['Emission Strength'].default_value = emit
    return m
skin, lips, brow, hair, white, iris, pupil, shirt, wall, dark = [paint(*a) for a in (('skin', (.62, .36, .25)), ('lips', (.42, .11, .10), .4), ('brow', (.035, .02, .015)), ('hair', (.03, .018, .012), .7), ('white', (.75, .74, .72), .2), ('iris', (.10, .055, .03), .2), ('pupil', (.004, .004, .004), .1), ('shirt', (.05, .09, .2), .9), ('wall', (.45, .43, .40), .9), ('dark', (.10, .02, .02)))]

# The face is the shape the tracker compares with, in cm: x = the head's left, y = up, z = out of the face.
face = json.load(open(os.path.join(here, 'face.json'))); P = face['points']
EYES = [[33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246], [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]]
LIPS = {61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191, 76, 77, 90, 180, 85, 16, 315, 404, 320, 307, 306, 408, 304, 303, 302, 11, 72, 73, 74, 184, 62, 96, 89, 179, 86, 15, 316, 403, 319, 325, 292, 407, 272, 271, 268, 12, 38, 41, 42, 183}
MOUTH = {78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191}
BROWS = [{70, 63, 105, 66, 107, 55, 65, 52, 53, 46}, {300, 293, 334, 296, 336, 285, 295, 282, 283, 276}]
tris = [t for t in face['triangles'] if not any(all(i in e for i in t) for e in EYES)]
mesh = bpy.data.meshes.new('face'); mesh.from_pydata(P, [], tris)
for m in (skin, lips, brow, dark): mesh.materials.append(m)
for p, t in zip(mesh.polygons, tris):
    p.use_smooth = True; s = set(t)
    p.material_index = 3 if s <= MOUTH else 1 if s <= LIPS else 2 if any(s <= b for b in BROWS) else 0
head = bpy.data.objects.new('head', None); link(head)
def part(o, mat=None):
    link(o) if o.name not in scene.collection.objects else None
    o.parent = head
    if mat: o.data.materials.append(mat)
    return o
f = part(bpy.data.objects.new('face', mesh)); sub = f.modifiers.new('s', 'SUBSURF'); sub.levels = sub.render_levels = 2; sub.boundary_smooth = 'PRESERVE_CORNERS'

def ball(name, at, r, mat, parent=True, seg=48):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=seg // 2, radius=1); o = bpy.context.object; o.name = name
    o.scale = r if hasattr(r, '__len__') else (r, r, r); o.location = at; o.data.materials.append(mat); bpy.ops.object.shade_smooth()
    if parent: o.parent = head
    return o
for s in (-1, 1):
    c = (3.15 * s, 2.62, 2.42); e = ball('eye', c, 1.24, white)
    for m in (iris, pupil): e.data.materials.append(m)
    for p in e.data.polygons:
        q = p.center; a = math.degrees(math.acos(max(-1, min(1, q.z / q.length))))
        p.material_index = 2 if a < 11 else 1 if a < 28 else 0  # an iris of 11.7 mm
ball('skull', (0, 2.6, -4.2), (7.35, 9.6, 6.4), skin); ball('hair', (0, 4.6, -5.0), (8.2, 9.3, 8.9), hair)
for s in (-1, 1): ball('ear', (7.7 * s, 1.2, -4.0), (.9, 3.1, 1.8), skin)
ball('neck', (0, -11, -5), (5.6, 9, 5.8), skin); ball('chest', (0, -30, -7), (22, 15, 11), shirt)
EYE = Vector((0, 2.62, 3.4))  # between the pupils
head.scale = (.01, .01, .01)

bpy.ops.mesh.primitive_plane_add(size=6); w = bpy.context.object; w.location = (0, 0, 2.6); w.data.materials.append(wall)
for i, (x, y, wd, hg, c) in enumerate(((-.9, .35, .5, .7, (.15, .2, .25)), (.85, .2, .35, 1.2, (.25, .16, .09)), (.2, .95, .8, .1, (.5, .45, .3)))):
    bpy.ops.mesh.primitive_plane_add(size=1); q = bpy.context.object; q.location = (x, y, 2.55); q.scale = (wd, hg, 1); q.data.materials.append(paint('p%d' % i, c))
def lamp(at, power, size):
    l = bpy.data.lights.new('l', 'AREA'); l.energy = power; l.size = size; o = bpy.data.objects.new('l', l); link(o); o.location = at
    o.rotation_mode = 'QUATERNION'; o.rotation_quaternion = (Vector((0, 0, .6)) - Vector(at)).to_track_quat('-Z', 'Y')
lamp((-.8, 1.1, -.5), 14, .9); lamp((.9, .7, -.3), 8, 1.1); lamp((0, 1.6, 1.4), 14, 1.5)
scene.world = bpy.data.worlds.new('w'); scene.world.use_nodes = True; scene.world.node_tree.nodes['Background'].inputs[0].default_value = (.35, .36, .38, 1)

cam = bpy.data.cameras.new('webcam'); cam.sensor_fit = 'HORIZONTAL'; cam.angle = math.radians(job['fov']); cam.clip_start = .02; co = bpy.data.objects.new('webcam', cam); link(co)
# looks along +z with y up; its picture is not mirrored: the user's right is on the left
co.matrix_world = Matrix.Translation(job['camera']) @ Matrix.Rotation(math.pi, 4, 'Y') @ Matrix.Rotation(-math.radians(job.get('tilt', 0)), 4, 'X'); scene.camera = co
r = scene.render; r.engine = 'BLENDER_EEVEE'; r.resolution_x, r.resolution_y = job['width'], job['height']; r.resolution_percentage = 100
scene.eevee.taa_render_samples = job.get('samples', 8); scene.view_settings.view_transform = 'Standard'
r.image_settings.file_format = 'JPEG'; r.image_settings.quality = 95
for i, fr in enumerate(job['frames']):
    # canonical axes -> room: turned by half a turn about y, so that the face looks at the screen
    turn = Matrix.Rotation(math.pi, 4, 'Y') @ Matrix.Rotation(fr.get('yaw', 0), 4, 'Y') @ Matrix.Rotation(fr.get('pitch', 0), 4, 'X') @ Matrix.Rotation(fr.get('roll', 0), 4, 'Z')
    head.matrix_world = Matrix.Translation(fr['eye']) @ turn @ Matrix.Scale(.01, 4) @ Matrix.Translation(-EYE)
    r.filepath = os.path.join(job['out'], '%05d.jpg' % i); bpy.ops.render.render(write_still=True)
