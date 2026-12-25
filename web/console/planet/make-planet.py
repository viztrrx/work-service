"""Builds the Saints Service planet in Blender: the planet of the app icon
(web/console/make-icons.py) as a real 3D model.

    pip install bpy pillow        (Blender as a Python module), then
    python web/console/planet/make-planet.py
    node scripts/embed-planet.mjs  (puts it into script.js)

or, with Blender itself:  blender -b -P web/console/planet/make-planet.py

Writes, next to this file:
  planet.blend  the scene, to open and change in Blender
  planet.glb    the model the console spins: planet, high clouds, ring and
                their baked textures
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
NIGHT = (0.022, 0.034, 0.082)                          # what the night side still gets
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
streaks = noise(vec('MULTIPLY', W, (1.6, 1.6, 9.0)), 1.5, 8, 0.66, 0.5)
# Threads: thin filaments drawn out along the wind, finer than the bands.
curl = vec('SUBTRACT', noise(W, 13.0, 4, 0.6, 2.0, out=1), (0.5, 0.5, 0.5))
T_ = vec('ADD', vec('MULTIPLY', W, (2.2, 2.2, 15.0)), vec('MULTIPLY', curl, (0.9, 0.9, 2.0)))
threads = add('TexNoise', {'Vector': T_, 'Scale': 2.6, 'Detail': 8.0, 'Roughness': 0.68}, noise_type='RIDGED_MULTIFRACTAL').outputs[0]
fac = math_('ADD', band, math_('MULTIPLY', math_('SUBTRACT', streaks, 0.5), 0.17))
fac = math_('ADD', fac, math_('MULTIPLY', math_('SUBTRACT', threads, 0.45), 0.030))

pale, mist, sea, deep, ink = (0.84, 0.92, 0.90), (0.50, 0.74, 0.77), (0.20, 0.48, 0.58), (0.11, 0.23, 0.42), (0.07, 0.11, 0.28)
clouds = ramp(add, fac, [(0.10, deep), (0.19, sea), (0.26, ink), (0.33, mist), (0.385, pale), (0.43, sea), (0.475, deep),
                         (0.52, mist), (0.565, pale), (0.63, sea), (0.69, deep), (0.75, mist), (0.82, sea), (0.92, pale)])



def blend(kind, t, a, b):
    n = add('Mix', data_type='RGBA', blend_type=kind)
    for k, v in ((0, t), (6, a), (7, b)):
        if isinstance(v, bpy.types.NodeSocket):
            tree.links.new(v, n.inputs[k])
        else:
            n.inputs[k].default_value = v if k == 0 else (*v, 1)
    return n.outputs[2]


def smooth_(v, a, b):
    return add('MapRange', {'Value': v, 'From Min': a, 'From Max': b}, interpolation_type='SMOOTHSTEP').outputs[0]


# Other gases: warm cream and rose in some of the bright bands, violet in the deep.
warm = smooth_(noise(vec('MULTIPLY', W, (0.8, 0.8, 3.2)), 1.9, 3, 0.5), 0.50, 0.68)
clouds = blend('MULTIPLY', math_('MULTIPLY', warm, 0.75), clouds, (1.0, 0.80, 0.74))
cold = smooth_(noise(vec('MULTIPLY', W, (0.9, 0.9, 2.6)), 2.7, 3, 0.5), 0.55, 0.72)
clouds = blend('MULTIPLY', math_('MULTIPLY', cold, 0.6), clouds, (0.74, 0.70, 1.0))
# Threads brighten and darken it, small mottling breaks up what is flat.
clouds = blend('SOFT_LIGHT', 0.75, clouds, ramp(add, threads, [(0.15, (0.12,) * 3), (0.75, (0.95,) * 3)]))
clouds = blend('SOFT_LIGHT', 0.45, clouds, ramp(add, noise(W, 24.0, 5, 0.7, 0.8), [(0.3, (0.2,) * 3), (0.7, (0.85,) * 3)]))
# Darker, bluer poles.
pole = smooth_(math_('ABSOLUTE', add('SeparateXYZ', {0: P}).outputs[2]), 0.72, 1.0)
clouds = blend('MULTIPLY', pole, clouds, (0.42, 0.56, 0.78))

# Storms: long ovals wound up in their own arms, one of them big and rose.
rose = (0.66, 0.40, 0.50)
height = math_('ADD', math_('MULTIPLY', streaks, 0.75), math_('MULTIPLY', threads, 0.20))
for lon, lat, size, eye in [(10, -21, 0.34, rose), (150, 24, 0.24, deep), (238, -34, 0.19, pale), (290, 13, 0.17, deep), (75, 41, 0.13, pale)]:
    lo, la = math.radians(lon), math.radians(lat)
    at = Vector((math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)))
    east, north = Vector((-math.sin(lo), math.cos(lo), 0)), at.cross(Vector((-math.sin(lo), math.cos(lo), 0)))
    off = vec('SUBTRACT', vec('ADD', P, vec('MULTIPLY', fine, (0.13, 0.13, 0.13))), tuple(at))
    dx = add('VectorMath', {0: off, 1: tuple(east)}, operation='DOT_PRODUCT').outputs['Value']
    dy = add('VectorMath', {0: off, 1: tuple(north)}, operation='DOT_PRODUCT').outputs['Value']
    dn = add('VectorMath', {0: off, 1: tuple(at)}, operation='DOT_PRODUCT').outputs['Value']
    d = math_('SQRT', math_('ADD', math_('ADD', math_('POWER', dx, 2.0), math_('POWER', math_('MULTIPLY', dy, 2.05), 2.0)), math_('POWER', dn, 2.0)))
    q = math_('DIVIDE', d, size)
    # Arms that wind into the eye.
    arm = math_('SINE', math_('ADD', math_('MULTIPLY', math_('ARCTAN2', math_('MULTIPLY', dy, 2.05), dx), 2.0), math_('MULTIPLY', q, 11.0)))
    swirl = math_('ADD', math_('ADD', q, math_('MULTIPLY', arm, 0.13)), math_('MULTIPLY', math_('SUBTRACT', threads, 0.45), 0.10))
    out_ = (0.80, 0.66, 0.68) if eye is rose else mist
    tint = ramp(add, swirl, [(0.0, eye), (0.30, out_), (0.50, eye if eye is rose else sea), (0.72, out_), (0.92, mist), (1.0, sea)])
    mask = add('MapRange', {'Value': swirl, 'From Min': 0.66, 'From Max': 1.12, 'To Min': 0.9, 'To Max': 0.0}, interpolation_type='SMOOTHSTEP').outputs[0]
    mix = add('Mix', data_type='RGBA')
    for k, v in ((0, mask), (6, clouds), (7, tint)):
        tree.links.new(v, mix.inputs[k])
    clouds = mix.outputs[2]
    height = math_('ADD', height, math_('MULTIPLY', mask, math_('MULTIPLY', arm, 0.10)))

bump = add('Bump', {'Strength': 0.40, 'Distance': 0.10, 'Height': height}).outputs[0]
emit = add('Emission', {'Color': clouds})
bsdf = add('BsdfPrincipled', {'Base Color': clouds, 'Roughness': 0.62, 'Specular IOR Level': 0.25, 'Normal': bump})
out = add('OutputMaterial')

# ---- High clouds: thin white wisps on a layer of their own, just above. ----
bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=1.02)
veil = bpy.context.object
veil.name = veil.data.name = 'Clouds'
bpy.ops.object.shade_smooth()
vmat = bpy.data.materials.new('High clouds')
veil.data.materials.append(vmat)
add, tree = nodes(vmat)
P = add('VectorMath', {0: add('TexCoord').outputs['Object']}, operation='NORMALIZE').outputs[0]
drift = vec('SUBTRACT', noise(P, 2.3, 4, 0.55, 1.2, out=1), (0.5, 0.5, 0.5))
H = vec('ADD', P, vec('MULTIPLY', drift, (0.7, 0.7, 0.34)))
wisps = noise(vec('MULTIPLY', H, (1.5, 1.5, 5.5)), 2.1, 9, 0.66, 0.9)
where = noise(P, 1.5, 2, 0.5, 0.4)
wisps = math_('MULTIPLY', smooth_(wisps, 0.50, 0.80), smooth_(where, 0.40, 0.62))
wisps = math_('MULTIPLY', wisps, math_('SUBTRACT', 1.0, smooth_(math_('ABSOLUTE', add('SeparateXYZ', {0: P}).outputs[2]), 0.80, 0.97)))
vemit, vout = add('Emission', {'Color': wisps}), add('OutputMaterial')
vtree = tree

# ---- Ring: fine grooves and gaps, clear between them. It turns with the
# planet, so it also has arcs, clumps and faint spokes that go around. ----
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
    a, b = p.index / SEG, (p.index + 1) / SEG
    for li, (u, v) in zip(p.loop_indices, ((0, a), (1, a), (1, b), (0, b))):
        uv.data[li].uv = (u, v)   # out from the planet, and once around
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
ruv = radd('SeparateXYZ', {0: radd('TexCoord').outputs['UV']})
u = ruv.outputs[0]
rm = lambda op, a, b=0.0, c=0.0: radd('Math', {0: a, 1: b, 2: c}, operation=op).outputs[0]
turn = rm('MULTIPLY', ruv.outputs[1], 2 * math.pi)


def around(long, wide, scale, detail, rough):
    """Noise on a closed circle, so there is no seam. long: how many features go around."""
    v = radd('CombineXYZ', {0: rm('MULTIPLY', rm('COSINE', turn), long), 1: rm('MULTIPLY', rm('SINE', turn), long), 2: rm('MULTIPLY', u, wide)}).outputs[0]
    return radd('TexNoise', {'Vector': v, 'Scale': scale, 'Detail': detail, 'Roughness': rough}).outputs[0]


rs = lambda v, a, b, lo=0.0, hi=1.0: radd('MapRange', {'Value': v, 'From Min': a, 'From Max': b, 'To Min': lo, 'To Max': hi}, interpolation_type='SMOOTHSTEP').outputs[0]
arcs = rs(around(1.5, 22.0, 1.6, 5.0, 0.62), 0.36, 0.63, 0.26, 1.0)      # long bright and dark stretches
clumps = rs(around(7.0, 14.0, 1.7, 4.0, 0.6), 0.56, 0.74)                  # knots of ice
spokes = rs(around(5.0, 0.8, 1.5, 3.0, 0.5), 0.48, 0.66, 1.0, 0.48)        # faint shadows across
u3 = radd('CombineXYZ', {0: u}).outputs[0]
g1 = radd('TexNoise', {'Vector': u3, 'Scale': 26.0, 'Detail': 4.0, 'Roughness': 0.7}).outputs[0]
shape = ramp(radd, u, [(0.0, (0, 0, 0)), (0.05, (0.20,) * 3), (0.26, (0.42,) * 3), (0.30, (0.95,) * 3), (0.66, (1, 1, 1)), (0.695, (0.05,) * 3), (0.745, (0.05,) * 3), (0.775, (0.85,) * 3), (0.93, (0.7,) * 3), (1.0, (0, 0, 0))])
groove = radd('MapRange', {'Value': g1, 'From Min': 0.30, 'From Max': 0.62, 'To Min': 0.35, 'To Max': 1.0}).outputs[0]
ralpha = rm('MULTIPLY', rm('MULTIPLY', shape, groove), rm('MULTIPLY', arcs, spokes))
rcol = ramp(radd, rm('ADD', rm('MULTIPLY', rm('MULTIPLY', g1, arcs), spokes), rm('MULTIPLY', clumps, 0.45)), [(0.12, (0.42, 0.42, 0.42)), (0.52, (0.86, 0.86, 0.86)), (0.9, (1.0, 1.0, 1.0))])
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


sky, relief, wisp = image('surface', 2048, 1024), image('relief', 1024, 512, True), image('clouds', 1024, 512)
ptree = mat.node_tree
bake(planet, ptree, out, emit.outputs[0], sky, samples=8)
bake(planet, ptree, out, bsdf.outputs[0], relief, 'NORMAL')
strip = image('wisps', 1024, 512, True)
bake(veil, vtree, vout, vemit.outputs[0], strip)
wp = list(strip.pixels)
wisp.pixels = [v for i in range(0, len(wp), 4) for v in (1.0, 1.0, 1.0, wp[i])]


RW, RH = 256, 1024


def ring_strip(source):
    """The ring's texture unrolled: across it, and once around. Read off the nodes with a flat strip."""
    bpy.ops.mesh.primitive_plane_add(size=1)
    o = bpy.context.object
    o.data.materials.append(rmat)
    img = image('strip', RW, RH, True)
    bake(o, rtree, rout, source, img)
    px = list(img.pixels)
    bpy.data.objects.remove(o)
    bpy.data.images.remove(img)
    return px


