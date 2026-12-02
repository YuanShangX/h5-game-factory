import { copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

export const MODEL_CATEGORIES = ["characters", "creatures", "vehicles", "props", "environment"] as const;
export type ModelCategory = (typeof MODEL_CATEGORIES)[number];

export type Model3dEntry = {
  id: string;
  name: string;
  category: ModelCategory;
  relativePath: string;
  fileSize: number;
  tags: string[];
  description: string;
  animations: string[];
  rigged: boolean;
  meshCount: number;
  materialCount: number;
  vertexCount: number;
  triangleCount: number;
  source: "seed" | "user";
  updatedAt: string;
};

export type Model3dCatalog = {
  root: string;
  scannedAt: string;
  total: number;
  byCategory: Record<ModelCategory, number>;
  vendorBundleReady: boolean;
  items: Model3dEntry[];
};

type GlbInspection = {
  valid: boolean;
  animations: string[];
  rigged: boolean;
  meshCount: number;
  materialCount: number;
  vertexCount: number;
  triangleCount: number;
  generator?: string;
};

export function inspectGlbBuffer(buffer: Buffer): GlbInspection {
  if (buffer.length < 20) {
    return { valid: false, animations: [], rigged: false, meshCount: 0, materialCount: 0, vertexCount: 0, triangleCount: 0 };
  }
  const magic = buffer.readUInt32LE(0);
  const version = buffer.readUInt32LE(4);
  if (magic !== 0x46546c67 || version !== 2) {
    return { valid: false, animations: [], rigged: false, meshCount: 0, materialCount: 0, vertexCount: 0, triangleCount: 0 };
  }
  const jsonLength = buffer.readUInt32LE(12);
  const jsonType = buffer.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a || 20 + jsonLength > buffer.length) {
    return { valid: false, animations: [], rigged: false, meshCount: 0, materialCount: 0, vertexCount: 0, triangleCount: 0 };
  }
  try {
    const gltf = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString("utf8")) as Record<string, unknown>;
    const accessors = Array.isArray(gltf.accessors) ? (gltf.accessors as Array<Record<string, unknown>>) : [];
    const meshes = Array.isArray(gltf.meshes) ? (gltf.meshes as Array<Record<string, unknown>>) : [];
    const materials = Array.isArray(gltf.materials) ? (gltf.materials as unknown[]) : [];
    const skins = Array.isArray(gltf.skins) ? (gltf.skins as unknown[]) : [];
    const rawAnims = Array.isArray(gltf.animations) ? (gltf.animations as Array<Record<string, unknown>>) : [];
    const animations = rawAnims.map((anim, idx) => String(anim.name || `Clip_${idx + 1}`).trim()).filter(Boolean);

    let vertexCount = 0;
    let triangleCount = 0;
    for (const mesh of meshes) {
      const primitives = Array.isArray(mesh.primitives) ? (mesh.primitives as Array<Record<string, unknown>>) : [];
      for (const prim of primitives) {
        const attrs = (prim.attributes as Record<string, number> | undefined) ?? {};
        if (typeof attrs.POSITION === "number" && accessors[attrs.POSITION]) {
          vertexCount += Number(accessors[attrs.POSITION]?.count ?? 0);
        }
        if (typeof prim.indices === "number" && accessors[prim.indices]) {
          triangleCount += Math.floor(Number(accessors[prim.indices]?.count ?? 0) / 3);
        } else if (typeof attrs.POSITION === "number" && accessors[attrs.POSITION]) {
          triangleCount += Math.floor(Number(accessors[attrs.POSITION]?.count ?? 0) / 3);
        }
      }
    }

    const assetMeta = (gltf.asset as Record<string, unknown> | undefined) ?? {};
    return {
      valid: true,
      animations,
      rigged: skins.length > 0,
      meshCount: meshes.length,
      materialCount: materials.length,
      vertexCount,
      triangleCount,
      generator: typeof assetMeta.generator === "string" ? assetMeta.generator : undefined,
    };
  } catch {
    return { valid: false, animations: [], rigged: false, meshCount: 0, materialCount: 0, vertexCount: 0, triangleCount: 0 };
  }
}

