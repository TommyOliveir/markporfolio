// Builds the realistic cars and jeepneys for the "Where's Mark?" walk. It reads the downloaded models in
// assets/vehicles/ (git-ignored: the originals are large) and writes a compressed GLB for each, plus a
// "-lite" one for phones, to public/models/cars/. Each comes out in metres, front to +z, standing on the
// ground at the origin; each wheel on a node of its own at its hub (so the page can spin and steer it);
// plain-coloured parts merged into a few vertex-coloured meshes; and the model's credit, seats and
// camera views in the scene's extras.
//
//   node scripts/build-vehicles.mjs
//
// Both models are CC BY 4.0: the page credits them (the credit is read from each file, not typed in).

import { statSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { Logger, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTTextureWebP } from "@gltf-transform/extensions";
import {
  compactPrimitive,
  compressTexture,
  dedup,
  joinPrimitives,
  meshopt,
  prune,
  simplifyPrimitive,
  weld,
} from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import { Box3, BufferAttribute, BufferGeometry, Color, Matrix3, Matrix4, Quaternion, Vector3 } from "three";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = joinPath(ROOT, "assets", "vehicles");
const OUT = joinPath(ROOT, "public", "models", "cars");

/**
 * - `length`: metres nose to tail (null: the model is in metres already)
 * - `drop`: nodes to leave out (badges, stray planes)
 * - `wheelParts`: nodes holding all four wheels' parts in one mesh, split here by corner
 * - `wheelGroups`: or, ancestors that each hold one wheel
 * - `tyres`: or, the material the tyres are made of: each tyre, and every triangle inside it, is a wheel
 * - `level`: sit the model level on its rear axle (for one that comes rolled a little to one side)
 * - `raise`: lifts everything higher than `above` metres by `by` (a roof too low for real people)
 * - `kinds`: material names → paint (recoloured per vehicle), glass, brakelight, headlight; anything else
 *   is merged by colour into "matte" or "metal" (or kept as it is, if it has a texture)
 * - `cabin`: the inside, recoloured: `from` is the material it's made of, `part` names what each triangle
 *   is (a key of CABIN) or leaves it be (null); see carCabin. `roof` picks the roof panel's triangles
 *   (of material `from`) to copy, turned inward and a little lower, as a lining; `panels` adds flat
 *   quads (a CABIN part, four corners in metres)
 * - `seats`: where people sit (y = the seat's top; ry = the way they face), in the original model's frame,
 *   or in metres in the built one if `frame` is "metres"
 * - `views`: where your eyes are when you ride, in the same frame, and which way you look first
 * - `mirror`: the underside of the rear-view mirror, in the same frame (the page hangs a rosary there)
 * - `triangles`: budgets for the full and lite files
 */
const MODELS = {
  car: {
    src: "car.glb",
    length: 4.45,
    drop: /^(logo|logo001|Text001|base)$/, // the Opel badges and lettering, and a stray ground plane
    wheelParts: /^(Object051|Object_56|gum025|Plane019)$/, // rims, tyres, discs and wheel faces, all four
    level: true, // it comes rolled about 2° to the left
    kinds: [
      [/^bodypaint$/, "paint"],
      [/^(glass|windshilds)$/, "glass"],
      [/^red_glass$/, "brakelight"],
      [/^rubber_masks$/, "matte"], // the tyres (and seals) come flagged as metal
      [/^cabin:/, "cabin"],
    ],
    cabin: {
      from: /^(plastic|blackness)$/,
      part: carCabin,
      roof: { from: /^(bodypaint|windshilds)$/, pick: carRoof },
      // the original has no floor, nor footwells: you'd see the road and the front wheels under the dash
      panels: [
        {
          part: "carpet",
          quad: [
            [-0.72, 0.26, -1.6],
            [0.72, 0.26, -1.6],
            [0.72, 0.26, 0.95],
            [-0.72, 0.26, 0.95],
          ],
        },
        {
          part: "carpet",
          quad: [
            [-0.72, 0.26, 0.95],
            [0.72, 0.26, 0.95],
            [0.72, 0.8, 0.95],
            [-0.72, 0.8, 0.95],
          ],
        },
        {
          part: "trim",
          quad: [
            [0.73, 0.26, -1.6],
            [0.73, 0.26, 0.95],
            [0.73, 0.58, 0.95],
            [0.73, 0.58, -1.6],
          ],
        },
        {
          part: "trim",
          quad: [
            [-0.73, 0.26, -1.6],
            [-0.73, 0.26, 0.95],
            [-0.73, 0.58, 0.95],
            [-0.73, 0.58, -1.6],
          ],
        },
      ],
    },
    interior: true,
    frame: "metres",
    // a left-hand-drive car: the driver on its left (+x)
    seats: [
      { x: 0.37, y: 0.64, z: -0.1, ry: 0, driver: true },
      { x: -0.37, y: 0.64, z: -0.1, ry: 0 },
    ],
    views: {
      // the back seat behind the front passenger, looking ahead between the seats
      passenger: { x: -0.34, y: 1.12, z: -1.02, look: 0.12 },
      // the front passenger seat, out through the windscreen
      front: { x: -0.37, y: 1.15, z: -0.22, look: 0 },
    },
    mirror: { x: 0.01, y: 1.268, z: 0.33 }, // under the rear-view mirror, where a rosary hangs
    triangles: [45000, 22000],
    cabinTriangles: [14000, 7000],
  },
  tricycle: {
    src: "tricycle.glb",
    length: 2.3,
    // its roof is low (a real driver's head went through it): lifted, its supports stretched to suit
    raise: { above: 1.45, by: 0.3 },
    tyres: /^01___Default$/,
    kinds: [
      [/^09___Default$/, "paint"], // the sidecar (and the shock absorbers), in each tricycle's own colour
      [/^08___Default$/, "headlight"],
    ],
    interior: true,
    frame: "metres",
    // the motorbike on the left (+x), the sidecar on the right
    seats: [
      { x: 0.44, y: 0.93, z: 0.02, ry: 0, driver: true },
      { x: -0.18, y: 0.54, z: -0.72, ry: 0 }, // the sidecar's bench (added on the page: ride.ts, sidecarBench)
    ],
    views: {
      // in the sidecar, on its bench, looking over its front and a little toward the kerb
      passenger: { x: -0.16, y: 1.3, z: -0.66, look: -0.2 },
      // riding pillion behind the driver, under the roof, looking past the driver's shoulder
      front: { x: 0.7, y: 1.62, z: -0.38, look: 0.12 },
    },
    triangles: [16000, 9000],
  },
  jeepney: {
    src: "jeepney.glb",
    length: null,
    wheelGroups: /\| (Front|Rear) (driver|passenger)-side wheel/,
    kinds: [
      [/^Body_enamel/, "paint"],
      [/windscreen/i, "glass"],
      [/^Ruby_stop_lamp$/, "brakelight"],
      [/headlamp|reflector_facets/i, "headlight"],
    ],
    interior: true,
    // a right-hand-drive model: the wheel (and the driver) on its right (-x)
    seats: [
      { x: -0.45, y: 1.02, z: 0.61, ry: 0, driver: true },
      { x: 0.7, y: 1.04, z: -0.6, ry: -Math.PI / 2 },
      { x: -0.7, y: 1.04, z: -1.0, ry: Math.PI / 2 },
      { x: 0.7, y: 1.04, z: -1.7, ry: -Math.PI / 2 },
      { x: -0.7, y: 1.04, z: -0.2, ry: Math.PI / 2 },
      { x: 0.7, y: 1.04, z: -2.35, ry: -Math.PI / 2 },
    ],
    views: {
      // the right-hand bench near the back, looking across and ahead
      passenger: { x: -0.62, y: 1.78, z: -2.3, look: 0.45 },
      // the front seat beside the driver, looking out through the windscreen
      front: { x: 0.35, y: 1.76, z: 0.6, look: 0 },
    },
    triangles: [60000, 30000],
  },
};

/** The colours a cabin is trimmed in. */
const CABIN = {
  seat: "#2b2a2d", // charcoal bolsters and headrests
  insert: "#77716a", // the seats' centres, in a lighter woven fabric
  dash: "#2a2b2e", // dashboard, console, steering wheel
  panel: "#7a756d", // door panels and pillars
  trim: "#45423f", // the sills
  lining: "#c9c3b6", // the roof lining
  carpet: "#29272a",
};

/**
 * The Astra's inside, by where each piece sits (metres, +x the driver's side, +z ahead): which of CABIN
 * each triangle is, or null to leave it as it was (the outside trim: grilles, mirrors, wipers, and the
 * black surrounds of the windows).
 */
function carCabin(island, tri) {
  if (tri.material === "blackness") return "carpet"; // the black tub under everything: the floor
  const c = island.box.getCenter(new Vector3());
  const s = island.box.getSize(new Vector3());
  if (Math.abs(c.x) > 0.78 || c.y < 0.3 || c.y > 1.5 || c.z < -1.8 || c.z > 0.95) return null;
  // the seats, the front two and the back bench: their middles (facing you) in the lighter fabric
  const front = c.z > -0.7 && c.z < 0.25 && Math.abs(c.x) > 0.15 && Math.abs(c.x) < 0.6;
  const back = c.z > -1.55 && c.z < -0.85 && Math.abs(c.x) < 0.62;
  if ((front || back) && c.y > 0.4 && c.y < 1.35) {
    const facing = tri.normal.z > 0.35 || tri.normal.y > 0.6;
    return s.x > 0.3 && facing && Math.abs(tri.centre.x - c.x) < 0.11 ? "insert" : "seat";
  }
  // the shell round the cabin (door panels, pillars, the edges of the roof)
  if (s.x > 1.2 && s.z > 2.5) return "panel";
  // pieces along the sides: their inner faces; anything facing out is a window surround, seen from the
  // street, and stays black
  if (Math.abs(c.x) > 0.6) return -Math.sign(tri.centre.x) * tri.normal.x < 0.2 ? null : "panel";
  return "dash";
}

/**
 * The Astra's roof over the cabin, which gets a lining under it (the original has none): the painted panel,
 * and the top of its long windscreen, which runs back over the front seats (lined as if its blind were
 * drawn; otherwise its ragged edge shows against the sky).
 */
function carRoof(tri) {
  const c = tri.centre;
  return c.y > 1.3 && Math.abs(c.x) < 0.64 && c.z > -1.7 && c.z < 0.5 && tri.normal.y > 0.5;
}

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const quiet = new Logger(Logger.Verbosity.WARN);
const io = new NodeIO()
  .setLogger(quiet)
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });

