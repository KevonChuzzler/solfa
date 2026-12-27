import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const MAX_PDF = 20 * 1024 * 1024;
const MAX_XML = 10 * 1024 * 1024;

export async function recognizePdf(pdf, { executable = process.env.AUDIVERIS || defaultExecutable() } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'solfa-omr-'));
  try {
    const input = join(dir, 'input.pdf');
    await writeFile(input, pdf);
    try {
      await run(executable, [
        '-batch',
        '-constant', 'org.audiveris.omr.sheet.BookManager.useCompression=false',
        '-constant', 'org.audiveris.omr.sheet.BookManager.useSeparateBookFolders=false',
        '-constant', 'org.audiveris.omr.sheet.BookManager.useOpus=false',
        '-export', '-output', dir, '--', input,
      ], { timeout: 180000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error('Audiveris was not found. Install it or set AUDIVERIS to its executable path before starting the service.');
      if (e.killed) throw new Error('Audiveris timed out after 3 minutes.');
      const detail = (e.stderr || e.stdout || e.message).trim().slice(-800);
      throw new Error(`Audiveris failed: ${detail}`);
    }
    const files = (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.xml'));
    if (files.length !== 1) throw new Error(`Audiveris produced ${files.length} MusicXML files; exactly one is required. Review the PDF in Audiveris and export the desired score manually.`);
    const output = join(dir, files[0]);
    if ((await stat(output)).size > MAX_XML) throw new Error('Recognised MusicXML is too large.');
    return await readFile(output, 'utf8');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function defaultExecutable() {
  const windowsPath = join(process.env.ProgramFiles || 'C:\\Program Files', 'Audiveris', 'Audiveris.exe');
  return process.platform === 'win32' && existsSync(windowsPath) ? windowsPath : 'audiveris';
}

function reply(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

export function createAppServer({ recognize = recognizePdf } = {}) {
  let busy = false;
  return createServer(async (req, res) => {
    try {
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host || '')) return reply(res, 403, { error: 'Use the 127.0.0.1 address shown by the service.' });
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/recognize') {
        const origin = req.headers.origin;
        if (req.method !== 'POST' || origin !== `http://${req.headers.host}` || !/^application\/pdf(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
          return reply(res, 403, { error: 'Use the local app to submit a PDF.' });
        }
        if (busy) return reply(res, 429, { error: 'Another PDF is being recognised. Wait for it to finish.' });
        busy = true;
        try {
          req.setTimeout(30000, () => req.destroy(new Error('PDF upload timed out.')));
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > MAX_PDF) return reply(res, 413, { error: 'PDF exceeds the 20 MiB limit.' });
            chunks.push(chunk);
          }
          req.setTimeout(0);
          const pdf = Buffer.concat(chunks);
          if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) return reply(res, 400, { error: 'The selected file is not a PDF.' });
          const xml = await recognize(pdf);
          return reply(res, 200, { xml });
        } catch (e) {
          return reply(res, 500, { error: e.message });
        } finally {
          busy = false;
        }
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, { error: 'Method not allowed.' });
      const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      if (!/^\/(?:index\.html|(?:src|web|examples)\/[^/\\]+)$/.test(pathname)) return reply(res, 404, { error: 'Not found.' });
      const path = resolve(root, '.' + pathname);
      if (!path.startsWith(root + sep)) return reply(res, 404, { error: 'Not found.' });
      const data = await readFile(path);
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.txt': 'text/plain', '.musicxml': 'application/xml' };
      res.writeHead(200, { 'Content-Type': `${types[extname(path)] || 'application/octet-stream'}; charset=utf-8`, 'X-Content-Type-Options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (e) {
      if (!res.headersSent) reply(res, e.code === 'ENOENT' ? 404 : 500, { error: e.code === 'ENOENT' ? 'Not found.' : e.message });
      else res.destroy(e);
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');
  createAppServer().listen(port, '127.0.0.1', () => console.log(`Open http://127.0.0.1:${port}/ (Audiveris: ${process.env.AUDIVERIS || defaultExecutable()})`));
}
