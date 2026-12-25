"""Builds the Saints Service planet in Blender: the planet of the app icon
(web/console/make-icons.py) as a real 3D model.

    pip install bpy pillow        (Blender as a Python module), then
    python web/console/planet/make-planet.py
    node scripts/embed-planet.mjs  (puts it into script.js)

or, with Blender itself:  blender -b -P web/console/planet/make-planet.py

Writes, next to this file:
  planet.blend  the scene, to open and change in Blender
  planet.glb    the model the console spins: planet, ring and baked textures
  planet.webp   a still, shown until the model runs (and where it can't)
--preview <file.png> only renders one large picture.
"""
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

HERE = Path(__file__).resolve().parent
PREVIEW = sys.argv[sys.argv.index('--preview') + 1] if '--preview' in sys.argv else ''

# The pose and the light. script.js (PLANET VIEW) uses the same numbers.
ROLL, PITCH = math.radians(-17), math.radians(20)   # ring: left end up, seen a little from above
RING = (1.42, 2.02)                                  # inner and outer radius; the planet's is 1
CAM = 11.0                                           # camera distance
KEY = ((-0.62, 0.50, 0.46), (0.50, 1.0, 0.95), 3.5)   # the sun: upper left, teal-white; makes the shadows
FILL = ((0.62, -0.70, 0.30), (0.42, 0.17, 1.0), 1.9)  # the sky's violet horizon, from below on the right
NIGHT = (0.030, 0.045, 0.10)                          # what the night side still gets
AIR = 1.075                                           # the atmosphere's outer edge

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.view_settings.view_transform = 'Standard'


def nodes(mat):
    mat.use_nodes = True
    mat.node_tree.nodes.clear()
    tree = mat.node_tree

    def add(kind, inputs=None, **props):
        n = tree.nodes.new('ShaderNode' + kind)
        for k, v in props.items():
            setattr(n, k, v)
        for k, v in (inputs or {}).items():
            if isinstance(v, bpy.types.NodeSocket):
                tree.links.new(v, n.inputs[k])
            else:
                n.inputs[k].default_value = v
        return n
    return add, tree


def ramp(add, fac, stops):
    n = add('ValToRGB', {0: fac})
    el = n.color_ramp.elements
    while len(el) < len(stops):
        el.new(0.5)
    for e, (at, c) in zip(el, stops):
        e.position = at
        e.color = (*c, 1)
    return n.outputs[0]


# ---- Planet: a cloud world. Bands bent by turbulence, streaks, storms. ----
bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=1)
planet = bpy.context.object
planet.name = planet.data.name = 'Planet'
bpy.ops.object.shade_smooth()

mat = bpy.data.materials.new('Clouds')
planet.data.materials.append(mat)
add, tree = nodes(mat)
pos = add('Normalize') if hasattr(bpy.types, 'ShaderNodeNormalize') else add('VectorMath', operation='NORMALIZE')
tree.links.new(add('TexCoord').outputs['Object'], pos.inputs[0])
P = pos.outputs[0]


def math_(op, a, b=0.0, c=0.0, clamp=False):
    return add('Math', {0: a, 1: b, 2: c}, operation=op, use_clamp=clamp).outputs[0]


def vec(op, a, b):
    return add('VectorMath', {0: a, 1: b}, operation=op).outputs[0]


def noise(v, scale, detail=5.0, rough=0.55, distort=0.0, out=0):
    return add('TexNoise', {'Vector': v, 'Scale': scale, 'Detail': detail, 'Roughness': rough, 'Distortion': distort}).outputs[out]


# Large, then small swirls push the bands around.
swirl = vec('SUBTRACT', noise(P, 1.7, 3, 0.5, 0.6, out=1), (0.5, 0.5, 0.5))
fine = vec('SUBTRACT', noise(P, 5.5, 5, 0.6, 1.4, out=1), (0.5, 0.5, 0.5))
W = vec('ADD', vec('ADD', P, vec('MULTIPLY', swirl, (0.6, 0.6, 0.55))), vec('MULTIPLY', fine, (0.25, 0.25, 0.17)))
z = add('SeparateXYZ', {0: W}).outputs[2]
band = math_('MULTIPLY_ADD', z, 0.5, 0.5)
streaks = noise(vec('MULTIPLY', W, (1.6, 1.6, 9.0)), 1.5, 7, 0.62, 0.5)
fac = math_('ADD', band, math_('MULTIPLY', math_('SUBTRACT', streaks, 0.5), 0.17))