const v3 = (a) => new Vector3(a[0], a[1], a[2]);

for (const [id, cfg] of Object.entries(MODELS)) {
  if (process.argv.length > 2 && !process.argv.includes(id)) continue;
  for (const lite of [false, true]) await build(id, cfg, lite);
}

async function build(id, cfg, lite) {
  const doc = await io.read(joinPath(SRC, cfg.src));
  doc.setLogger(quiet);
  const root = doc.getRoot();
  const buffer = root.listBuffers()[0];
  const credit = root.getAsset().extras ?? {};

  // ---- every part baked into the model's frame, tagged with its wheel (if it's part of one) and kind
  const world = (n) => {
    const chain = [];
    for (let x = n; x; x = x.getParentNode()) chain.unshift(x);
    const m = new Matrix4();
    for (const x of chain) m.multiply(new Matrix4().fromArray(x.getMatrix()));
    return m;
  };
  const named = (n, re) => {
    for (let x = n; x; x = x.getParentNode()) if (re.test(x.getName())) return x;
    return null;
  };
  const parts = [];
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || (cfg.drop && named(node, cfg.drop))) continue;
    const m = world(node);
    const n = new Matrix3().getNormalMatrix(m);
    const group = cfg.wheelGroups ? named(node, cfg.wheelGroups) : null;
    const split = cfg.wheelParts ? !!named(node, cfg.wheelParts) : false;
    for (const prim of mesh.listPrimitives()) {
      const p = bake(doc, prim, m, n, buffer);
      parts.push({ prim: p, material: prim.getMaterial(), group: group?.getName() ?? null, split });
    }
  }
  // the originals go: the new parts are re-assembled below
  for (const n of root.listNodes()) n.dispose();
  for (const m of root.listMeshes()) m.dispose();

  // ---- to metres, front to +z, standing on the ground at the origin
  const box = new Box3();
  for (const { prim } of parts) box.union(bounds(prim));
  const size = box.getSize(new Vector3());
  const scale = cfg.length ? cfg.length / size.z : 1;
  const centre = box.getCenter(new Vector3());
  const place = new Matrix4()
    .makeScale(scale, scale, scale)
    .multiply(new Matrix4().makeTranslation(-centre.x, -box.min.y, -centre.z));
  for (const { prim } of parts) transform(prim, place, null);
  if (cfg.raise) {
    for (const { prim } of parts) {
      const pos = prim.getAttribute("POSITION").getArray();
      for (let i = 1; i < pos.length; i += 3) if (pos[i] > cfg.raise.above) pos[i] += cfg.raise.by;
    }
    size.y += cfg.raise.by / scale;
  }
  const toModel = (p) =>
    cfg.frame === "metres" ? new Vector3(p.x, p.y, p.z) : new Vector3(p.x, p.y, p.z).applyMatrix4(place);

  const total = parts.reduce((s, p) => s + triangles(p.prim), 0);

  // ---- wheels: one node each, at its hub
  const wheels = new Map(); // key → parts
  const corner = (c) => (c.z > 0 ? "F" : "R") + (c.x > 0 ? "L" : "R");
  if (cfg.tyres) {
    // found from the tyres: a round piece standing on the ground, much thinner than it's tall. Everything
    // inside one (its rim, spokes, hub) turns with it.
    const spots = [];
    for (const part of parts) {
      if (!cfg.tyres.test(part.material?.getName() ?? "")) continue;
      for (const { box: b } of islandsOf(part.prim).list) {
        const s = b.getSize(new Vector3());
        if (b.min.y < 0.05 && s.y > 0.2 && Math.abs(s.y - s.z) < 0.15 * s.y && s.x < 0.5 * s.y)
          spots.push({ c: b.getCenter(new Vector3()), r: s.y / 2 + 0.01, w: s.x / 2 + 0.03 });
      }
    }
    const within = (v) =>
      spots.find((s) => Math.abs(v.x - s.c.x) <= s.w && Math.hypot(v.y - s.c.y, v.z - s.c.z) <= s.r);
    const split = [];
    for (const part of parts) {
      for (const [key, prim] of splitByTriangle(doc, part.prim, buffer, ([a, b, c]) => {
        const s = within(a);
        return s && within(b) === s && within(c) === s ? corner(s.c) : null;
      }))
        split.push({ ...part, prim, wheel: key });
      part.prim.dispose();
    }
    parts.splice(0, parts.length, ...split);
  }
  const body = [];
  for (const part of parts) {
    if (part.split) {
      for (const [key, prim] of splitByCorner(doc, part.prim, buffer, corner))
        (wheels.get(key) ?? wheels.set(key, []).get(key)).push({ ...part, prim });
      part.prim.dispose();
    } else if (part.group || part.wheel) {
      const key = part.wheel ?? corner(bounds(part.prim).getCenter(new Vector3()));
      (wheels.get(key) ?? wheels.set(key, []).get(key)).push(part);
    } else body.push(part);
  }

  // ---- level: a model can sit rolled a little to one side (the car does, by about 2°, so its right wheels
  // floated). The line between the rear hubs is the axle, and the axle runs level and straight across.
  const hubOf = (list) => {
    const b = new Box3();
    for (const { prim } of list) b.union(bounds(prim));
    return b.getCenter(new Vector3());
  };
  if (cfg.level && wheels.has("RL") && wheels.has("RR")) {
    const axle = hubOf(wheels.get("RL"))
      .sub(hubOf(wheels.get("RR")))
      .normalize();
    const level = new Matrix4().makeRotationFromQuaternion(
      new Quaternion().setFromUnitVectors(axle, new Vector3(1, 0, 0)),
    );
    const all = [...body, ...[...wheels.values()].flat()];
    for (const { prim } of all) transform(prim, level, new Matrix3().getNormalMatrix(level));
    const b = new Box3();
    for (const { prim } of all) b.union(bounds(prim));
    const c = b.getCenter(new Vector3());
    const ground = new Matrix4().makeTranslation(-c.x, -b.min.y, -c.z);
    for (const { prim } of all) transform(prim, ground, null);
    place.premultiply(level).premultiply(ground);
  }

  // ---- the inside: all one near-black plastic in the original; seats, dashboard, door panels and roof
  // lining each take a colour of their own
  if (cfg.cabin) {
    const made = new Map();
    const materialOf = (name) => {
      if (!made.has(name))
        made.set(
          name,
          doc
            .createMaterial(`cabin:${name}`)
            .setBaseColorFactor([...new Color(CABIN[name]).toArray(), 1])
            .setRoughnessFactor(0.85)
            .setMetallicFactor(0),
        );
      return made.get(name);
    };
    const pieces = [];
    for (const part of body) {
      const name = part.material?.getName() ?? "";
      if (cfg.cabin.roof?.from.test(name)) {
        const lining = liningUnder(doc, part.prim, buffer, cfg.cabin.roof.pick, 0.02);
        if (lining) pieces.push({ ...part, prim: lining, material: materialOf("lining") });
      }
      if (!cfg.cabin.from.test(name)) {
        pieces.push(part);
        continue;
      }
      const { of, list } = islandsOf(part.prim);
      const nor = part.prim.getAttribute("NORMAL")?.getArray();
      const centre = new Vector3();
      const normal = new Vector3();
      for (const [what, prim] of splitByTriangle(doc, part.prim, buffer, (v, t, idx) => {
        centre.copy(v[0]).add(v[1]).add(v[2]).divideScalar(3);
        if (nor) {
          normal.set(0, 0, 0);
          for (const i of idx) normal.x += nor[i * 3] / 3;
          for (const i of idx) normal.y += nor[i * 3 + 1] / 3;
          for (const i of idx) normal.z += nor[i * 3 + 2] / 3;
          normal.normalize();
        } else normal.subVectors(v[1], v[0]).cross(new Vector3().subVectors(v[2], v[0])).normalize();
        return cfg.cabin.part(list[of[t]], { centre, normal, material: name });
      }))
        pieces.push({ ...part, prim, material: what ? materialOf(what) : part.material });
      part.prim.dispose();
    }
    // flat panels the original lacks, both ways up (from below the floor also closes the gap you'd otherwise
    // see under the car)
    for (const { part: what, quad } of cfg.cabin.panels ?? []) {
      const [a, b, c] = quad.map((p) => new Vector3(...p));
      const up = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).normalize().toArray();
      const down = up.map((x) => -x);
      const tris = [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2].map((i) => quad[i]);
      const normals = tris.map((_, i) => (i < 6 ? up : down));
      const prim = doc
        .createPrimitive()
        .setAttribute(
          "POSITION",
          doc.createAccessor().setType("VEC3").setArray(new Float32Array(tris.flat())).setBuffer(buffer),
        )
        .setAttribute(
          "NORMAL",
          doc.createAccessor().setType("VEC3").setArray(new Float32Array(normals.flat())).setBuffer(buffer),
        );
      pieces.push({ prim, material: materialOf(what), group: null, split: false });
    }
    body.splice(0, body.length, ...pieces);
  }

  const scene = root.listScenes()[0];
  const model = doc.createNode(id);
  scene.addChild(model);
  const materials = new Map();
  const budget = cfg.triangles[lite ? 1 : 0];
  const ratio = Math.min(1, budget / Math.max(total, 1));

  const bodyMesh = doc.createMesh("body");
  for (const prim of assemble(doc, body, cfg, materials, buffer)) bodyMesh.addPrimitive(prim);
  model.addChild(doc.createNode("body").setMesh(bodyMesh));

  const wheelInfo = [];
  for (const [key, list] of [...wheels].sort()) {
    // set straight: the car's front wheels come turned (about 20°, as if steering), and a wheel spun about
    // an axle it isn't square to wobbles like a buckled rim
    const axle = axleOf(list.map((p) => p.prim));
    if (axle.angleTo(new Vector3(1, 0, 0)) > 0.02) {
      const c = hubOf(list);
      const straight = new Matrix4()
        .makeTranslation(c.x, c.y, c.z)
        .multiply(
          new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(axle, new Vector3(1, 0, 0))),
        )
        .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
      for (const { prim } of list) transform(prim, straight, new Matrix3().getNormalMatrix(straight));
    }
    const b = new Box3();
    for (const { prim } of list) b.union(bounds(prim));
    const hub = b.getCenter(new Vector3());
    const s = b.getSize(new Vector3());
    for (const { prim } of list) transform(prim, new Matrix4().makeTranslation(-hub.x, -hub.y, -hub.z), null);
    const mesh = doc.createMesh(`wheel-${key}`);
    for (const prim of assemble(doc, list, cfg, materials, buffer)) mesh.addPrimitive(prim);
    model.addChild(doc.createNode(`wheel-${key}`).setMesh(mesh).setTranslation(hub.toArray()));
    wheelInfo.push({ node: `wheel-${key}`, front: key[0] === "F", radius: +(Math.max(s.y, s.z) / 2).toFixed(3) });
  }

  // ---- lighter: welded, then simplified to the budget (small parts left alone)
  await doc.transform(dedup(), weld());
  // (wheels are small and dense, and seen in motion: they take a coarser error)
  for (const mesh of root.listMeshes()) {
    const wheel = mesh.getName().startsWith("wheel-");
    const error = (lite ? 0.012 : 0.005) * (wheel ? 3 : 1);
    for (const prim of mesh.listPrimitives()) {
      // the inside is seen from a seat, close up: a budget of its own, and a finer error
      if (prim.getMaterial()?.getName() === "cabin") {
        const r = Math.min(1, cfg.cabinTriangles[lite ? 1 : 0] / triangles(prim));
        if (r < 1) simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio: r, error: lite ? 0.006 : 0.003 });
        continue;
      }
      if (ratio < 1 && triangles(prim) > 1500) simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio, error });
      // a tread of hundreds of separate blocks won't simplify that way: by shape instead, smooth normals after
      const target = lite ? 900 : 1800;
      if (wheel && triangles(prim) > target * 1.5) {
        prim.setAttribute("NORMAL", null);
        sloppy(doc, prim, buffer, target);
        smoothNormals(doc, prim, buffer);
      }
    }
  }
  await doc.transform(prune());

  const r2 = (v) => +v.toFixed(3);
  const info = {
    kind: id,
    length: r2(size.z * scale),
    width: r2(size.x * scale),
    height: r2(size.y * scale),
    wheels: wheelInfo,
    interior: cfg.interior,
    seats: (cfg.seats ?? []).map((s) => {
      const p = toModel(s);
      return { x: r2(p.x), y: r2(p.y), z: r2(p.z), ry: r2(s.ry), driver: !!s.driver };
    }),
    views: cfg.views
      ? Object.fromEntries(
          Object.entries(cfg.views).map(([k, v]) => {
            const p = toModel(v);
            return [k, { x: r2(p.x), y: r2(p.y), z: r2(p.z), look: v.look }];
          }),
        )
      : null,
    mirror: cfg.mirror ? (({ x, y, z }) => ({ x: r2(x), y: r2(y), z: r2(z) }))(toModel(cfg.mirror)) : null,
    credit: { title: credit.title, author: credit.author, license: credit.license, source: credit.source },
  };
  scene.setExtras({ vehicle: info });

  // ---- textures, then compression
  doc.createExtension(EXTTextureWebP).setRequired(true);
  for (const tex of root.listTextures()) {
    const [w, h] = tex.getSize() ?? [1024, 1024];
    const max = lite ? 512 : 1024;
    await compressTexture(tex, {
      encoder: sharp,
      targetFormat: "webp",
      resize: [Math.min(w, max), Math.min(h, max)],
      quality: 82,
    });
  }
  await doc.transform(prune(), dedup(), meshopt({ encoder: MeshoptEncoder, level: "medium" }));
  const file = joinPath(OUT, `${id}${lite ? "-lite" : ""}.glb`);
  await io.write(file, doc);

  const prims = root.listMeshes().flatMap((m) => m.listPrimitives());
  console.log(
    `${(id + (lite ? "-lite" : "")).padEnd(13)} ${(statSync(file).size / 1e6).toFixed(2)} MB  ` +
      `${Math.round(prims.reduce((s, p) => s + triangles(p), 0))} tris (from ${Math.round(total)})  ${prims.length} draws  ` +
      `${info.length}×${info.width}×${info.height} m  wheels ${wheelInfo.map((w) => `${w.node.slice(6)}:${w.radius}`).join(" ")}`,
  );
  if (!lite)
    console.log(
      `              materials: ${[...new Set(prims.map((p) => `${p.getMaterial().getName()}`))].join(", ")}\n` +
        `              credit: ${info.credit.title} by ${info.credit.author}, ${info.credit.license}`,
    );
}

