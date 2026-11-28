// Builds the animals for the "Where's Mark?" walk: reads the downloaded models in assets/animals/
// (git-ignored: the originals are large) and writes a lighter, compressed GLB of each to
// public/models/animals/: simplified, textures as small WebPs, the rest packed with meshopt. Skeletons,
// shape keys and clips are kept as they are; the page sizes and turns each animal itself (animals.ts).
//
//   node scripts/build-animals.mjs
//
// All three are CC BY 4.0; the credit is read from each file (and shown in the walk's help panel).

import { statSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { Logger, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTTextureWebP } from "@gltf-transform/extensions";
import { compressTexture, dedup, meshopt, prune, resample, simplifyPrimitive, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = joinPath(ROOT, "assets", "animals");
const OUT = joinPath(ROOT, "public", "models", "animals");

/** Triangle budgets: an animal is small on screen. */
const MODELS = {
  cat: { src: "cat.glb", triangles: 6000 }, // Bicolor Cat, one pose
  puppy: { src: "puppy.glb", triangles: 7000 }, // Dog Puppy, an idle loop
  dog: { src: "dog.glb", triangles: 6000 }, // dog walk: a walk cycle in 65 shape keys
};

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const quiet = new Logger(Logger.Verbosity.WARN);
const io = new NodeIO()
  .setLogger(quiet)
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });

const triangles = (p) => (p.getIndices()?.getCount() ?? p.getAttribute("POSITION").getCount()) / 3;

for (const [id, cfg] of Object.entries(MODELS)) {
  const doc = await io.read(joinPath(SRC, cfg.src));
  doc.setLogger(quiet);
  const root = doc.getRoot();
  const credit = root.getAsset().extras ?? {};
  const prims = () => root.listMeshes().flatMap((m) => m.listPrimitives());
  const before = prims().reduce((s, p) => s + triangles(p), 0);

  await doc.transform(dedup(), weld());
  const ratio = Math.min(1, cfg.triangles / before);
  if (ratio < 1)
    for (const p of prims())
      if (triangles(p) > 500) simplifyPrimitive(p, { simplifier: MeshoptSimplifier, ratio, error: 0.01 });

  doc.createExtension(EXTTextureWebP).setRequired(true);
  for (const tex of root.listTextures()) {
    const [w, h] = tex.getSize() ?? [512, 512];
    await compressTexture(tex, {
      encoder: sharp,
      targetFormat: "webp",
      resize: [Math.min(w, 512), Math.min(h, 512)],
      quality: 80,
    });
  }
  root.listScenes()[0].setExtras({
    animal: { credit: { title: credit.title, author: credit.author, license: credit.license, source: credit.source } },
  });
  await doc.transform(prune(), dedup(), resample(), meshopt({ encoder: MeshoptEncoder, level: "medium" }));
  const file = joinPath(OUT, `${id}.glb`);
  await io.write(file, doc);

  const after = prims().reduce((s, p) => s + triangles(p), 0);
  const targets = Math.max(0, ...prims().map((p) => p.listTargets().length));
  console.log(
    `${id.padEnd(6)} ${(statSync(file).size / 1e6).toFixed(2)} MB  ${Math.round(after)} tris (from ${Math.round(before)})  ` +
      `${prims().length} draws  skins ${root.listSkins().length}  shape keys ${targets}  clips ${root
        .listAnimations()
        .map((a) => a.getName())
        .join(", ")}  — ${credit.title} by ${credit.author}, ${credit.license}`,
  );
}