pale, mist, sea, deep, ink = (0.84, 0.92, 0.90), (0.50, 0.74, 0.77), (0.20, 0.48, 0.58), (0.11, 0.23, 0.42), (0.07, 0.11, 0.28)
clouds = ramp(add, fac, [(0.10, deep), (0.19, sea), (0.26, ink), (0.33, mist), (0.385, pale), (0.43, sea), (0.475, deep),
                         (0.52, mist), (0.565, pale), (0.63, sea), (0.69, deep), (0.75, mist), (0.82, sea), (0.92, pale)])

# Storms: flat ovals with a bright rim, so the turning is easy to see.
height = streaks
for lon, lat, size, eye in [(10, -21, 0.30, pale), (150, 24, 0.22, deep), (238, -34, 0.19, pale), (290, 13, 0.17, deep), (75, 41, 0.13, pale)]:
    lo, la = math.radians(lon), math.radians(lat)
    at = Vector((math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)))
    east, north = Vector((-math.sin(lo), math.cos(lo), 0)), at.cross(Vector((-math.sin(lo), math.cos(lo), 0)))
    off = vec('SUBTRACT', vec('ADD', P, vec('MULTIPLY', fine, (0.09, 0.09, 0.09))), tuple(at))
    dx = add('VectorMath', {0: off, 1: tuple(east)}, operation='DOT_PRODUCT').outputs['Value']
    dy = add('VectorMath', {0: off, 1: tuple(north)}, operation='DOT_PRODUCT').outputs['Value']
    dn = add('VectorMath', {0: off, 1: tuple(at)}, operation='DOT_PRODUCT').outputs['Value']
    d = math_('SQRT', math_('ADD', math_('ADD', math_('POWER', dx, 2.0), math_('POWER', math_('MULTIPLY', dy, 1.75), 2.0)), math_('POWER', dn, 2.0)))
    q = math_('DIVIDE', d, size)
    # Arms that wind into the eye.
    arm = math_('SINE', math_('ADD', math_('MULTIPLY', math_('ARCTAN2', math_('MULTIPLY', dy, 1.75), dx), 2.0), math_('MULTIPLY', q, 9.0)))
    tint = ramp(add, math_('ADD', q, math_('MULTIPLY', arm, 0.07)), [(0.0, eye), (0.34, mist if eye is pale else sea), (0.62, sea if eye is pale else mist), (0.80, pale), (1.0, sea)])
    mask = add('MapRange', {'Value': q, 'From Min': 0.82, 'From Max': 1.08, 'To Min': 1.0, 'To Max': 0.0}, interpolation_type='SMOOTHSTEP').outputs[0]
    mix = add('Mix', data_type='RGBA')
    for k, v in ((0, mask), (6, clouds), (7, tint)):
        tree.links.new(v, mix.inputs[k])
    clouds = mix.outputs[2]
    height = math_('ADD', height, math_('MULTIPLY', mask, math_('MULTIPLY', arm, 0.10)))

bump = add('Bump', {'Strength': 0.40, 'Distance': 0.10, 'Height': height}).outputs[0]
emit = add('Emission', {'Color': clouds})
bsdf = add('BsdfPrincipled', {'Base Color': clouds, 'Roughness': 0.62, 'Specular IOR Level': 0.25, 'Normal': bump})
out = add('OutputMaterial')

# ---- Ring: fine grooves and gaps, clear between them. ----
SEG = 96
verts, faces = [], []
for i in range(SEG):
    a = 2 * math.pi * i / SEG
    for r in RING:
        verts.append((r * math.cos(a), r * math.sin(a), 0))
for i in range(SEG):
    j = (i + 1) % SEG
    faces.append((2 * i, 2 * i + 1, 2 * j + 1, 2 * j))
me = bpy.data.meshes.new('Ring')
me.from_pydata(verts, [], faces)
uv = me.uv_layers.new(name='UVMap')
for p in me.polygons:
    for li, (u, v) in zip(p.loop_indices, ((0, 0.5), (1, 0.5), (1, 0.5), (0, 0.5))):
        uv.data[li].uv = (u, v)   # only the distance from the planet matters
# Teal at the left end, violet at the right, as in the icon.
tint = me.color_attributes.new('Tint', 'FLOAT_COLOR', 'POINT')
for i, v in enumerate(verts):
    k = v[0] / RING[1] * 0.5 + 0.5
    tint.data[i].color = (*[a + (b - a) * k for a, b in zip((0.10, 0.86, 0.68), (0.42, 0.20, 1.0))], 1)
