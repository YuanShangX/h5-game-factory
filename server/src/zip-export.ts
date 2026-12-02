import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { deflateRawSync } from "node:zlib";

const FORBIDDEN_EXPORT_DIRS = new Set([
  "node_modules",
  ".git",
  "__pycache__",
  "screenshots",
  "screenshot",
  "test",
  "tests",
  "qa",
  "evidence",
  "reports",
  "garden-gpt-image-2",
  "edge-profile",
  "chrome-profile",
  "browser-profile",
  "imagegen-source",
]);
const FORBIDDEN_EXPORT_FILES = new Set([".DS_Store", "Thumbs.db", "review-report.md", "DESIGN.md"]);
const FORBIDDEN_EXPORT_EXTS = new Set([".exe", ".dll", ".so", ".dylib", ".swf", ".bat", ".sh", ".map", ".zip"]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { time: dosTime, date: dosDate };
}

export type ZipInputEntry = {
  zipPath: string;
  data: Buffer;
  mtime?: Date;
};

export function createZipBuffer(entries: ZipInputEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanPath = entry.zipPath.replaceAll("\\", "/").replace(/^\/+/, "");
    const nameBytes = Buffer.from(cleanPath, "utf8");
    const raw = entry.data;
    const checksum = crc32(raw);
    const compressed = deflateRawSync(raw, { level: 6 });
    const useStore = compressed.length >= raw.length;
    const payload = useStore ? raw : compressed;
    const method = useStore ? 0 : 8;
    const { time, date } = dosDateTime(entry.mtime ?? new Date());

    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(date, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBytes.copy(localHeader, 30);

    const centralHeader = Buffer.alloc(46 + nameBytes.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(date, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBytes.copy(centralHeader, 46);

    localParts.push(localHeader, payload);
    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

export async function collectCleanGameFiles(packageRoot: string, folderPrefix: string): Promise<ZipInputEntry[]> {
  const entries: ZipInputEntry[] = [];
  const queue: Array<{ abs: string; rel: string }> = [{ abs: path.resolve(packageRoot), rel: "" }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = await readdir(current.abs, { withFileTypes: true }).catch(() => []);
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (child.isSymbolicLink()) continue;
      const rel = current.rel ? `${current.rel}/${child.name}` : child.name;
      const fullPath = path.join(current.abs, child.name);
      if (child.isDirectory()) {
        if (FORBIDDEN_EXPORT_DIRS.has(child.name)) continue;
        queue.push({ abs: fullPath, rel });
      } else if (child.isFile()) {
        const ext = path.extname(child.name).toLowerCase();
        if (FORBIDDEN_EXPORT_FILES.has(child.name) || FORBIDDEN_EXPORT_EXTS.has(ext)) continue;
        const info = await stat(fullPath);
        const data = await readFile(fullPath);
        entries.push({
          zipPath: folderPrefix ? `${folderPrefix}/${rel}` : rel,
          data,
          mtime: info.mtime,
        });
      }
    }
  }
  return entries;
}