// ——— geometry helpers ———

function triangles(prim) {
  const idx = prim.getIndices();
  return (idx ? idx.getCount() : prim.getAttribute("POSITION").getCount()) / 3;
}

function bounds(prim) {
  const pos = prim.getAttribute("POSITION");
  const b = new Box3();
  const e = [];
  for (let i = 0; i < pos.getCount(); i++) b.expandByPoint(v3(pos.getElement(i, e)));
  return b;
}

/**
 * Which way a wheel's axle points (+x side): a wheel is a flat disc, so it's the direction its points
 * spread least along (the covariance's smallest eigenvector, by power iteration on its complement).
 */
function axleOf(prims) {
  const c = new Vector3();
  const v = new Vector3();
  let n = 0;
  for (const p of prims) {
    const a = p.getAttribute("POSITION").getArray();
    for (let i = 0; i < a.length; i += 3, n++) c.add(v.fromArray(a, i));
  }
  c.divideScalar(Math.max(n, 1));
  const m = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
  for (const p of prims) {
    const a = p.getAttribute("POSITION").getArray();
    for (let i = 0; i < a.length; i += 3) {
      v.fromArray(a, i).sub(c);
      m[0] += v.x * v.x;
      m[1] += v.x * v.y;
      m[2] += v.x * v.z;
      m[3] += v.y * v.y;
      m[4] += v.y * v.z;
      m[5] += v.z * v.z;
    }
  }
  const tr = m[0] + m[3] + m[5];
  const flip = new Matrix3().set(tr - m[0], -m[1], -m[2], -m[1], tr - m[3], -m[4], -m[2], -m[4], tr - m[5]);
  const axle = new Vector3(1, 0, 0);
  for (let i = 0; i < 100; i++) axle.applyMatrix3(flip).normalize();
  return axle.x < 0 ? axle.negate() : axle;
}

