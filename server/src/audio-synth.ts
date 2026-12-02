import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export type PlannedAudioAsset = {
  id?: string;
  role?: string;
  prompt?: string;
  bpm?: number;
};

export type AudioAssetMapEntry = {
  id: string;
  url: string;
  type: "audio";
  subtype: string;
  aspect_ratio: string;
  prompt: string;
};

const SAMPLE_RATE = 22050;

function encodeMono16BitWav(samples: Float32Array, sampleRate = SAMPLE_RATE): Buffer {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM header size
  buf.writeUInt16LE(1, 20); // PCM format = 1
  buf.writeUInt16LE(1, 22); // Mono = 1 channel
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buf.writeUInt16LE(2, 32); // Block align
  buf.writeUInt16LE(16, 34); // Bits per sample
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buf.writeInt16LE(int16, 44 + i * 2);
  }
  return buf;
}

function oscSample(phase: number, wave: "sine" | "triangle" | "square" | "saw"): number {
  const p = phase - Math.floor(phase);
  switch (wave) {
    case "sine":
      return Math.sin(p * Math.PI * 2);
    case "triangle":
      return 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25));
    case "square":
      return p < 0.5 ? 0.8 : -0.8;
    case "saw":
      return 2 * p - 1;
  }
}

function addToneNote(
  target: Float32Array,
  options: {
    startSec: number;
    durationSec: number;
    freqStart: number;
    freqEnd?: number;
    wave?: "sine" | "triangle" | "square" | "saw";
    gain?: number;
    attackSec?: number;
  },
) {
  const startIdx = Math.max(0, Math.floor(options.startSec * SAMPLE_RATE));
  const totalIdx = Math.max(1, Math.floor(options.durationSec * SAMPLE_RATE));
  const attackIdx = Math.max(1, Math.floor((options.attackSec ?? 0.006) * SAMPLE_RATE));
  const f0 = Math.max(30, options.freqStart);
  const f1 = Math.max(30, options.freqEnd ?? f0);
  const gain = options.gain ?? 0.45;
  const wave = options.wave ?? "triangle";
  let phase = 0;

  for (let i = 0; i < totalIdx && startIdx + i < target.length; i++) {
    const progress = i / totalIdx;
    const freq = f0 * Math.pow(f1 / f0, progress);
    phase += freq / SAMPLE_RATE;
    const attackEnv = i < attackIdx ? i / attackIdx : 1;
    const decayEnv = Math.pow(1 - progress, 1.65);
    // Add subtle harmonic overtone for warmth
    const sig = oscSample(phase, wave) * 0.8 + Math.sin(phase * Math.PI * 4) * 0.2;
    target[startIdx + i] += sig * gain * attackEnv * decayEnv;
  }
}

