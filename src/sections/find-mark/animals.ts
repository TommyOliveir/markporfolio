// Animals about the plaza: street dogs trotting across it, a puppy by the bingka stall, and cats keeping an
// eye on the fishball cart (and the fountain). The models come from scripts/build-animals.mjs
// (public/models/animals); each is measured as it stands, then sized and turned to face +z. If they can't
// load, there simply aren't any animals.

import {
  AnimationMixer,
  Box3,
  Group,
  LoopRepeat,
  Vector3,
  type AnimationAction,
  type AnimationClip,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  type SkinnedMesh,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { seeded } from "@/lib/seeded";
import { inside, type Circle, type Obstacles } from "./collide";
import { environment } from "./humans";

export type AnimalId = "cat" | "puppy" | "dog";

/** Nose to tail in metres; how far to turn the model so its nose points +z; the walk's natural pace. */
const SPECS: Record<AnimalId, { length: number; turn: number; pace?: number }> = {
  cat: { length: 0.46, turn: 0 },
  puppy: { length: 0.42, turn: 0 },
  dog: { length: 0.85, turn: -Math.PI / 2, pace: 1.1 },
};

/** CC BY 4.0: credited on the page. */
export const ANIMAL_CREDITS = [
  {
    title: "Bicolor Cat",
    author: "kenchoo",
    source: "https://sketchfab.com/3d-models/bicolor-cat-e623a618ca344a8393d7ba4d63ec23cf",
  },
  {
    title: "Dog Puppy",
    author: "kenchoo",
    source: "https://sketchfab.com/3d-models/dog-puppy-72331763040e4314b154f84348fe0957",
  },
  {
    title: "dog walk",
    author: "HonDaMcd",
    source: "https://sketchfab.com/3d-models/dog-walk-a025d7e057f5461090a72341a21b4f80",
  },
];

type Template = { id: AnimalId; scene: Object3D; clip: AnimationClip | null; skinned: boolean };

/** One animal: `root` stands on the ground at its feet, facing +z. */
class Animal {
  readonly root = new Group();
  private mixer: AnimationMixer | null = null;
  private action: AnimationAction | null = null;

  constructor(t: Template) {
    const model = t.skinned ? clone(t.scene) : t.scene.clone(true);
    if (t.clip) {
      this.mixer = new AnimationMixer(model);
      this.action = this.mixer.clipAction(t.clip);
      this.action.setLoop(LoopRepeat, Infinity).play();
      this.action.time = Math.random() * t.clip.duration;
      this.mixer.update(0);
    }
    // measured as it stands: sized, turned nose to +z, centred, feet on the ground
    const spec = SPECS[t.id];
    const wrap = new Group();
    wrap.rotation.y = spec.turn;
    wrap.add(model);
    this.root.add(wrap);
    this.root.updateMatrixWorld(true);
    const box = new Box3().setFromObject(wrap, true);
    const size = box.getSize(new Vector3());
    const s = spec.length / Math.max(size.z, 1e-3);
    wrap.scale.setScalar(s);
    wrap.position.set((-(box.min.x + box.max.x) / 2) * s, -box.min.y * s, (-(box.min.z + box.max.z) / 2) * s);
  }

  /** Plays the clip at `rate` (0 holds it still). */
  update(dt: number, rate = 1) {
    if (!this.mixer || !this.action) return;
    this.action.timeScale = rate;
    this.mixer.update(dt);
  }

  dispose() {
    this.mixer?.stopAllAction();
  }
}

export class Animals {
  constructor(private templates: Map<AnimalId, Template>) {}

  has(id: AnimalId) {
    return this.templates.has(id);
  }

  make(id: AnimalId) {
    const t = this.templates.get(id);
    return t ? new Animal(t) : null;
  }
}

function prepare(scene: Object3D) {
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const m = mesh.material as MeshStandardMaterial;
    m.envMap = environment();
    m.envMapIntensity = 0.5;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // bounds roomy enough for every pose and walk frame, so they cull without being re-measured
    if ((mesh as SkinnedMesh).isSkinnedMesh) {
      (mesh as SkinnedMesh).computeBoundingSphere();
      (mesh as SkinnedMesh).boundingSphere!.radius *= 1.5;
    } else {
      mesh.geometry.computeBoundingSphere();
      mesh.geometry.boundingSphere!.radius *= 1.6;
    }
  });
}

const loading = new Map<boolean, Promise<Animals>>();

/** Loads the animals once; the walk and its preview share them. */
export function loadAnimals(lite: boolean) {
  let p = loading.get(lite);
  if (!p) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    p = Promise.all(
      (["cat", "puppy", "dog"] as const).map(async (id) => {
        const gltf = await loader.loadAsync(`/models/animals/${id}.glb`);
        prepare(gltf.scene);
        let skinned = false;
        gltf.scene.traverse((o) => (skinned ||= (o as SkinnedMesh).isSkinnedMesh === true));
        return [id, { id, scene: gltf.scene, clip: gltf.animations[0] ?? null, skinned }] as const;
      }),
    ).then((list) => new Animals(new Map(list)));
    p.catch(() => loading.delete(lite));
    loading.set(lite, p);
  }
  return p;
}

