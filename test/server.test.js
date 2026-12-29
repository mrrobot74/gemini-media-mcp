// Runs the bundled server over real stdio against a fake Gemini API.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PNG } from 'pngjs';

const KEY = 'test-key-123';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(100, 7)]);
const png = (w, h, noise) => {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < p.data.length; i++) p.data[i] = noise ? Math.random() * 256 : 200;
  return PNG.sync.write(p);
};
const imageReply = (bytes) => ({
  id: 'int-1', status: 'completed',
  steps: [
    { type: 'thought', content: [{ type: 'image', mime_type: 'image/png', data: 'ZHJhZnQ=' }] },
    { type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: bytes.toString('base64') }] },
  ],
});

let api, base, tmp, calls, handler;
const clients = [];

async function connect(extra = {}) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('dist/server/index.cjs')],
    env: {
      ...process.env, GEMINI_API_KEY: KEY, GEMINI_BASE_URL: base, GEMINI_POLL_MS: '20',
      GEMINI_OUTPUT_DIR: path.join(tmp, 'out'), GEMINI_IMAGE_MODEL: '${user_config.image_model}', ...extra,
    },
  }));
  clients.push(client);
  return client;
}
const call = (c, name, args) => c.callTool({ name, arguments: args });

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini mcp ü '));
  api = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c)).on('end', async () => {
      const raw = Buffer.concat(chunks);
      const entry = { method: req.method, url: req.url, headers: req.headers, raw };
      try { entry.json = JSON.parse(raw); } catch { /* binary */ }
      calls.push(entry);
      const out = await handler(entry);
      res.writeHead(out.status ?? 200, out.headers);
      res.end(Buffer.isBuffer(out.body) ? out.body : JSON.stringify(out.body ?? {}));
    });
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${api.address().port}`;
});
beforeEach(() => { calls = []; });
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  api.close();
  await fs.rm(tmp, { recursive: true });
});

test('lists the four tools', async () => {
  const { tools } = await (await connect()).listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['check_job', 'generate_image', 'generate_video', 'upscale_image']);
});

test('generates an image, saves it, never overwrites', async () => {
  const c = await connect();
  const picture = png(20, 10);
  handler = () => ({ body: imageReply(picture) });
  const args = { prompt: 'Größer Hund / am: Strand', aspect_ratio: '16:9', transparent_background: true };
  const r = await call(c, 'generate_image', args);
  assert.ok(!r.isError, r.content[0].text);
  assert.match(r.content[0].text, /interaction_id: int-1/);
  assert.equal(r.content.length, 2, 'one preview, no thought draft');
  assert.deepEqual(await fs.readFile(path.join(tmp, 'out', 'Grosser-Hund-am-Strand.png')), picture);
  assert.equal(calls[0].url, '/v1beta/interactions');
  assert.equal(calls[0].headers['x-goog-api-key'], KEY);
  assert.deepEqual(calls[0].json, {
    model: 'gemini-nano-banana-3',
    input: [{ type: 'text', text: args.prompt }],
    response_format: { type: 'image', mime_type: 'image/png', image_size: '1K', aspect_ratio: '16:9', background: 'transparent' },
  });
  await call(c, 'generate_image', args);
  await fs.access(path.join(tmp, 'out', 'Grosser-Hund-am-Strand-2.png'));
});

test('large image gets a small preview; upscale sends no text', async () => {
  const c = await connect();
  const big = png(1500, 1000, true);
  const src = path.join(tmp, 'quelle.png');
  await fs.writeFile(src, png(8, 8));
  handler = () => ({ body: imageReply(big) });
  const r = await call(c, 'upscale_image', { image: src });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(r.content[1].mimeType, 'image/jpeg');
  assert.ok(r.content[1].data.length < 700 * 1024);
  assert.equal(calls[0].json.input.length, 1);
  assert.equal(calls[0].json.input[0].type, 'image');
  assert.equal(calls[0].json.generation_config.image_config.task, 'upscale');
});

test('refuses to upload files that are not media', async () => {
  const c = await connect();
  const secret = path.join(tmp, 'secret.png');
  await fs.writeFile(secret, 'PASSWORD=hunter2 and more text');
  const r = await call(c, 'generate_image', { prompt: 'x', reference_images: [secret] });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /not a supported image/);
  assert.equal(calls.length, 0);
});

test('slow video: job id, then upload, polling and download', async () => {
  const c = await connect({ GEMINI_WAIT_SECONDS: '0.05' });
  const clip = path.join(tmp, 'clip.mp4');
  await fs.writeFile(clip, MP4);
  let polls = 0;
  handler = async ({ url, method }) => {
    if (url === '/upload/v1beta/files') return { headers: { 'x-goog-upload-url': `${base}/upload/v1beta/files?upload_id=1` } };
    if (url.includes('upload_id')) return { body: { file: { name: 'files/up1', state: 'PROCESSING' } } };
    if (url === '/v1beta/files/up1') return { body: { name: 'files/up1', uri: 'https://x/files/up1', mimeType: 'video/mp4', state: 'ACTIVE' } };
    if (method === 'POST') {
      await new Promise((r) => setTimeout(r, 300));
      return { body: { id: 'vid-1', status: 'in_progress' } };
    }
    if (url === '/v1beta/interactions/vid-1') {
      return { body: { id: 'vid-1', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', uri: `${base}/v1beta/files/abc:download?alt=media` }] }] } };
    }
    if (url === '/v1beta/files/abc') return { body: { state: polls++ ? 'ACTIVE' : 'PROCESSING' } };
    if (url === '/v1beta/files/abc:download?alt=media') return { status: 302, headers: { location: `http://localhost:${api.address().port}/cdn` } };
    if (url === '/cdn') return { body: MP4 };
    return { status: 404, body: { error: { message: url } } };
  };
  let r = await call(c, 'generate_video', { prompt: 'Welle', videos: [clip], duration_seconds: 5 });
  const id = /job_id: (\w+)/.exec(r.content[0].text)[1];
  for (let i = 0; i < 100 && /Still/.test(r.content[0].text); i++) r = await call(c, 'check_job', { job_id: id });
  assert.match(r.content[0].text, /Welle\.mp4/);
  assert.deepEqual(await fs.readFile(path.join(tmp, 'out', 'Welle.mp4')), MP4);
  const post = calls.find((x) => x.url === '/v1beta/interactions');
  assert.equal(post.json.input[0].uri, 'https://x/files/up1');
  assert.deepEqual(post.json.response_format, { type: 'video', delivery: 'uri', resolution: '720p', duration: '5s' });
  assert.equal(calls.find((x) => x.url === '/cdn').headers['x-goog-api-key'], undefined, 'key must not leave the API host');
});

test('errors are readable', async () => {
  const c = await connect();
  handler = () => ({ status: 400, body: [{ error: { message: 'API key not valid.', status: 'INVALID_ARGUMENT' } }] });
  let r = await call(c, 'generate_image', { prompt: 'x' });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /API key not valid.*Check the Gemini API key/);
  handler = () => ({ body: { id: 'b', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'I cannot do that' }] }] } });
  r = await call(c, 'generate_image', { prompt: 'x' });
  assert.match(r.content[0].text, /I cannot do that/);
  calls = [];
  handler = () => (calls.length < 2 ? { status: 503, body: {} } : { body: imageReply(png(2, 2)) });
  r = await call(c, 'generate_image', { prompt: 'retry' });
  assert.ok(!r.isError);
  const noKey = await connect({ GEMINI_API_KEY: '' });
  assert.match((await call(noKey, 'generate_image', { prompt: 'x' })).content[0].text, /No Gemini API key/);
});