function synthesizeCueByRole(role: string, styleIndex = 0, bpm = 116): Float32Array {
  const cleanRole = role.toLowerCase();

  if (cleanRole.includes("bgm") || cleanRole.includes("music") || cleanRole.includes("loop")) {
    const safeBpm = Math.max(84, Math.min(156, Number(bpm) || 116));
    const stepSec = 60 / safeBpm / 2; // eighth-note grid (16 steps = 2 bars seamless loop)
    const steps = 16;
    const totalSec = steps * stepSec;
    const out = new Float32Array(Math.floor(totalSec * SAMPLE_RATE));

    const palettes: Array<{ lead: number[]; bass: number[]; wave: "sine" | "triangle" }> = [
      {
        lead: [523.25, 659.25, 783.99, 659.25, 587.33, 659.25, 880.0, 783.99, 523.25, 659.25, 783.99, 1046.5, 880.0, 783.99, 659.25, 587.33],
        bass: [130.81, 130.81, 196.0, 196.0, 146.83, 146.83, 220.0, 220.0, 130.81, 130.81, 174.61, 174.61, 196.0, 196.0, 146.83, 196.0],
        wave: "sine",
      },
      {
        lead: [587.33, 739.99, 880.0, 739.99, 659.25, 880.0, 987.77, 880.0, 587.33, 739.99, 880.0, 1174.66, 987.77, 880.0, 739.99, 659.25],
        bass: [146.83, 220.0, 146.83, 220.0, 164.81, 220.0, 164.81, 220.0, 146.83, 220.0, 196.0, 246.94, 220.0, 196.0, 164.81, 146.83],
        wave: "triangle",
      },
    ];
    const p = palettes[Math.abs(styleIndex) % palettes.length]!;
    for (let s = 0; s < steps; s++) {
      addToneNote(out, {
        startSec: s * stepSec,
        durationSec: stepSec * 0.92,
        freqStart: p.lead[s]!,
        wave: p.wave,
        gain: 0.22,
      });
      if (s % 2 === 0) {
        addToneNote(out, {
          startSec: s * stepSec,
          durationSec: stepSec * 1.8,
          freqStart: p.bass[s]!,
          wave: "triangle",
          gain: 0.26,
        });
      }
    }
    // Cross-fade last 25ms for click-free loop seam
    const fadeSamples = Math.min(550, Math.floor(out.length * 0.05));
    for (let i = 0; i < fadeSamples; i++) {
      const k = i / fadeSamples;
      out[out.length - 1 - i]! *= k;
      out[i]! *= k;
    }
    return out;
  }

  if (cleanRole.includes("win") || cleanRole.includes("victory") || cleanRole.includes("clear")) {
    const out = new Float32Array(Math.floor(0.62 * SAMPLE_RATE));
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      addToneNote(out, { startSec: idx * 0.09, durationSec: 0.28, freqStart: n, freqEnd: n * 1.01, wave: "triangle", gain: 0.42 });
    });
    return out;
  }

  if (cleanRole.includes("lose") || cleanRole.includes("fail") || cleanRole.includes("over")) {
    const out = new Float32Array(Math.floor(0.52 * SAMPLE_RATE));
    addToneNote(out, { startSec: 0, durationSec: 0.22, freqStart: 349.23, freqEnd: 277.18, wave: "saw", gain: 0.36 });
    addToneNote(out, { startSec: 0.18, durationSec: 0.32, freqStart: 261.63, freqEnd: 146.83, wave: "saw", gain: 0.4 });
    return out;
  }

  if (cleanRole.includes("hit") || cleanRole.includes("crash") || cleanRole.includes("explosion") || cleanRole.includes("damage")) {
    const len = Math.floor(0.22 * SAMPLE_RATE);
    const out = new Float32Array(len);
    addToneNote(out, { startSec: 0, durationSec: 0.2, freqStart: 195, freqEnd: 52, wave: "saw", gain: 0.55 });
    // Deterministic PRNG noise burst transient
    let seed = 1337;
    for (let i = 0; i < Math.min(len, Math.floor(0.09 * SAMPLE_RATE)); i++) {
      seed = (seed * 16807) % 2147483647;
      const noise = (seed / 1073741823.5 - 1) * Math.pow(1 - i / (0.09 * SAMPLE_RATE), 2);
      out[i] += noise * 0.32;
    }
    return out;
  }

  if (cleanRole.includes("power") || cleanRole.includes("boost") || cleanRole.includes("upgrade")) {
    const out = new Float32Array(Math.floor(0.36 * SAMPLE_RATE));
    [440, 554.37, 659.25, 880].forEach((n, idx) => {
      addToneNote(out, { startSec: idx * 0.055, durationSec: 0.16, freqStart: n, freqEnd: n * 1.12, wave: "triangle", gain: 0.38 });
    });
    return out;
  }

  if (cleanRole.includes("collect") || cleanRole.includes("coin") || cleanRole.includes("combo") || cleanRole.includes("score")) {
    const out = new Float32Array(Math.floor(0.18 * SAMPLE_RATE));
    addToneNote(out, { startSec: 0, durationSec: 0.08, freqStart: 659.25, freqEnd: 880, wave: "sine", gain: 0.45 });
    addToneNote(out, { startSec: 0.05, durationSec: 0.12, freqStart: 987.77, freqEnd: 1318.5, wave: "triangle", gain: 0.42 });
    return out;
  }

  // Default crisp tactile UI / action tap
  const out = new Float32Array(Math.floor(0.09 * SAMPLE_RATE));
  addToneNote(out, { startSec: 0, durationSec: 0.085, freqStart: 520, freqEnd: 740, wave: "sine", gain: 0.46 });
  return out;
}

