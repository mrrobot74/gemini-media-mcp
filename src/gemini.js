// Minimal REST client for the Gemini Interactions + Files API (v1beta).
// node:http(s) is used instead of fetch because fetch aborts after 300 s without
// response headers, and 4K/8K images or long videos can take longer than that.
import http from 'node:http';
import https from 'node:https';

const API_REVISION = '2026-05-20'; // same as Google's SDK 3.12
const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;
const FILE_POLL_TIMEOUT_MS = 10 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function send(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'http:' ? http : https;
    const req = lib.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    const timer = setTimeout(
      () => req.destroy(new Error(`No answer from Gemini after ${REQUEST_TIMEOUT_MS / 60000} minutes`)),
      REQUEST_TIMEOUT_MS,
    );
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.end(body);
  });
}

export class GeminiError extends Error {}

function apiError(res) {
  let message = res.body.toString('utf8').slice(0, 500);
  let status = '';
  try {
    let json = JSON.parse(res.body.toString('utf8'));
    if (Array.isArray(json)) json = json[0];
    message = json.error?.message ?? message;
    status = json.error?.status ?? '';
  } catch {
    /* not JSON: keep the raw text */
  }
  const hints = {
    401: 'Check the Gemini API key.',
    403: 'The API key may lack permission for this model, or the feature is unavailable in your region.',
    404: 'Unknown model, file or interaction id.',
    429: 'Quota or rate limit reached. These models have no free tier: billing must be enabled for the key.',
  };
  const hint = /api key not valid/i.test(message) ? hints[401] : hints[res.status];
  return new GeminiError(`Gemini API ${res.status} ${status}: ${message}${hint ? ` (${hint})` : ''}`);
}

export class GeminiClient {
  constructor({ apiKey, baseUrl = 'https://generativelanguage.googleapis.com', pollMs = 5000, retryMs = 4000 }) {
    this.apiKey = apiKey;
    this.base = new URL(baseUrl);
    this.pollMs = pollMs;
    this.retryMs = retryMs;
  }

  // The key goes into a header, and only to the API host itself.
  async request(target, { method, headers = {}, body } = {}) {
    let url = new URL(target, this.base);
    for (let attempt = 0, redirects = 0; ; ) {
      const auth = url.origin === this.base.origin ? { 'x-goog-api-key': this.apiKey } : {};
      const res = await send(url, { method, headers: { ...headers, ...auth }, body });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location && (method ?? 'GET') === 'GET') {
        if (++redirects > 5) throw new GeminiError('Too many redirects');
        url = new URL(res.headers.location, url);
        continue;
      }
      // Only answers that mean "not processed" are retried. A dropped connection is
      // not, because the generation may already have been billed.
      if ((res.status === 429 || res.status === 503) && attempt < 2) {
        await sleep(this.retryMs * 2 ** attempt++);
        continue;
      }
      if (res.status < 200 || res.status >= 300) throw apiError(res);
      return res;
    }
  }

  async json(target, options) {
    const res = await this.request(target, options);
    return JSON.parse(res.body.toString('utf8'));
  }

  async interact(payload) {
    let result = await this.json('/v1beta/interactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'api-revision': API_REVISION },
      body: Buffer.from(JSON.stringify(payload)),
    });
    const deadline = Date.now() + REQUEST_TIMEOUT_MS;
    while (['queued', 'in_progress'].includes(result.status) && result.id) {
      if (Date.now() > deadline) throw new GeminiError(`Interaction ${result.id} did not finish in time`);
      await sleep(this.pollMs);
      result = await this.json(`/v1beta/interactions/${encodeURIComponent(result.id)}`, {
        headers: { 'api-revision': API_REVISION },
      });
    }
    return result;
  }

  async waitForFile(name) {
    const deadline = Date.now() + FILE_POLL_TIMEOUT_MS;
    for (;;) {
      const file = await this.json(`/v1beta/files/${name}`);
      if (file.state === 'FAILED') {
        throw new GeminiError(`Gemini could not process the file: ${file.error?.message ?? 'unknown reason'}`);
      }
      if (file.state !== 'PROCESSING') return file;
      if (Date.now() > deadline) throw new GeminiError(`File ${name} was not ready in time`);
      await sleep(this.pollMs);
    }
  }

  async upload(bytes, mimeType) {
    const start = await this.request('/upload/v1beta/files', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-upload-protocol': 'resumable',
        'x-goog-upload-command': 'start',
        'x-goog-upload-header-content-length': String(bytes.length),
        'x-goog-upload-header-content-type': mimeType,
      },
      body: Buffer.from(JSON.stringify({ file: { display_name: 'claude-upload' } })),
    });
    const uploadUrl = start.headers['x-goog-upload-url'];
    if (!uploadUrl) throw new GeminiError('Gemini returned no upload URL');
    const { file } = await this.json(uploadUrl, {
      method: 'POST',
      headers: {
        'content-length': String(bytes.length),
        'x-goog-upload-offset': '0',
        'x-goog-upload-command': 'upload, finalize',
      },
      body: bytes,
    });
    return this.waitForFile(file.name.replace(/^files\//, ''));
  }

  // A media block holds either inline base64 or the URI of a generated file.
  async mediaBytes(block) {
    if (block.data) return Buffer.from(block.data, 'base64');
    if (!block.uri) throw new GeminiError('Gemini returned a media block without data');
    const name = /(?:^|\/)files\/([a-z0-9-]+)/.exec(block.uri)?.[1];
    if (!name) return (await this.request(block.uri)).body;
    await this.waitForFile(name);
    return (await this.request(`/v1beta/files/${name}:download?alt=media`)).body;
  }
}

// Collects final media and text. "thought" steps are skipped: they hold drafts.
export function readOutput(interaction) {
  const blocks = (interaction.steps ?? [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content ?? []);
  const media = blocks.filter((b) => b.type === 'image' || b.type === 'video');
  if (!media.length) {
    for (const b of [interaction.output_image, interaction.output_video]) if (b) media.push(b);
  }
  const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n').trim();
  return { media, text };
}