/** A copy of a primitive with its positions and normals moved into the model's frame (float, unquantized). */
function bake(doc, prim, m, n, buffer) {
  const out = doc.createPrimitive().setMode(prim.getMode());
  const idx = prim.getIndices();
  if (idx)
    out.setIndices(doc.createAccessor().setType("SCALAR").setArray(Uint32Array.from(idx.getArray())).setBuffer(buffer));
  for (const semantic of ["POSITION", "NORMAL", "TEXCOORD_0"]) {
    const a = prim.getAttribute(semantic);
    if (!a) continue;
    const size = a.getElementSize();
    const arr = new Float32Array(a.getCount() * size);
    const e = [];
    for (let i = 0; i < a.getCount(); i++) arr.set(a.getElement(i, e), i * size);
    out.setAttribute(semantic, doc.createAccessor().setType(a.getType()).setArray(arr).setBuffer(buffer));
  }
  transform(out, m, n);
  return out;
}

function transform(prim, m, n) {
  const pos = prim.getAttribute("POSITION").getArray();
  const v = new Vector3();
  for (let i = 0; i < pos.length; i += 3) v.fromArray(pos, i).applyMatrix4(m).toArray(pos, i);
  const nor = prim.getAttribute("NORMAL")?.getArray();
  if (nor && n) for (let i = 0; i < nor.length; i += 3) v.fromArray(nor, i).applyMatrix3(n).normalize().toArray(nor, i);
}