const DEFAULT_AUDIO_SPECS: Array<{ id: string; role: string; prompt: string }> = [
  { id: "sfx_tap", role: "tap", prompt: "Crisp tactile mobile tap & release feedback cue" },
  { id: "sfx_collect", role: "collect", prompt: "Bright harmonic pickup & combo chime" },
  { id: "sfx_powerup", role: "powerup", prompt: "Ascending triad boost & milestone shimmer" },
  { id: "sfx_hit", role: "hit", prompt: "Punchy impact thump with transient burst" },
  { id: "sfx_win", role: "win", prompt: "Celebratory stage-clear fanfare chord" },
  { id: "sfx_lose", role: "lose", prompt: "Gentle descending game-over cadence" },
  { id: "bgm_loop", role: "bgm", prompt: "Seamless 2-bar rhythmic arcade background loop" },
];

export function resolvePlannedAudioSpecs(customList?: PlannedAudioAsset[]): Array<{ id: string; role: string; prompt: string; bpm?: number }> {
  const byId = new Map<string, { id: string; role: string; prompt: string; bpm?: number }>();
  for (const item of DEFAULT_AUDIO_SPECS) {
    byId.set(item.id, { ...item });
  }
  if (Array.isArray(customList)) {
    for (const raw of customList.slice(0, 6)) {
      const cleanId = String(raw?.id || "")
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 48);
      if (!cleanId) continue;
      byId.set(cleanId, {
        id: cleanId,
        role: String(raw?.role || cleanId).trim(),
        prompt: String(raw?.prompt || `Synthesized game audio cue ${cleanId}`).trim(),
        bpm: typeof raw?.bpm === "number" ? raw.bpm : undefined,
      });
    }
  }
  return [...byId.values()];
}

export function formatPlannedAudioSummary(specs: Array<{ id: string; role: string }>): string[] {
  return specs.map((s) => `  - Audio WAV \`${s.id}\` -> \`assets/audio/${s.id}.wav\` (role: ${s.role})`);
}

export async function generateAudioAssetsForPackage(options: {
  packageDir: string;
  styleIndex?: number;
  bgmBpm?: number;
  audioAssets?: PlannedAudioAsset[];
}): Promise<{
  mapEntries: AudioAssetMapEntry[];
  summaryLines: string[];
  count: number;
}> {
  const specs = resolvePlannedAudioSpecs(options.audioAssets);
  const audioDir = path.join(options.packageDir, "assets", "audio");
  await mkdir(audioDir, { recursive: true });

  const mapEntries: AudioAssetMapEntry[] = [];
  const summaryLines: string[] = [];

  await Promise.all(
    specs.map(async (spec) => {
      const pcm = synthesizeCueByRole(spec.role || spec.id, options.styleIndex ?? 0, spec.bpm ?? options.bgmBpm ?? 116);
      const wavBuf = encodeMono16BitWav(pcm);
      const relUrl = `assets/audio/${spec.id}.wav`;
      await writeFile(path.join(options.packageDir, ...relUrl.split("/")), wavBuf);
      mapEntries.push({
        id: spec.id,
        url: relUrl,
        type: "audio",
        subtype: spec.role.includes("bgm") ? "bgm" : "sfx",
        aspect_ratio: "1:1",
        prompt: spec.prompt,
      });
      summaryLines.push(`  - Audio WAV \`${spec.id}\` -> \`${relUrl}\` (${Math.max(1, Math.round(wavBuf.length / 1024))} KB)`);
    }),
  );

  // Preserve deterministic order matching `specs`
  const orderedIds = new Map(specs.map((s, idx) => [s.id, idx]));
  mapEntries.sort((a, b) => (orderedIds.get(a.id) ?? 99) - (orderedIds.get(b.id) ?? 99));

  return { mapEntries, summaryLines, count: mapEntries.length };
}