ring = bpy.data.objects.new('Ring', me)
scene.collection.objects.link(ring)
rmat = bpy.data.materials.new('Ring')
me.materials.append(rmat)
radd, rtree = nodes(rmat)
u = radd('SeparateXYZ', {0: radd('TexCoord').outputs['UV']}).outputs[0]
u3 = radd('CombineXYZ', {0: u}).outputs[0]
g1 = radd('TexNoise', {'Vector': u3, 'Scale': 26.0, 'Detail': 4.0, 'Roughness': 0.7}).outputs[0]
shape = ramp(radd, u, [(0.0, (0, 0, 0)), (0.05, (0.20,) * 3), (0.26, (0.42,) * 3), (0.30, (0.95,) * 3), (0.66, (1, 1, 1)), (0.695, (0.05,) * 3), (0.745, (0.05,) * 3), (0.775, (0.85,) * 3), (0.93, (0.7,) * 3), (1.0, (0, 0, 0))])
groove = radd('MapRange', {'Value': g1, 'From Min': 0.30, 'From Max': 0.62, 'To Min': 0.35, 'To Max': 1.0}).outputs[0]
ralpha = radd('Math', {0: shape, 1: groove}, operation='MULTIPLY').outputs[0]
rcol = ramp(radd, g1, [(0.3, (0.62, 0.62, 0.62)), (0.65, (1.0, 1.0, 1.0))])
remit = radd('Emission', {'Color': rcol})
ralpha_emit = radd('Emission', {'Color': ralpha})
rout = radd('OutputMaterial')

# ---- Bake the materials into textures the console can show. ----
scene.render.bake.margin = 4


def bake(obj, tree_, out_, shader, img, kind='EMIT', samples=16):
    n = tree_.nodes.new('ShaderNodeTexImage')
    n.image = img
    tree_.nodes.active = n
    tree_.links.new(shader, out_.inputs[0])
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scene.cycles.samples = samples
    bpy.ops.object.bake(type=kind)
    tree_.nodes.remove(n)


def image(name, w, h, data=False):
    img = bpy.data.images.new(name, w, h, alpha=True, is_data=data)
    img.generated_color = (0, 0, 0, 1)
    return img


sky, relief = image('clouds', 1024, 512), image('relief', 512, 256, True)
bake(planet, tree, out, emit.outputs[0], sky)
bake(planet, tree, out, bsdf.outputs[0], relief, 'NORMAL')


def ring_strip(source):
    """The ring's texture is one line along its width: read it off the nodes with a flat strip."""
    bpy.ops.mesh.primitive_plane_add(size=1)
    o = bpy.context.object
    o.data.materials.append(rmat)
    img = image('strip', 256, 8, True)
    bake(o, rtree, rout, source, img)
    px = list(img.pixels)
    bpy.data.objects.remove(o)
    bpy.data.images.remove(img)
    return px


col, alp = ring_strip(remit.outputs[0]), ring_strip(ralpha_emit.outputs[0])
band_img = image('ring', 256, 8)
srgb = lambda c: 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
band_img.pixels = [v for i in range(0, len(col), 4) for v in (srgb(col[i]), srgb(col[i + 1]), srgb(col[i + 2]), alp[i])]
for i in (sky, relief, band_img):
    i.pack()

# The finished materials use the textures (this is what glTF can carry).
m2 = bpy.data.materials.new('Planet')
a2, t2 = nodes(m2)
nm = a2('NormalMap', {'Color': a2('TexImage', image=relief).outputs[0]})
t2.links.new(a2('BsdfPrincipled', {'Base Color': a2('TexImage', image=sky).outputs[0], 'Roughness': 0.62, 'Specular IOR Level': 0.25, 'Normal': nm.outputs[0]}).outputs[0], a2('OutputMaterial').inputs[0])
planet.data.materials[0] = m2
m3 = bpy.data.materials.new('Rings')
a3, t3 = nodes(m3)
ti = a3('TexImage', image=band_img)
dye = a3('Mix', data_type='RGBA', blend_type='MULTIPLY')
dye.inputs[0].default_value = 1
t3.links.new(ti.outputs[0], dye.inputs[6])
t3.links.new(a3('VertexColor', layer_name='Tint').outputs[0], dye.inputs[7])
t3.links.new(a3('BsdfPrincipled', {'Base Color': dye.outputs[2], 'Alpha': ti.outputs[1], 'Roughness': 0.9, 'Specular IOR Level': 0.0}).outputs[0], a3('OutputMaterial').inputs[0])
ring.data.materials[0] = m3

if not PREVIEW:
    for name, src in (('Planet (nodes)', mat), ('Ring (nodes)', rmat)):
        src.name = name
        src.use_fake_user = True   # kept in the .blend, to change and bake again
    bpy.ops.object.select_all(action='DESELECT')
    planet.select_set(True)
    ring.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(HERE / 'planet.glb'), export_format='GLB', use_selection=True, export_apply=True,
                              export_image_format='WEBP', export_image_quality=80, export_vertex_color='MATERIAL', export_animations=False, export_yup=True)