/** Simplifies to about `target` triangles whatever the topology (separate pieces merge on a grid). */
function sloppy(doc, prim, buffer, target) {
  const idx = prim.getIndices().getArray();
  if (idx.length / 3 <= target) return;
  const pos = prim.getAttribute("POSITION").getArray();
  const [out] = MeshoptSimplifier.simplifySloppy(
    Uint32Array.from(idx),
    Float32Array.from(pos),
    3,
    null,
    target * 3,
    0.05,
  );
  prim.setIndices(doc.createAccessor().setType("SCALAR").setArray(out).setBuffer(buffer));
  compactPrimitive(prim);
}

function smoothNormals(doc, prim, buffer) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(prim.getAttribute("POSITION").getArray(), 3));
  g.setIndex(new BufferAttribute(prim.getIndices().getArray(), 1));
  g.computeVertexNormals();
  prim.setAttribute(
    "NORMAL",
    doc.createAccessor().setType("VEC3").setArray(g.getAttribute("normal").array).setBuffer(buffer),
  );
}

/**
 * The separate pieces of a primitive (triangles joined through shared corners, welded within a millimetre):
 * `of` gives each triangle's piece, `list` each piece's bounds.
 */
function islandsOf(prim) {
  const pos = prim.getAttribute("POSITION").getArray();
  const idx = prim.getIndices()?.getArray() ?? Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
  const key = new Map();
  const id = new Int32Array(pos.length / 3);
  for (let i = 0; i < id.length; i++) {
    const k = `${Math.round(pos[i * 3] * 1000)},${Math.round(pos[i * 3 + 1] * 1000)},${Math.round(pos[i * 3 + 2] * 1000)}`;
    if (!key.has(k)) key.set(k, key.size);
    id[i] = key.get(k);
  }
  const parent = Int32Array.from({ length: key.size }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (let t = 0; t < idx.length; t += 3) {
    const a = find(id[idx[t]]);
    parent[find(id[idx[t + 1]])] = a;
    parent[find(id[idx[t + 2]])] = a;
  }
  const index = new Map();
  const of = new Int32Array(idx.length / 3);
  const list = [];
  const v = new Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    const r = find(id[idx[t]]);
    if (!index.has(r)) index.set(r, list.push({ box: new Box3() }) - 1);
    const n = index.get(r);
    of[t / 3] = n;
    for (let k = 0; k < 3; k++) list[n].box.expandByPoint(v.fromArray(pos, idx[t + k] * 3));
  }
  return { of, list };
}

