"""Blender: a real opening with real things behind it, or a laptop that shows the app's pictures, both seen by a camera that
moves like the head did. Same metres and axes as webcam.py.
blender -b --python tests/window/window.py -- job.json
job: { glb } writes the things as a model for the app; { out, width, height, laptop, eyes: [[x, y, z]], pictures?: [file], names: [n] } renders"""
import bpy, bmesh, json, math, os, sys
from mathutils import Matrix, Vector
job = json.load(open(sys.argv[sys.argv.index('--') + 1]))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene; link = scene.collection.objects.link
things = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'things.json')))

def paint(name, rgb, glow=0):
    m = bpy.data.materials.new(name); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1); b.inputs['Roughness'].default_value = .8
    if glow: b.inputs['Emission Color'].default_value = (*rgb, 1); b.inputs['Emission Strength'].default_value = glow
    return m
def box(name, lo, hi, mat):
    c = [(a + b) / 2 for a, b in zip(lo, hi)]; bpy.ops.mesh.primitive_cube_add(size=1, location=c); o = bpy.context.object
    o.name = name; o.scale = [b - a for a, b in zip(lo, hi)]; o.data.materials.append(mat); return o
def build(floor):
    grey = paint('grey', (.32, .36, .40)); pole = paint('pole', (.5, .5, .5)); all = []
    for t in things['balls']:
        x, y, z = t['at']; bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=t['r'], location=t['at']); o = bpy.context.object
        o.name = t['name']; o.data.materials.append(paint(t['name'], t['rgb'])); bpy.ops.object.shade_smooth(); all.append(o)
        all.append(box('pole', (x - .0015, floor, z - .0015), (x + .0015, y - t['r'], z + .0015), pole))
    for b in things['boxes']: all.append(box('box', b['lo'], b['hi'], grey))
    return all

if 'glb' in job:
    build(things['floor'])
    # Our axes are already those of the file.
    bpy.ops.export_scene.gltf(filepath=job['glb'], export_format='GLB', export_yup=False, export_apply=True); sys.exit(0)

L = job['laptop']; w, h = L['width'] / 2, L['height'] / 2
bezel = paint('bezel', (.012, .012, .014)); B = .012
for lo, hi in (((-w - B, h, -.004), (w + B, h + B, 0)), ((-w - B, -h - B, -.004), (w + B, -h, 0)), ((-w - B, -h, -.004), (-w, h, 0)), ((w, -h, -.004), (w + B, h, 0))): box('frame', lo, hi, bezel)
desk = paint('desk', (.16, .12, .09)); box('desk', (-2, -h - .05, -1.5), (2, -h - .03, .6), desk); box('base', (-w - B, -h - .03, 0), (w + B, -h - .012, .22), paint('base', (.10, .10, .11)))
wall = paint('wall', (.20, .20, .21)); box('back', (-3, -2, -1.6), (3, 2, -1.55), wall)
def lamp(at, to, power, size):
    l = bpy.data.lights.new('l', 'AREA'); l.energy = power; l.size = size; o = bpy.data.objects.new('l', l); link(o); o.location = at
    o.rotation_mode = 'QUATERNION'; o.rotation_quaternion = (Vector(to) - Vector(at)).to_track_quat('-Z', 'Y')
lamp((.5, 1.2, .8), (0, 0, 0), 8, .8)
scene.world = bpy.data.worlds.new('w'); scene.world.use_nodes = True; scene.world.node_tree.nodes['Background'].inputs[0].default_value = (.03, .03, .035, 1)

pictures = job.get('pictures')
if pictures:
    # A screen: what is on it is flat, whatever it shows.
    m = bpy.data.materials.new('screen'); m.use_nodes = True; n = m.node_tree.nodes; n.clear(); tex = n.new('ShaderNodeTexImage'); em = n.new('ShaderNodeEmission'); o = n.new('ShaderNodeOutputMaterial')
    m.node_tree.links.new(tex.outputs[0], em.inputs[0]); m.node_tree.links.new(em.outputs[0], o.inputs[0]); tex.extension = 'EXTEND'
    me = bpy.data.meshes.new('s'); me.from_pydata([(-w, -h, -.002), (w, -h, -.002), (w, h, -.002), (-w, h, -.002)], [], [(0, 1, 2, 3)]); uv = me.uv_layers.new()
    for i, c in enumerate(((0, 0), (1, 0), (1, 1), (0, 1))): uv.data[i].uv = c
    me.materials.append(m); link(bpy.data.objects.new('screen', me))
