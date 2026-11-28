// Two street sellers by the plaza: a bingka seller across Lopez Jaena Street from Molo Mansion's gate,
// with round trays of the rice cakes on a little table under a beach umbrella, and a fishball cart on the
// side road off Lopez Jaena (a steel cart on wheels, a pan of golden fishballs, skewers and three sauces).
// Painted like the sorbetes cart; the sellers are people like everyone else (realistic once loaded).

import { ConeGeometry, Group, Mesh, type BufferGeometry, type Material } from "three";
import type { Obstacles } from "./collide";
import { Kit } from "./kit";
import { Person } from "./people";
import { BINGKA, FISHBALL } from "./world";

type Spot = { x: number; z: number; ry: number };

/** Places a part at (u across, v forward, y up) in a stall's own frame (front = +v). */
const place = (s: Spot) => (u: number, v: number, y: number) => ({
  x: s.x + Math.cos(s.ry) * u + Math.sin(s.ry) * v,
  y,
  z: s.z - Math.sin(s.ry) * u + Math.cos(s.ry) * v,
  ry: s.ry,
});

/** A beach umbrella: a pole and a canopy of alternating colours. */
function umbrella(k: Kit, at: ReturnType<ReturnType<typeof place>>, colours: string[], r = 1.1) {
  k.cyl(0.02, 0.02, 2.1, "#dddddd", at, 5);
  for (let s = 0; s < 8; s++)
    k.add(
      new ConeGeometry(r, 0.45, 8, 1, true, (s / 8) * Math.PI * 2, Math.PI / 4).translate(0, 0.22, 0),
      colours[s % colours.length],
      {
        ...at,
        y: 2.05,
      },
    );
}

function bingkaStall(k: Kit, s: Spot) {
  const at = place(s);
  // a little wooden table with a cloth
  k.box(1.2, 0.04, 0.7, "#8a5a3a", at(0, 0, 0.74));
  k.box(1.22, 0.02, 0.72, "#f4efe2", at(0, 0, 0.78));
  for (const [u, v] of [
    [-0.55, -0.3],
    [0.55, -0.3],
    [-0.55, 0.3],
    [0.55, 0.3],
  ])
    k.box(0.05, 0.74, 0.05, "#6e4a30", at(u, v, 0));
  // two bilao (round woven trays), each with a banana leaf and bingka: golden, the tops toasted dark
  for (const u of [-0.3, 0.3]) {
    k.cyl(0.27, 0.25, 0.05, "#c9a35e", at(u, 0.02, 0.8), 20);
    k.cyl(0.24, 0.24, 0.006, "#4f8a3a", at(u, 0.02, 0.85), 20);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + (u > 0 ? 0.4 : 0);
      const cu = u + Math.cos(a) * 0.14;
      const cv = 0.02 + Math.sin(a) * 0.14;
      k.cyl(0.055, 0.05, 0.035, "#e0a84e", at(cu, cv, 0.856), 12);
      k.cyl(0.05, 0.05, 0.006, "#7a4a1e", at(cu, cv, 0.89), 12);
    }
    k.cyl(0.055, 0.05, 0.035, "#e0a84e", at(u, 0.02, 0.856), 12);
    k.cyl(0.05, 0.05, 0.006, "#7a4a1e", at(u, 0.02, 0.89), 12);
  }
  // a hand-painted board at the front: cream with a red band
  k.box(0.7, 0.32, 0.02, "#f7f0dc", { ...at(0, 0.37, 0.4), rx: -0.15 });
  k.box(0.7, 0.07, 0.025, "#c8333a", { ...at(0, 0.375, 0.62), rx: -0.15 });
  // a stool behind, and the umbrella
  k.cyl(0.16, 0.16, 0.04, "#2c56b8", at(0, -0.75, 0.45), 12);
  k.cyl(0.02, 0.02, 0.45, "#3a3530", at(0, -0.75, 0), 5);
  umbrella(k, at(0.75, -0.2, 0), ["#f2a516", "#fdfaf3"]);
}