/**
 * A copy of the roof's triangles that `pick({ centre, normal })` chooses (normal: the way the roof faces,
 * up), facing down and moved `drop` metres down: the lining under the roof, seen from inside. (Whichever
 * way the original's triangles and normals face.)
 */
function liningUnder(doc, prim, buffer, pick, drop) {
  const pos = prim.getAttribute("POSITION").getArray();
  const nor = prim.getAttribute("NORMAL")?.getArray();
  const idx = prim.getIndices()?.getArray() ?? Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
  const outP = [];
  const outN = [];
  const v = [new Vector3(), new Vector3(), new Vector3()];
  const centre = new Vector3();
  const normal = new Vector3();
  const n = new Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    for (let k = 0; k < 3; k++) v[k].fromArray(pos, idx[t + k] * 3);
    centre.copy(v[0]).add(v[1]).add(v[2]).divideScalar(3);
    if (nor) {
      normal.set(0, 0, 0);
      for (let k = 0; k < 3; k++) normal.add(n.fromArray(nor, idx[t + k] * 3));
      normal.normalize();
    } else normal.subVectors(v[1], v[0]).cross(new Vector3().subVectors(v[2], v[0])).normalize();
    const flip = normal.y < 0; // the roof faces up, whatever this one's normals say
    if (flip) normal.negate();
    if (!pick({ centre, normal })) continue;
    // wound to face down
    const down = new Vector3().subVectors(v[1], v[0]).cross(new Vector3().subVectors(v[2], v[0])).y < 0;
    for (const k of down ? [0, 1, 2] : [0, 2, 1]) {
      if (nor) n.fromArray(nor, idx[t + k] * 3).multiplyScalar(flip ? 1 : -1);
      else n.copy(normal).negate();
      v[k].clone().addScaledVector(n, drop).toArray(outP, outP.length);
      n.toArray(outN, outN.length);
    }
  }
  if (!outP.length) return null;
  return doc
    .createPrimitive()
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(new Float32Array(outP)).setBuffer(buffer))
    .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(new Float32Array(outN)).setBuffer(buffer));
}