type Spot = { x: number; z: number; ry: number };
type Dog = {
  a: Animal;
  x: number;
  z: number;
  tx: number;
  tz: number;
  heading: number;
  wait: number;
  stuck: number;
  speed: number;
};

/**
 * The animals in their places: dogs wandering the plaza (stopping now and then, stepping round things and
 * round you), the puppy and the cats where they're put, still but alive.
 */
export class Pets {
  readonly group = new Group();
  private dogs: Dog[] = [];
  private still: Animal[] = [];
  private circles: Circle[] = [];
  private rand = seeded(2027);
  private pace = SPECS.dog.pace ?? 1;

  constructor(
    animals: Animals,
    private opts: { lite: boolean; plaza: number[]; obstacles: Obstacles; puppy: Spot; cats: Spot[] },
  ) {
    for (let i = 0; i < (opts.lite ? 1 : 2); i++) {
      const a = animals.make("dog");
      if (!a) break;
      const [x, z] = this.randomIn(opts.plaza);
      this.dogs.push({
        a,
        x,
        z,
        tx: x,
        tz: z,
        heading: this.rand.range(0, 6.28),
        wait: this.rand.range(0, 4),
        stuck: 0,
        speed: 0,
      });
      this.group.add(a.root);
    }
    const put = (id: AnimalId, s: Spot) => {
      const a = animals.make(id);
      if (!a) return;
      a.root.position.set(s.x, 0, s.z);
      a.root.rotation.y = s.ry;
      this.group.add(a.root);
      this.still.push(a);
      opts.obstacles.addCircle(s.x, s.z, 0.25, 0.5, false);
    };
    put("puppy", opts.puppy);
    opts.cats.slice(0, opts.lite ? 1 : 2).forEach((s) => put("cat", s));
  }

  private randomIn(pts: number[]): [number, number] {
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      x0 = Math.min(x0, pts[i]);
      x1 = Math.max(x1, pts[i]);
      z0 = Math.min(z0, pts[i + 1]);
      z1 = Math.max(z1, pts[i + 1]);
    }
    for (let i = 0; i < 60; i++) {
      const x = this.rand.range(x0, x1);
      const z = this.rand.range(z0, z1);
      if (inside(pts, x, z)) return [x, z];
    }
    return [(x0 + x1) / 2, (z0 + z1) / 2];
  }

  /** Each frame. Animals far from the camera hold still (nobody can see them breathe from there). */
  update(dt: number, player: { x: number; z: number }, camera: Vector3) {
    for (const d of this.dogs) {
      const dx = d.tx - d.x;
      const dz = d.tz - d.z;
      const dist = Math.hypot(dx, dz);
      let speed = 0;
      if (d.wait > 0) d.wait -= dt;
      else if (dist < 0.5 || d.stuck > 2.5) {
        [d.tx, d.tz] = this.randomIn(this.opts.plaza);
        d.wait = this.rand.range(2, 7);
        d.stuck = 0;
      } else {
        speed = this.pace * 0.95;
        const px = d.x;
        const pz = d.z;
        const p = { x: d.x + (dx / dist) * speed * dt, z: d.z + (dz / dist) * speed * dt };
        this.opts.obstacles.resolve(p, 0.3, [{ x: player.x, z: player.z, r: 0.45, h: 2 }]);
        d.x = p.x;
        d.z = p.z;
        const moved = Math.hypot(d.x - px, d.z - pz);
        d.stuck = moved < speed * dt * 0.3 ? d.stuck + dt : Math.max(0, d.stuck - dt);
        const turn = Math.atan2(Math.sin(Math.atan2(dx, dz) - d.heading), Math.cos(Math.atan2(dx, dz) - d.heading));
        d.heading += turn * Math.min(dt * 5, 1);
      }
      d.speed += (speed - d.speed) * Math.min(dt * 6, 1);
      d.a.root.position.set(d.x, 0, d.z);
      d.a.root.rotation.y = d.heading;
      if (d.a.root.position.distanceTo(camera) < 60) d.a.update(dt, d.speed / this.pace);
    }
    for (const a of this.still) if (a.root.position.distanceTo(camera) < 60) a.update(dt);
  }

  /** The dogs, as circles you bump into. */
  colliders() {
    this.circles.length = 0;
    for (const d of this.dogs) this.circles.push({ x: d.x, z: d.z, r: 0.3, h: 0.6 });
    return this.circles;
  }

  dispose() {
    [...this.dogs.map((d) => d.a), ...this.still].forEach((a) => a.dispose());
  }
}