type BoxPart = {
  name: string;
  size: [number, number, number];
  translation: [number, number, number];
  color: [number, number, number, number];
  metallic?: number;
  roughness?: number;
};

type NodeAnimClip = {
  name: string;
  duration: number;
  tracks: Array<{
    nodeIndex: number;
    path: "translation" | "rotation" | "scale";
    times: number[];
    values: number[];
  }>;
};

function createBoxGeometry(sx: number, sy: number, sz: number) {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const faces: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    { n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let cursor = 0;
  for (const face of faces) {
    for (const vert of face.v) {
      positions.push(vert[0], vert[1], vert[2]);
      normals.push(face.n[0], face.n[1], face.n[2]);
    }
    indices.push(cursor, cursor + 1, cursor + 2, cursor, cursor + 2, cursor + 3);
    cursor += 4;
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
    min: [-hx, -hy, -hz],
    max: [hx, hy, hz],
  };
}

function quatFromEulerX(deg: number): [number, number, number, number] {
  const rad = (deg * Math.PI) / 180;
  return [Math.sin(rad / 2), 0, 0, Math.cos(rad / 2)];
}

function quatFromEulerY(deg: number): [number, number, number, number] {
  const rad = (deg * Math.PI) / 180;
  return [0, Math.sin(rad / 2), 0, Math.cos(rad / 2)];
}

export function buildProceduralGlb(parts: BoxPart[], clips: NodeAnimClip[] = []): Buffer {
  const chunks: Buffer[] = [];
  let byteOffset = 0;
  const bufferViews: Array<Record<string, unknown>> = [];
  const accessors: Array<Record<string, unknown>> = [];

  const pushTyped = (typed: Float32Array | Uint16Array, target?: number) => {
    const raw = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const pad = (4 - (raw.length % 4)) % 4;
    const aligned = pad ? Buffer.concat([raw, Buffer.alloc(pad)]) : raw;
    chunks.push(aligned);
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: raw.length,
      ...(target ? { target } : {}),
    });
    byteOffset += aligned.length;
    return viewIndex;
  };

  const materials = parts.map((part, idx) => ({
    name: `${part.name}_Mat_${idx}`,
    pbrMetallicRoughness: {
      baseColorFactor: part.color,
      metallicFactor: part.metallic ?? 0.1,
      roughnessFactor: part.roughness ?? 0.65,
    },
  }));

  const meshes: Array<Record<string, unknown>> = [];
  const childIndices: number[] = [];
  const nodes: Array<Record<string, unknown>> = [{ name: "Root", children: childIndices }];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const geom = createBoxGeometry(part.size[0], part.size[1], part.size[2]);
    const posView = pushTyped(geom.positions, 34962);
    const normView = pushTyped(geom.normals, 34962);
    const idxView = pushTyped(geom.indices, 34963);

    const posAcc = accessors.length;
    accessors.push({ bufferView: posView, componentType: 5126, count: 24, type: "VEC3", min: geom.min, max: geom.max });
    const normAcc = accessors.length;
    accessors.push({ bufferView: normView, componentType: 5126, count: 24, type: "VEC3" });
    const idxAcc = accessors.length;
    accessors.push({ bufferView: idxView, componentType: 5123, count: 36, type: "SCALAR" });

    meshes.push({
      name: `${part.name}_Mesh`,
      primitives: [{ attributes: { POSITION: posAcc, NORMAL: normAcc }, indices: idxAcc, material: i }],
    });
    const nodeIdx = nodes.length;
    childIndices.push(nodeIdx);
    nodes.push({
      name: part.name,
      mesh: i,
      translation: part.translation,
    });
  }

  const animations = clips.map((clip) => {
    const samplers: Array<Record<string, unknown>> = [];
    const channels: Array<Record<string, unknown>> = [];
    for (const track of clip.tracks) {
      const timesArr = new Float32Array(track.times);
      const valsArr = new Float32Array(track.values);
      const tView = pushTyped(timesArr);
      const vView = pushTyped(valsArr);
      const tAcc = accessors.length;
      accessors.push({
        bufferView: tView,
        componentType: 5126,
        count: track.times.length,
        type: "SCALAR",
        min: [Math.min(...track.times)],
        max: [Math.max(...track.times)],
      });
      const vAcc = accessors.length;
      accessors.push({
        bufferView: vView,
        componentType: 5126,
        count: track.times.length,
        type: track.path === "rotation" ? "VEC4" : "VEC3",
      });
      const samplerIndex = samplers.length;
      samplers.push({ input: tAcc, output: vAcc, interpolation: "LINEAR" });
      channels.push({ sampler: samplerIndex, target: { node: track.nodeIndex, path: track.path } });
    }
    return { name: clip.name, samplers, channels };
  });

  const binChunk = Buffer.concat(chunks);
  const gltfJson = {
    asset: { version: "2.0", generator: "h5-factory-seed-3d" },
    scene: 0,
    scenes: [{ name: "Scene", nodes: [0] }],
    nodes,
    meshes,
    materials,
    bufferViews,
    accessors,
    ...(animations.length ? { animations } : {}),
    buffers: [{ byteLength: binChunk.length }],
  };

  const rawJson = Buffer.from(JSON.stringify(gltfJson), "utf8");
  const jsonPad = (4 - (rawJson.length % 4)) % 4;
  const jsonChunk = jsonPad ? Buffer.concat([rawJson, Buffer.alloc(jsonPad, 0x20)]) : rawJson;

  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);

  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);

  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);

  return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
}