function fishballCart(k: Kit, s: Spot) {
  const at = place(s);
  const steel = "#c9ced3";
  // the steel cart on four wheels, a shelf underneath with the gas tank
  k.box(1.3, 0.55, 0.7, steel, at(0, 0, 0.35));
  k.box(1.32, 0.04, 0.72, "#aeb4ba", at(0, 0, 0.9));
  k.box(1.2, 0.03, 0.6, "#8e959c", at(0, 0, 0.12));
  for (const u of [-0.55, 0.55])
    for (const v of [-0.28, 0.28]) k.cyl(0.12, 0.12, 0.05, "#2b2f36", { ...at(u, v, 0.12), rz: Math.PI / 2 }, 12);
  k.cyl(0.13, 0.13, 0.28, "#d63c62", at(-0.3, 0, 0.15), 12);
  // the big round pan of oil, fishballs bobbing in it
  k.cyl(0.36, 0.3, 0.1, "#3d3f44", at(-0.25, 0, 0.94), 24);
  k.cyl(0.32, 0.32, 0.01, "#b88a2e", at(-0.25, 0, 1.0), 24);
  for (let i = 0; i < 14; i++) {
    const a = i * 2.39;
    const r = 0.05 + (i % 5) * 0.05;
    k.ball(0.028, "#d39436", at(-0.25 + Math.cos(a) * r, Math.sin(a) * r, 1.02), 8, 6);
  }
  // a cup of skewers, and three jars: sweet, spicy and vinegar
  k.cyl(0.05, 0.05, 0.14, "#f4efe2", at(0.28, 0.2, 0.94), 10);
  for (let i = 0; i < 7; i++)
    k.cyl(
      0.004,
      0.004,
      0.3,
      "#e8dcc0",
      { ...at(0.28 + (i % 3) * 0.012 - 0.012, 0.2 + i * 0.006, 0.96), rz: (i - 3) * 0.05 },
      4,
    );
  ["#6b3a1d", "#b9261b", "#e8e4cf"].forEach((c, i) =>
    k.cyl(0.055, 0.055, 0.16, c, at(0.18 + i * 0.14, -0.15, 0.94), 10),
  );
  // a little painted panel on the front
  k.box(1.0, 0.3, 0.02, "#f2a516", at(0, 0.36, 0.48));
  k.box(1.0, 0.06, 0.025, "#2c56b8", at(0, 0.365, 0.7));
  umbrella(k, at(0.7, -0.15, 0.9), ["#2c56b8", "#fdfaf3"], 1.0);
}

export class Stalls {
  readonly group = new Group();
  /** the bingka seller and the fishball man */
  readonly vendors: Person[];
  private geometries: BufferGeometry[] = [];
  private bingka: Person;
  private fishball: Person;

  constructor(material: Material, obstacles: Obstacles) {
    const k = new Kit();
    bingkaStall(k, BINGKA);
    fishballCart(k, FISHBALL);
    const g = k.build();
    if (g) {
      this.geometries.push(g);
      const mesh = new Mesh(g, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    obstacles.addCircle(BINGKA.x, BINGKA.z, 0.75, 1.2);
    obstacles.addCircle(FISHBALL.x, FISHBALL.z, 0.8, 1.2);

    // the sellers, behind their stalls, facing the street
    const behind = (s: Spot, d: number): [number, number] => [s.x - Math.sin(s.ry) * d, s.z - Math.cos(s.ry) * d];
    this.bingka = new Person(
      { skin: "#b97a55", hair: "#1d1b1a", shirt: "#e98a7a", pants: "#3e4a5c", skirt: true, hat: "straw" },
      material,
    );
    this.fishball = new Person(
      { skin: "#a86c4a", hair: "#1d1b1a", shirt: "#f4f1ea", pants: "#2b2f36", hat: "cap", hatColor: "#2c56b8" },
      material,
    );
    for (const [p, s, d] of [
      [this.bingka, BINGKA, 0.75],
      [this.fishball, FISHBALL, 0.75],
    ] as const) {
      const [x, z] = behind(s, d);
      p.root.position.set(x, 0, z);
      p.root.rotation.y = s.ry;
      this.group.add(p.root);
      obstacles.addCircle(x, z, 0.35, 1.7);
    }
    this.vendors = [this.bingka, this.fishball];
  }

  /** The bingka seller stands and chats; the fishball man keeps stirring his pan. */
  update(dt: number, t: number) {
    this.bingka.animate(dt, 0, t + 3);
    this.fishball.animate(dt, 0, t);
    this.fishball.paint(t * 0.9);
  }

  dispose() {
    this.geometries.forEach((g) => g.dispose());
    this.vendors.forEach((p) => p.dispose());
  }
}