/**
 * Splits a primitive by what `keyOf(corners, triangle, indices)` says of each triangle; the triangles it
 * gives null stay together under the key null.
 */
function splitByTriangle(doc, prim, buffer, keyOf) {
  const pos = prim.getAttribute("POSITION").getArray();
  const idx = prim.getIndices()?.getArray() ?? Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
  const sets = new Map();
  const v = [new Vector3(), new Vector3(), new Vector3()];
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    for (let k = 0; k < 3; k++) v[k].fromArray(pos, tri[k] * 3);
    const key = keyOf(v, t / 3, tri);
    (sets.get(key) ?? sets.set(key, []).get(key)).push(...tri);
  }
  const out = new Map();
  for (const [key, list] of sets) {
    const p = prim
      .clone()
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(Uint32Array.from(list)).setBuffer(buffer));
    compactPrimitive(p);
    out.set(key, p);
  }
  return out;
}

/** Splits a primitive holding all four wheels into one per corner, by where each triangle is. */
function splitByCorner(doc, prim, buffer, corner) {
  const pos = prim.getAttribute("POSITION").getArray();
  const idx = prim.getIndices()?.getArray() ?? Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
  const sets = new Map();
  const c = new Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    c.set(0, 0, 0);
    for (let k = 0; k < 3; k++) c.add(new Vector3().fromArray(pos, idx[t + k] * 3));
    const key = corner(c.divideScalar(3));
    (sets.get(key) ?? sets.set(key, []).get(key)).push(idx[t], idx[t + 1], idx[t + 2]);
  }
  const out = new Map();
  for (const [key, list] of sets) {
    const p = prim
      .clone()
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(Uint32Array.from(list)).setBuffer(buffer));
    compactPrimitive(p);
    out.set(key, p);
  }
  return out;
}