type SeedSpec = {
  id: string;
  name: string;
  category: ModelCategory;
  tags: string[];
  description: string;
  build: () => Buffer;
};

const SEED_SPECS: SeedSpec[] = [
  {
    id: "chibi-runner",
    name: "Chibi Runner Hero",
    category: "characters",
    tags: ["hero", "runner", "humanoid", "player", "animated"],
    description: "Stylized Q-version runner character with Idle, Run, and Jump animations (height ~1.6m, origin at feet).",
    build: () =>
      buildProceduralGlb(
        [
          { name: "Torso", size: [0.52, 0.56, 0.34], translation: [0, 0.78, 0], color: [0.22, 0.56, 0.96, 1] },
          { name: "Head", size: [0.58, 0.54, 0.52], translation: [0, 1.36, 0], color: [0.98, 0.84, 0.72, 1] },
          { name: "LeftArm", size: [0.18, 0.46, 0.18], translation: [-0.38, 0.78, 0], color: [0.22, 0.56, 0.96, 1] },
          { name: "RightArm", size: [0.18, 0.46, 0.18], translation: [0.38, 0.78, 0], color: [0.22, 0.56, 0.96, 1] },
          { name: "LeftLeg", size: [0.2, 0.48, 0.22], translation: [-0.15, 0.24, 0], color: [0.18, 0.24, 0.36, 1] },
          { name: "RightLeg", size: [0.2, 0.48, 0.22], translation: [0.15, 0.24, 0], color: [0.18, 0.24, 0.36, 1] },
        ],
        [
          {
            name: "Idle",
            duration: 1.2,
            tracks: [
              { nodeIndex: 0, path: "translation", times: [0, 0.6, 1.2], values: [0, 0, 0, 0, 0.05, 0, 0, 0, 0] },
            ],
          },
          {
            name: "Run",
            duration: 0.6,
            tracks: [
              { nodeIndex: 3, path: "rotation", times: [0, 0.15, 0.3, 0.45, 0.6], values: [...quatFromEulerX(0), ...quatFromEulerX(38), ...quatFromEulerX(0), ...quatFromEulerX(-38), ...quatFromEulerX(0)] },
              { nodeIndex: 4, path: "rotation", times: [0, 0.15, 0.3, 0.45, 0.6], values: [...quatFromEulerX(0), ...quatFromEulerX(-38), ...quatFromEulerX(0), ...quatFromEulerX(38), ...quatFromEulerX(0)] },
              { nodeIndex: 5, path: "rotation", times: [0, 0.15, 0.3, 0.45, 0.6], values: [...quatFromEulerX(0), ...quatFromEulerX(-42), ...quatFromEulerX(0), ...quatFromEulerX(42), ...quatFromEulerX(0)] },
              { nodeIndex: 6, path: "rotation", times: [0, 0.15, 0.3, 0.45, 0.6], values: [...quatFromEulerX(0), ...quatFromEulerX(42), ...quatFromEulerX(0), ...quatFromEulerX(-42), ...quatFromEulerX(0)] },
            ],
          },
          {
            name: "Jump",
            duration: 0.5,
            tracks: [
              { nodeIndex: 0, path: "translation", times: [0, 0.25, 0.5], values: [0, 0, 0, 0, 0.45, 0, 0, 0, 0] },
            ],
          },
        ],
      ),
  },
  {
    id: "armored-knight",
    name: "Armored Mini Knight",
    category: "characters",
    tags: ["knight", "warrior", "rpg", "action", "hero", "animated"],
    description: "Stylized armored knight with visor, shield, and Idle, Walk, Attack animations.",
    build: () =>
      buildProceduralGlb(
        [
          { name: "ArmorBody", size: [0.58, 0.6, 0.38], translation: [0, 0.8, 0], color: [0.72, 0.76, 0.84, 1], metallic: 0.6, roughness: 0.35 },
          { name: "Helmet", size: [0.54, 0.52, 0.5], translation: [0, 1.38, 0], color: [0.82, 0.85, 0.9, 1], metallic: 0.65, roughness: 0.3 },
          { name: "Plume", size: [0.14, 0.24, 0.36], translation: [0, 1.72, -0.04], color: [0.9, 0.22, 0.24, 1] },
          { name: "SwordArm", size: [0.2, 0.55, 0.62], translation: [0.42, 0.82, 0.18], color: [0.95, 0.78, 0.25, 1], metallic: 0.5, roughness: 0.35 },
          { name: "ShieldArm", size: [0.16, 0.54, 0.48], translation: [-0.42, 0.82, 0.12], color: [0.2, 0.42, 0.82, 1], metallic: 0.4, roughness: 0.4 },
          { name: "Boots", size: [0.48, 0.48, 0.3], translation: [0, 0.24, 0], color: [0.34, 0.36, 0.42, 1], metallic: 0.4, roughness: 0.5 },
        ],
        [
          { name: "Idle", duration: 1.0, tracks: [{ nodeIndex: 0, path: "translation", times: [0, 0.5, 1.0], values: [0, 0, 0, 0, 0.04, 0, 0, 0, 0] }] },
          { name: "Walk", duration: 0.8, tracks: [{ nodeIndex: 0, path: "translation", times: [0, 0.2, 0.4, 0.6, 0.8], values: [0, 0, 0, 0, 0.06, 0, 0, 0, 0, 0, 0.06, 0, 0, 0, 0] }] },
          { name: "Attack", duration: 0.45, tracks: [{ nodeIndex: 4, path: "rotation", times: [0, 0.18, 0.45], values: [...quatFromEulerX(0), ...quatFromEulerX(65), ...quatFromEulerX(0)] }] },
        ],
      ),
  },
  {
    id: "slime-hopper",
    name: "Bouncy Slime Creature",
    category: "creatures",
    tags: ["enemy", "monster", "slime", "cute", "npc", "animated"],
    description: "Cute translucent-look enemy slime with squash-and-stretch Idle and Hop animations.",
    build: () =>
      buildProceduralGlb(
        [
          { name: "SlimeBody", size: [0.82, 0.62, 0.82], translation: [0, 0.31, 0], color: [0.24, 0.86, 0.54, 1], roughness: 0.25 },
          { name: "LeftEye", size: [0.12, 0.14, 0.08], translation: [-0.18, 0.38, 0.4], color: [0.1, 0.12, 0.16, 1] },
          { name: "RightEye", size: [0.12, 0.14, 0.08], translation: [0.18, 0.38, 0.4], color: [0.1, 0.12, 0.16, 1] },
        ],
        [
          { name: "Idle", duration: 1.0, tracks: [{ nodeIndex: 0, path: "scale", times: [0, 0.5, 1.0], values: [1, 1, 1, 1.08, 0.9, 1.08, 1, 1, 1] }] },
          { name: "Hop", duration: 0.6, tracks: [{ nodeIndex: 0, path: "translation", times: [0, 0.3, 0.6], values: [0, 0, 0, 0, 0.55, 0, 0, 0, 0] }] },
        ],
      ),
  },
  {
    id: "mini-kart",
    name: "Arcade Mini Kart",
    category: "vehicles",
    tags: ["car", "kart", "vehicle", "racing", "delivery"],
    description: "Compact stylized arcade kart/truck with chassis, cabin, and four wheels.",
    build: () =>
      buildProceduralGlb(
        [
          { name: "Chassis", size: [1.0, 0.32, 1.56], translation: [0, 0.28, 0], color: [0.94, 0.3, 0.26, 1], metallic: 0.3, roughness: 0.4 },
          { name: "Cabin", size: [0.8, 0.36, 0.72], translation: [0, 0.6, -0.1], color: [0.96, 0.97, 0.99, 1], roughness: 0.2 },
          { name: "WheelFL", size: [0.22, 0.34, 0.34], translation: [-0.54, 0.17, 0.48], color: [0.16, 0.17, 0.2, 1] },
          { name: "WheelFR", size: [0.22, 0.34, 0.34], translation: [0.54, 0.17, 0.48], color: [0.16, 0.17, 0.2, 1] },
          { name: "WheelBL", size: [0.22, 0.34, 0.34], translation: [-0.54, 0.17, -0.48], color: [0.16, 0.17, 0.2, 1] },
          { name: "WheelBR", size: [0.22, 0.34, 0.34], translation: [0.54, 0.17, -0.48], color: [0.16, 0.17, 0.2, 1] },
        ],
        [{ name: "Idle", duration: 0.6, tracks: [{ nodeIndex: 1, path: "translation", times: [0, 0.3, 0.6], values: [0, 0.28, 0, 0, 0.3, 0, 0, 0.28, 0] }] }],
      ),
  },
  {
    id: "gold-coin",
    name: "Spinning Gold Coin",
    category: "props",
    tags: ["coin", "collectible", "reward", "pickup", "animated"],
    description: "Shiny golden pickup coin with continuous Spin animation.",
    build: () =>
      buildProceduralGlb(
        [
          { name: "CoinDisc", size: [0.56, 0.56, 0.12], translation: [0, 0.45, 0], color: [1.0, 0.82, 0.18, 1], metallic: 0.75, roughness: 0.22 },
          { name: "CoinEmblem", size: [0.24, 0.32, 0.15], translation: [0, 0.45, 0], color: [1.0, 0.93, 0.55, 1], metallic: 0.8, roughness: 0.18 },
        ],
        [
          {
            name: "Spin",
            duration: 1.2,
            tracks: [
              {
                nodeIndex: 0,
                path: "rotation",
                times: [0, 0.4, 0.8, 1.2],
                values: [...quatFromEulerY(0), ...quatFromEulerY(120), ...quatFromEulerY(240), ...quatFromEulerY(360)],
              },
            ],
          },
        ],
      ),
  },
  {
    id: "treasure-chest",
    name: "Treasure Chest",
    category: "props",
    tags: ["chest", "goal", "loot", "box", "container", "animated"],
    description: "Stylized wooden & gold-trimmed chest with Open animation.",
    build: () =>
      buildProceduralGlb(
        [
          { name: "ChestBase", size: [0.84, 0.44, 0.62], translation: [0, 0.22, 0], color: [0.58, 0.35, 0.16, 1], roughness: 0.7 },
          { name: "ChestLid", size: [0.86, 0.26, 0.64], translation: [0, 0.56, 0], color: [0.66, 0.4, 0.18, 1], roughness: 0.65 },
          { name: "GoldLatch", size: [0.18, 0.2, 0.08], translation: [0, 0.44, 0.32], color: [0.98, 0.8, 0.22, 1], metallic: 0.7, roughness: 0.25 },
        ],
        [{ name: "Open", duration: 0.5, tracks: [{ nodeIndex: 2, path: "rotation", times: [0, 0.5], values: [...quatFromEulerX(0), ...quatFromEulerX(-55)] }] }],
      ),
  },
  {
    id: "hazard-barrier",
    name: "Hazard Roadblock",
    category: "props",
    tags: ["obstacle", "hazard", "barrier", "trap"],
    description: "High-contrast warning roadblock obstacle for runner, puzzle, and action levels.",
    build: () =>
      buildProceduralGlb([
        { name: "LeftPost", size: [0.16, 0.8, 0.16], translation: [-0.52, 0.4, 0], color: [0.28, 0.3, 0.35, 1] },
        { name: "RightPost", size: [0.16, 0.8, 0.16], translation: [0.52, 0.4, 0], color: [0.28, 0.3, 0.35, 1] },
        { name: "WarningBar", size: [1.24, 0.28, 0.2], translation: [0, 0.62, 0], color: [0.96, 0.56, 0.14, 1] },
      ]),
  },
  {
    id: "modular-platform",
    name: "Modular Stage Platform",
    category: "environment",
    tags: ["platform", "tile", "ground", "track", "stage"],
    description: "2x2 modular stylized stage platform with grass top and stone trim.",
    build: () =>
      buildProceduralGlb([
        { name: "StoneBase", size: [2.0, 0.36, 2.0], translation: [0, -0.22, 0], color: [0.46, 0.5, 0.58, 1], roughness: 0.8 },
        { name: "GrassTop", size: [2.04, 0.1, 2.04], translation: [0, 0.0, 0], color: [0.34, 0.76, 0.42, 1], roughness: 0.75 },
      ]),
  },
];

