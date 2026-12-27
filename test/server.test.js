import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { createAppServer, recognizePdf } from '../server.js';

async function withServer(recognize, check) {
  const server = createAppServer({ recognize });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await check(base); } finally { await new Promise((resolve) => server.close(resolve)); }
}

test('local PDF endpoint validates requests and returns recognised MusicXML', async () => {
  let calls = 0;
  await withServer(async (pdf) => { calls++; assert.equal(pdf.toString(), '%PDF-test'); return '<score-partwise/>'; }, async (base) => {
    const send = (origin, body = '%PDF-test') => fetch(`${base}/api/recognize`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/pdf' }, body,
    });
    assert.equal((await send('https://elsewhere.example')).status, 403);
    assert.equal((await send(base, 'not a pdf')).status, 400);
    const response = await send(base);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).xml, '<score-partwise/>');
    assert.equal(calls, 1);
    assert.equal((await fetch(`${base}/package.json`)).status, 404);
    const status = await new Promise((resolve, reject) => get(base, { headers: { Host: 'attacker.example:8080' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
    assert.equal(status, 403);
  });
});

test('returns a clear error if Audiveris is missing', async () => {
  await assert.rejects(recognizePdf(Buffer.from('%PDF-test'), { executable: 'missing-audiveris-test-executable' }), /Audiveris was not found/);
});

test('does not run two recognition jobs concurrently', async () => {
  let release, started;
  const ready = new Promise((resolve) => { started = resolve; });
  const wait = new Promise((resolve) => { release = resolve; });
  await withServer(async () => { started(); await wait; return '<score-partwise/>'; }, async (base) => {
    const send = () => fetch(`${base}/api/recognize`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/pdf' }, body: '%PDF-test' });
    const first = send();
    await ready;
    try { assert.equal((await send()).status, 429); } finally { release(); }
    assert.equal((await first).status, 200);
  });
});