// ——— materials ———

/**
 * What a part is made of. Named kinds come from the config; the rest by look: textured parts keep their
 * own material, plain metal and plain everything else are merged (their colour moves into the vertices).
 */
function kindOf(cfg, material) {
  const name = material?.getName() ?? "";
  for (const [re, kind] of cfg.kinds) if (re.test(name)) return kind;
  if (material?.getBaseColorTexture()) return `textured:${name}`;
  return (material?.getMetallicFactor() ?? 0) >= 0.5 ? "metal" : "matte";
}

/** Joins a set of parts into one primitive per kind, each with a material made for that kind. */
function assemble(doc, list, cfg, materials, buffer) {
  const byKind = new Map();
  for (const part of list) {
    const kind = kindOf(cfg, part.material);
    (byKind.get(kind) ?? byKind.set(kind, []).get(kind)).push(part);
  }
  const out = [];
  for (const [kind, parts] of byKind) {
    const textured = kind.startsWith("textured:");
    const coloured = kind === "matte" || kind === "metal" || kind === "cabin";
    for (const { prim, material } of parts) {
      if (!prim.getIndices()) {
        const n = prim.getAttribute("POSITION").getCount();
        prim.setIndices(
          doc
            .createAccessor()
            .setType("SCALAR")
            .setArray(Uint32Array.from({ length: n }, (_, i) => i))
            .setBuffer(buffer),
        );
      }
      if (!textured) prim.setAttribute("TEXCOORD_0", null);
      if (coloured) {
        const c = material?.getBaseColorFactor() ?? [0.6, 0.6, 0.6, 1];
        const n = prim.getAttribute("POSITION").getCount();
        const colors = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) colors.set([c[0], c[1], c[2]], i * 3);
        prim.setAttribute("COLOR_0", doc.createAccessor().setType("VEC3").setArray(colors).setBuffer(buffer));
      }
    }
    const usable = parts.filter((p) => !textured || p.prim.getAttribute("TEXCOORD_0"));
    if (!usable.length) continue;
    const joined = usable.length > 1 ? joinPrimitives(usable.map((p) => p.prim)) : usable[0].prim;
    joined.setMaterial(materialFor(doc, kind, parts, materials));
    out.push(joined);
  }
  return out;
}

function materialFor(doc, kind, parts, materials) {
  if (materials.has(kind)) return materials.get(kind);
  const first = parts[0].material;
  let m;
  if (kind.startsWith("textured:")) m = first.clone().setName(kind.slice(9));
  else {
    const avg = (get) => parts.reduce((s, p) => s + (p.material ? get(p.material) : 0.5), 0) / parts.length;
    m = doc
      .createMaterial(kind)
      .setBaseColorFactor(
        kind === "matte" || kind === "metal" || kind === "cabin"
          ? [1, 1, 1, 1]
          : (first?.getBaseColorFactor() ?? [1, 1, 1, 1]),
      )
      .setRoughnessFactor(avg((x) => x.getRoughnessFactor()))
      .setMetallicFactor(kind === "metal" ? 1 : 0);
  }
  m.setExtras({ kind: kind.startsWith("textured:") ? "textured" : kind });
  materials.set(kind, m);
  return m;
}