export async function ensureSeed3dLibrary(libraryRoot = config.assetsLibraryRoot) {
  const modelsRoot = path.join(libraryRoot, "3d");
  await Promise.all(MODEL_CATEGORIES.map((cat) => mkdir(path.join(modelsRoot, cat), { recursive: true })));
  for (const spec of SEED_SPECS) {
    const filePath = path.join(modelsRoot, spec.category, `${spec.id}.glb`);
    const metaPath = path.join(modelsRoot, spec.category, `${spec.id}.meta.json`);
    const exists = await stat(filePath).then((s) => s.isFile() && s.size > 64, () => false);
    if (!exists) {
      await writeFile(filePath, spec.build());
    }
    const metaExists = await stat(metaPath).then((s) => s.isFile(), () => false);
    if (!metaExists) {
      await writeFile(
        metaPath,
        JSON.stringify(
          {
            name: spec.name,
            tags: spec.tags,
            description: spec.description,
            source: "seed",
          },
          null,
          2,
        ),
        "utf8",
      );
    }
  }
}

export async function scan3dModelLibrary(libraryRoot = config.assetsLibraryRoot): Promise<Model3dCatalog> {
  await ensureSeed3dLibrary(libraryRoot);
  const modelsRoot = path.join(libraryRoot, "3d");
  const byCategory: Record<ModelCategory, number> = {
    characters: 0,
    creatures: 0,
    vehicles: 0,
    props: 0,
    environment: 0,
  };
  const items: Model3dEntry[] = [];

  for (const category of MODEL_CATEGORIES) {
    const dir = path.join(modelsRoot, category);
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".glb")) continue;
      const absPath = path.join(dir, entry.name);
      const fileInfo = await stat(absPath).catch(() => null);
      if (!fileInfo) continue;
      const rawId = path.basename(entry.name, path.extname(entry.name));
      const id = rawId.replace(/[^a-zA-Z0-9_-]/g, "-");
      const buf = await readFile(absPath);
      const inspected = inspectGlbBuffer(buf);
      if (!inspected.valid) continue;

      let sidecar: { name?: string; tags?: string[]; description?: string; source?: "seed" | "user" } = {};
      const sidecarPath = path.join(dir, `${rawId}.meta.json`);
      try {
        sidecar = JSON.parse(await readFile(sidecarPath, "utf8")) as typeof sidecar;
      } catch {
        // Optional metadata sidecar
      }

      const inferredSource = sidecar.source ?? (inspected.generator === "h5-factory-seed-3d" ? "seed" : "user");
      const defaultTags = [category, ...rawId.split(/[-_]+/).filter(Boolean), ...(inspected.animations.length ? ["animated"] : [])];
      const mergedTags = [...new Set((sidecar.tags?.length ? sidecar.tags : defaultTags).map((t) => String(t).toLowerCase()))];

      items.push({
        id,
        name: sidecar.name || rawId.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        category,
        relativePath: `3d/${category}/${entry.name}`,
        fileSize: fileInfo.size,
        tags: mergedTags,
        description:
          sidecar.description ||
          `${category} 3D GLB model (${inspected.meshCount} mesh, ${inspected.triangleCount} tris${inspected.animations.length ? `, animations: ${inspected.animations.join(", ")}` : ""}).`,
        animations: inspected.animations,
        rigged: inspected.rigged,
        meshCount: inspected.meshCount,
        materialCount: inspected.materialCount,
        vertexCount: inspected.vertexCount,
        triangleCount: inspected.triangleCount,
        source: inferredSource,
        updatedAt: fileInfo.mtime.toISOString(),
      });
      byCategory[category] += 1;
    }
  }

  items.sort((a, b) => a.category.localeCompare(b.category) || a.id.localeCompare(b.id));
  const vendorBundlePath = path.join(libraryRoot, "vendor", "three-h5.min.js");
  const vendorBundleReady = await stat(vendorBundlePath).then((s) => s.isFile() && s.size > 10_000, () => false);

  const catalog: Model3dCatalog = {
    root: modelsRoot,
    scannedAt: new Date().toISOString(),
    total: items.length,
    byCategory,
    vendorBundleReady,
    items,
  };
  await writeFile(path.join(modelsRoot, "catalog.json"), JSON.stringify(catalog, null, 2), "utf8").catch(() => undefined);
  return catalog;
}