else:
    # A hole in the lid, and behind it a box as wide and high as the hole.
    D = things['depth']; line = .0006
    def side(name, corners, base, nu, nv):
        me = bpy.data.meshes.new(name); me.from_pydata(corners, [], [(0, 1, 2, 3)]); uv = me.uv_layers.new()
        for i, c in enumerate(((0, 0), (nu, 0), (nu, nv), (0, nv))): uv.data[i].uv = c
        m = bpy.data.materials.new(name); m.use_nodes = True; t = m.node_tree; n = t.nodes; b = n['Principled BSDF']; b.inputs['Roughness'].default_value = .9
        br = n.new('ShaderNodeTexBrick'); br.offset = 0; br.squash = 1; br.inputs['Scale'].default_value = 1; br.inputs['Brick Width'].default_value = 1; br.inputs['Row Height'].default_value = 1; br.inputs['Mortar Size'].default_value = .012; br.inputs['Mortar Smooth'].default_value = 0
        c = n.new('ShaderNodeTexCoord'); t.links.new(c.outputs['UV'], br.inputs['Vector'])
        for k in ('Color1', 'Color2'): br.inputs[k].default_value = (*base, 1)
        br.inputs['Mortar'].default_value = (.10, .42, .52, 1); t.links.new(br.outputs['Color'], b.inputs['Base Color']); me.materials.append(m); link(bpy.data.objects.new(name, me))
    nx, ny, nz = round(2 * w / .05), round(2 * h / .05), round(D / .05)
    side('floor', [(-w, -h, 0), (w, -h, 0), (w, -h, -D), (-w, -h, -D)], (.05, .10, .15), nx, nz); side('ceiling', [(-w, h, -D), (w, h, -D), (w, h, 0), (-w, h, 0)], (.02, .04, .06), nx, nz)
    side('left', [(-w, -h, 0), (-w, -h, -D), (-w, h, -D), (-w, h, 0)], (.035, .07, .11), nz, ny); side('right', [(w, -h, -D), (w, -h, 0), (w, h, 0), (w, h, -D)], (.035, .07, .11), nz, ny)
    side('end', [(-w, -h, -D), (w, -h, -D), (w, h, -D), (-w, h, -D)], (.035, .07, .11), nx, ny)
    build(-h)
    lamp((0, h - .004, -.2), (0, -h, -.2), .9, .16); lamp((0, h - .004, -.55), (0, -h, -.55), .7, .16)

cam = bpy.data.cameras.new('eye'); cam.sensor_fit = 'HORIZONTAL'; cam.angle = math.radians(job.get('fov', 42)); cam.clip_start = .02; co = bpy.data.objects.new('eye', cam); link(co); co.rotation_mode = 'QUATERNION'; scene.camera = co
r = scene.render; r.engine = 'BLENDER_EEVEE'; r.resolution_x, r.resolution_y = job['width'], job['height']; r.resolution_percentage = 100
scene.eevee.taa_render_samples = job.get('samples', 12); scene.view_settings.view_transform = 'Standard'
r.image_settings.file_format = 'PNG'; r.image_settings.compression = 20
last = None
for i, eye in enumerate(job['eyes']):
    co.location = eye; f = (Vector((0, 0, 0)) - Vector(eye)).normalized(); right = f.cross(Vector((0, 1, 0))).normalized(); up = right.cross(f)
    co.rotation_quaternion = Matrix((right, up, -f)).transposed().to_quaternion()
    if pictures:
        if last: bpy.data.images.remove(last)
        last = tex.image = bpy.data.images.load(pictures[i])
    r.filepath = os.path.join(job['out'], '%05d.png' % job['names'][i]); bpy.ops.render.render(write_still=True)
