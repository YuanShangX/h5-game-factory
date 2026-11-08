// static-server.mjs — 零依赖静态服务，供审核预览用。
//
// 设计要点（针对旧方案"扫 10 个端口 / 端口占用 / 空响应"的脆弱性）：
//   - 监听 127.0.0.1，端口交给 OS 分配（listen 0），彻底不需要扫端口。
//   - 只服务传入的**包根**，防目录穿越，绝不暴露父目录/其它游戏。
//   - 提供 health check：GET /index.html 必须 200 + 非空 + 命中 marker。
//
// 用法（独立）：node static-server.mjs <root> [marker]
// 用法（模块）：import { startServer } from './static-server.mjs'

import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export async function startServer(root) {
  const resolvedRoot = path.resolve(root);
  const stat = await fs.stat(resolvedRoot).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error(`Package root is not a directory: ${resolvedRoot}`);
  }

  const server = http.createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

      // 防目录穿越：解析后必须仍在 root 内。
      const filePath = path.resolve(resolvedRoot, '.' + urlPath);
      if (filePath !== resolvedRoot && !filePath.startsWith(resolvedRoot + path.sep)) {
        res.writeHead(403).end('Forbidden');
        return;
      }

      const fstat = await fs.stat(filePath).catch(() => null);
      if (!fstat || !fstat.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }

      const body = await fs.readFile(filePath);
      const mime = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, { 'content-type': mime, 'content-length': body.length });
      res.end(body);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('Server error: ' + err.message);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/index.html`;

  return {
    port,
    url,
    root: resolvedRoot,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// GET /index.html 必须 200 + 非空 + 命中 marker（若给了 marker）。
export async function healthCheck(url, marker) {
  const res = await fetch(url);
  const text = await res.text();
  const ok = res.status === 200 && text.trim().length > 0 && (!marker || text.includes(marker));
  return {
    ok,
    status: res.status,
    bytes: text.length,
    markerMatched: marker ? text.includes(marker) : null,
  };
}

// 独立运行：起服务并保持存活，打印 URL。
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('static-server.mjs')) {
  const [, , root, marker] = process.argv;
  if (!root) {
    console.error('Usage: node static-server.mjs <root> [marker]');
    process.exit(2);
  }
  const srv = await startServer(root);
  const health = await healthCheck(srv.url, marker);
  console.log(JSON.stringify({ ...srv, close: undefined, health }, null, 2));
  if (!health.ok) {
    console.error('Health check FAILED');
    await srv.close();
    process.exit(1);
  }
  console.log('Server alive. Ctrl+C to stop.');
}