col, alp = ring_strip(remit.outputs[0]), ring_strip(ralpha_emit.outputs[0])
band_img = image('ring', RW, RH)
srgb = lambda c: 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
band_img.pixels = [v for i in range(0, len(col), 4) for v in (srgb(col[i]), srgb(col[i + 1]), srgb(col[i + 2]), alp[i])]
# Baked large, kept small: the planet is about 300 real pixels wide on a phone.
for i, size in ((sky, (1024, 512)), (relief, (512, 256)), (wisp, (512, 256)), (band_img, (128, 1024))):
    i.scale(*size)
for i in (sky, relief, wisp, band_img):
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
m4 = bpy.data.materials.new('Clouds')
a4, t4 = nodes(m4)
t4.links.new(a4('BsdfPrincipled', {'Base Color': (0.92, 0.97, 1.0, 1), 'Alpha': a4('TexImage', image=wisp).outputs[1], 'Roughness': 1.0, 'Specular IOR Level': 0.0}).outputs[0], a4('OutputMaterial').inputs[0])
veil.data.materials[0] = m4

if not PREVIEW:
    for name, src in (('Planet (nodes)', mat), ('High clouds (nodes)', vmat), ('Ring (nodes)', rmat)):
        src.name = name
        src.use_fake_user = True   # kept in the .blend, to change and bake again
    bpy.ops.object.select_all(action='DESELECT')
    planet.select_set(True)
    ring.select_set(True)
    veil.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(HERE / 'planet.glb'), export_format='GLB', use_selection=True, export_apply=True,
                              export_image_format='WEBP', export_image_quality=72, export_vertex_color='MATERIAL', export_animations=False, export_yup=True)

# ---- The scene: pose, two lights, camera. (Screen x right, y up, z to you.) ----
tilt = bpy.data.objects.new('Tilt', None)
scene.collection.objects.link(tilt)
planet.parent = ring.parent = veil.parent = tilt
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
# Everything turns together. (The ring's colors belong to the light, not the
# ice: the console keeps teal on the left while the ring goes around.)
for o in (planet, veil, ring):
    for frame, a in ((1, 0), (577, 2 * math.pi)):
        o.rotation_euler = (0, 0, a)
        o.keyframe_insert('rotation_euler', frame=frame)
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