export async function copyLibraryModelsToPackage(
  requestedIds: string[],
  packageRoot: string,
  libraryRoot = config.assetsLibraryRoot,
): Promise<Array<{ id: string; relativeUrl: string; entry: Model3dEntry }>> {
  if (!requestedIds.length) return [];
  const catalog = await scan3dModelLibrary(libraryRoot);
  const byId = new Map(catalog.items.map((item) => [item.id.toLowerCase(), item]));
  const modelsOutDir = path.join(packageRoot, "assets", "models");
  await mkdir(modelsOutDir, { recursive: true });

  const copied: Array<{ id: string; relativeUrl: string; entry: Model3dEntry }> = [];
  for (const rawId of requestedIds) {
    const normalized = String(rawId || "").trim().toLowerCase();
    const match = byId.get(normalized);
    if (!match) continue;
    const srcPath = path.join(libraryRoot, ...match.relativePath.split("/"));
    const fileName = `${match.id}.glb`;
    const destPath = path.join(modelsOutDir, fileName);
    await copyFile(srcPath, destPath);
    copied.push({
      id: match.id,
      relativeUrl: `assets/models/${fileName}`,
      entry: match,
    });
  }
  return copied;
}

export function format3dLibraryForPrompt(catalog: Model3dCatalog): string {
  if (!catalog.items.length) return "No prebuilt 3D models currently in local library.";
  const lines = [
    "Available Local 3D Model Library (`library3dIds` — prefer these for characters, creatures, vehicles, and standard pickups):",
    "| ID | Category | Animations | Tris | Size | Description |",
    "|---|---|---|---|---|---|",
  ];
  for (const item of catalog.items.slice(0, 40)) {
    const anims = item.animations.length ? item.animations.join(", ") : "static";
    const kb = `${Math.max(1, Math.round(item.fileSize / 1024))}KB`;
    lines.push(`| \`${item.id}\` | ${item.category} | ${anims} | ${item.triangleCount} | ${kb} | ${item.description} |`);
  }
  return lines.join("\n");
}
