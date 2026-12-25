"""The sky behind the planet on Welcome, made in Blender: a blue and violet
glow over a dark horizon, and stars. Run like make-planet.py (same folder).

  sky.webp    the horizon, wide; soft everywhere, so it can be stretched
  stars.webp  a square of stars on nothing, that repeats without a seam
"""
import math
import random
from pathlib import Path

import bpy

HERE = Path(__file__).resolve().parent


def scene_(w, h, view, samples):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.device, s.cycles.samples, s.cycles.use_denoising = 'CPU', samples, False
    s.view_settings.view_transform = 'Standard'
    s.render.resolution_x, s.render.resolution_y = w, h
    s.render.image_settings.file_format = 'WEBP'
    cam = bpy.data.cameras.new('Camera')
    cam.type, cam.sensor_fit, cam.ortho_scale = 'ORTHO', 'HORIZONTAL', view
    o = bpy.data.objects.new('Camera', cam)
    o.location = (0, 0, 5)
    s.collection.objects.link(o)
    s.camera = o
    return s


def glow(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.node_tree.nodes.clear()

    def add(kind, inputs=None, **props):
        n = m.node_tree.nodes.new('ShaderNode' + kind)
        for k, v in props.items():
            setattr(n, k, v)
        for k, v in (inputs or {}).items():
            if isinstance(v, bpy.types.NodeSocket):
                m.node_tree.links.new(v, n.inputs[k])
            else:
                n.inputs[k].default_value = v
        return n
    return m, add


# ---- Horizon. The picture is 3.2 wide and h high. ----
def horizon(name, w_px, h_px, top, reach, light):
    """top: how high the horizon is; reach: how far the glow climbs; light: how bright it all is."""
    h = 3.2 * h_px / w_px
    s = scene_(w_px, h_px, 3.2, 64)
    bpy.ops.mesh.primitive_plane_add(size=4)
    plane = bpy.context.object
    mat, add = glow('Sky')
    plane.data.materials.append(mat)
    P = add('NewGeometry').outputs['Position']
    m = lambda op, a, b=0.0, c=0.0: add('Math', {0: a, 1: b, 2: c}, operation=op).outputs[0]
    # Height over the curve of a very large world.
    R = 9.0
    centre = (0.25, top - h / 2 - R, 0)
    up = m('SUBTRACT', add('VectorMath', {0: P, 1: centre}, operation='DISTANCE').outputs['Value'], R)
    up = m('DIVIDE', up, reach)
    x = add('SeparateXYZ', {0: P}).outputs[0]

    def ramp(v, stops):
        n = add('ValToRGB', {0: v})
        el = n.color_ramp.elements
        n.color_ramp.interpolation = 'EASE'
        while len(el) < len(stops):
            el.new(0.5)
        for e, (at, c) in zip(el, stops):
            e.position, e.color = at, (*c, 1)
        return n.outputs[0]

    def mix(kind, t, a, b):
        n = add('Mix', data_type='RGBA', blend_type=kind)
        for k, v in ((0, t), (6, a), (7, b)):
            if isinstance(v, bpy.types.NodeSocket):
                mat.node_tree.links.new(v, n.inputs[k])
            else:
                n.inputs[k].default_value = v if k == 0 else (*v, 1)
        return n.outputs[2]

    blue = ramp(up, [(0.0, (0.42, 0.66, 1.0)), (0.018, (0.12, 0.30, 0.95)), (0.10, (0.045, 0.10, 0.50)), (0.30, (0.016, 0.030, 0.17)), (0.75, (0.006, 0.009, 0.050))])
    violet = ramp(up, [(0.0, (0.80, 0.52, 1.0)), (0.018, (0.38, 0.14, 0.92)), (0.10, (0.14, 0.050, 0.46)), (0.30, (0.045, 0.020, 0.17)), (0.75, (0.012, 0.008, 0.055))])
    side = add('MapRange', {'Value': x, 'From Min': -1.3, 'From Max': 1.1}, interpolation_type='SMOOTHSTEP').outputs[0]
    sky = mix('MIX', side, blue, violet)
    # Thin clouds of light, bent along the horizon.
    drift = add('VectorMath', {0: P, 1: (0.9, 2.1, 1)}, operation='MULTIPLY').outputs[0]
    fog = add('TexNoise', {'Vector': drift, 'Scale': 1.5, 'Detail': 6.0, 'Roughness': 0.55, 'Distortion': 0.8}).outputs[0]
    fog = add('MapRange', {'Value': fog, 'From Min': 0.46, 'From Max': 0.80}, interpolation_type='SMOOTHSTEP').outputs[0]
    sky = mix('ADD', m('MULTIPLY', fog, 0.75), sky, mix('MIX', side, (0.020, 0.075, 0.30), (0.12, 0.030, 0.30)))
    # The world below: night, with a little of the glow in its air.
    ground = ramp(m('MULTIPLY', up, -1.0), [(0.0, (0.060, 0.045, 0.26)), (0.03, (0.012, 0.012, 0.075)), (0.15, (0.003, 0.004, 0.020))])
    edge = add('MapRange', {'Value': up, 'From Min': -0.004, 'From Max': 0.004}, interpolation_type='SMOOTHSTEP').outputs[0]
    mat.node_tree.links.new(add('Emission', {'Color': mix('MIX', edge, ground, sky), 'Strength': light}).outputs[0], add('OutputMaterial').inputs[0])
    s.render.image_settings.quality = 84
    s.render.filepath = str(HERE / name)
    bpy.ops.render.render(write_still=True)


horizon('sky.webp', 1280, 400, top=0.15, reach=1.0, light=1.0)
horizon('night.webp', 1600, 1000, top=0.09, reach=2.1, light=0.62)

# ---- Stars: small glowing balls, copied over the edges so the square repeats. ----
s = scene_(560, 560, 1.0, 128)
s.render.film_transparent = True
s.render.image_settings.color_mode = 'RGBA'
rnd = random.Random(7)
tints = []
for i, c in enumerate([(1, 1, 1), (0.70, 0.82, 1.0), (0.86, 0.74, 1.0)]):
    mat, add = glow('Star %d' % i)
    mat.node_tree.links.new(add('Emission', {'Color': (*c, 1), 'Strength': 1.0}).outputs[0], add('OutputMaterial').inputs[0])
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=1, location=(9, 9, 0))
    bpy.context.object.data.materials.append(mat)
    tints.append(bpy.context.object.data)
for _ in range(95):
    x, y, big = rnd.random() - 0.5, rnd.random() - 0.5, rnd.random() ** 5
    r = 0.0011 + 0.0030 * big
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            if abs(x + dx) < 0.51 and abs(y + dy) < 0.51:
                o = bpy.data.objects.new('Star', rnd.choice(tints) if dx == dy == 0 else tints[0])
                o.location, o.scale = (x + dx, y + dy, 0), (r, r, r)
                s.collection.objects.link(o)
s.render.image_settings.quality = 70
s.render.filepath = str(HERE / 'stars.webp')
bpy.ops.render.render(write_still=True)