# ---- The scene: pose, two lights, camera. (Screen x right, y up, z to you.) ----
tilt = bpy.data.objects.new('Tilt', None)
scene.collection.objects.link(tilt)
planet.parent = ring.parent = tilt
to_screen = Matrix.Rotation(math.radians(-90), 4, 'X')   # Blender's up is z, the screen's is y
tilt.matrix_world = Matrix.Rotation(ROLL, 4, 'Z') @ Matrix.Rotation(PITCH, 4, 'X') @ to_screen
for name, (d, c, power) in (('Key', KEY), ('Fill', FILL)):
    l = bpy.data.lights.new(name, 'SUN')
    l.color, l.energy, l.angle = c, power, math.radians(2)
    o = bpy.data.objects.new(name, l)
    o.rotation_mode = 'QUATERNION'
    o.rotation_quaternion = Vector(d).to_track_quat('Z', 'Y')
    scene.collection.objects.link(o)
# Atmosphere: a thin shell that glows past the planet's edge, by day.
bpy.ops.mesh.primitive_uv_sphere_add(segments=96, ring_count=48, radius=AIR)
air = bpy.context.object
air.name = 'Atmosphere'
air.visible_shadow = False
bpy.ops.object.shade_smooth()
amat = bpy.data.materials.new('Atmosphere')
air.data.materials.append(amat)
add, tree = nodes(amat)
geo = add('NewGeometry')
N, eye_ = geo.outputs['Normal'], geo.outputs['Incoming']
dot = lambda a, b: add('VectorMath', {0: a, 1: b}, operation='DOT_PRODUCT').outputs['Value']
smooth = lambda v, a, b: add('MapRange', {'Value': v, 'From Min': a, 'From Max': b}, interpolation_type='SMOOTHSTEP').outputs[0]
cosine = dot(N, eye_)
out_at = math_('MULTIPLY', math_('SQRT', math_('SUBTRACT', 1.0, math_('MULTIPLY', cosine, cosine), clamp=True)), AIR)
fade = math_('DIVIDE', math_('SUBTRACT', AIR, out_at), AIR - 1.0, clamp=True)
haze = math_('MULTIPLY', math_('MULTIPLY', fade, fade), smooth(out_at, 0.97, 1.0))
haze = math_('MULTIPLY', haze, math_('SUBTRACT', 1.0, geo.outputs['Backfacing']))
sun, glow = smooth(dot(N, tuple(Vector(KEY[0]).normalized())), -0.25, 0.75), smooth(dot(N, tuple(Vector(FILL[0]).normalized())), 0.1, 1.0)
lamp = lambda c, s: add('Emission', {'Color': (*c, 1), 'Strength': s}).outputs[0]
both = add('AddShader', {0: lamp((0.24, 0.85, 0.95), math_('MULTIPLY', sun, 0.8)), 1: lamp((0.36, 0.20, 1.0), math_('MULTIPLY', glow, 0.55))}).outputs[0]
tree.links.new(add('MixShader', {0: haze, 1: add('BsdfTransparent').outputs[0], 2: both}).outputs[0], add('OutputMaterial').inputs[0])

world = bpy.data.worlds.new('Space')
scene.world = world
world.use_nodes = True
world.node_tree.nodes['Background'].inputs[0].default_value = (*NIGHT, 1)
cam = bpy.data.cameras.new('Camera')
cam.sensor_fit = 'HORIZONTAL'
cam.angle = 2 * math.atan(2.12 / CAM)
co = bpy.data.objects.new('Camera', cam)
co.location = (0, 0, CAM)
scene.collection.objects.link(co)
scene.camera = co
scene.frame_end = 576   # one turn in 24 s
planet.rotation_euler = (0, 0, 0)
planet.keyframe_insert('rotation_euler', frame=1)
planet.rotation_euler = (0, 0, 2 * math.pi)
planet.keyframe_insert('rotation_euler', frame=577)
scene.frame_set(1)

scene.render.film_transparent = True
scene.cycles.use_denoising = False
scene.cycles.samples = 128 if PREVIEW else 256
w = 1200 if PREVIEW else 368
scene.render.resolution_x, scene.render.resolution_y = w, round(w * 0.56)
scene.render.image_settings.color_mode = 'RGBA'
if PREVIEW:
    scene.render.filepath = str(Path(PREVIEW).resolve())
else:
    scene.render.image_settings.file_format = 'WEBP'
    scene.render.image_settings.quality = 82
    scene.render.filepath = str(HERE / 'planet.webp')
bpy.ops.render.render(write_still=True)
if not PREVIEW:
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(HERE / 'planet.blend'), compress=True)
