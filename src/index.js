import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { preview, readMedia, resolvePath, safeName, save } from './files.js';
import { GeminiClient, readOutput } from './gemini.js';
import { Jobs } from './jobs.js';

// The installer for Codex & co. stores the settings in config.json next to the server.
const stored = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[1]), 'config.json'), 'utf8'));
  } catch {
    return {};
  }
})();

// Claude Desktop leaves "${user_config.x}" in place when an optional field is empty.
const env = (name) => {
  const v = process.env[name]?.trim();
  return v && !v.startsWith('${') ? v : stored[name];
};

const API_KEY = env('GEMINI_API_KEY');
const IMAGE_MODEL = env('GEMINI_IMAGE_MODEL') ?? 'gemini-nano-banana-3';
const VIDEO_MODEL = env('GEMINI_VIDEO_MODEL') ?? 'gemini-omni-1.2-flash';
const OUTPUT_DIR = resolvePath(env('GEMINI_OUTPUT_DIR') ?? path.join(os.homedir(), 'GeminiMedia'));
const WAIT_MS = Number(env('GEMINI_WAIT_SECONDS') ?? 45) * 1000;

const client = new GeminiClient({
  apiKey: API_KEY,
  baseUrl: env('GEMINI_BASE_URL'),
  ...(env('GEMINI_POLL_MS') && { pollMs: Number(env('GEMINI_POLL_MS')), retryMs: Number(env('GEMINI_POLL_MS')) }),
});
const jobs = new Jobs();

const imageBlock = async (p) => {
  const { bytes, mimeType } = await readMedia(p, 'image');
  return { type: 'image', mime_type: mimeType, data: bytes.toString('base64') };
};

const videoBlock = async (p) => {
  const { bytes, mimeType } = await readMedia(p, 'video');
  const file = await client.upload(bytes, mimeType);
  return { type: 'video', uri: file.uri, mime_type: file.mimeType ?? mimeType };
};

async function generate(payload, name) {
  const interaction = await client.interact(payload);
  const { media, text } = readOutput(interaction);
  if (!media.length) {
    const errors = (interaction.errors ?? []).map((e) => e.message).filter(Boolean).join('; ');
    throw new Error(
      `Gemini returned no media (status: ${interaction.status ?? 'unknown'}). ` +
        (errors || text || 'The prompt may have been blocked by a safety filter; try rephrasing it.'),
    );
  }
  const files = [];
  for (const block of media) {
    const bytes = await client.mediaBytes(block);
    const saved = await save(OUTPUT_DIR, name, bytes, block.mime_type);
    files.push({ ...saved, preview: preview(bytes, saved.mimeType) });
  }
  return { files, text, interactionId: interaction.id };
}

const say = (text, isError) => ({ content: [{ type: 'text', text }], ...(isError && { isError }) });

function report(job) {
  const seconds = Math.round(((job.ended ?? Date.now()) - job.started) / 1000);
  if (job.state === 'running') {
    return say(
      `Still generating (${job.kind}, ${seconds}s so far). job_id: ${job.id}\n` +
        'Call check_job with this id to get the result. Do not start the generation again: it would be billed twice.',
    );
  }
  if (job.state === 'failed') return say(`Generation failed after ${seconds}s: ${job.error}`, true);
  const { files, text, interactionId } = job.result;
  const lines = [`Done in ${seconds}s. Saved to:`, ...files.map((f) => f.file)];
  if (interactionId) lines.push(`interaction_id: ${interactionId} (pass as previous_interaction_id to refine it)`);
  if (text) lines.push(`Model text: ${text}`);
  const content = [{ type: 'text', text: lines.join('\n') }];
  let budget = 700 * 1024; // all previews together must stay below the client's limit
  for (const { preview: p } of files) {
    if (!p || p.data.length * 1.34 > budget) continue;
    budget -= p.data.length * 1.34;
    content.push({ type: 'image', data: p.data.toString('base64'), mimeType: p.mimeType });
  }
  return { content };
}

async function runJob(kind, label, run) {
  if (!API_KEY) {
    return say('No Gemini API key configured. Set it in the extension settings, with the installer (--key), or as GEMINI_API_KEY.', true);
  }
  return report(await jobs.wait(jobs.start(kind, label, run), WAIT_MS));
}

const server = new McpServer(
  { name: 'gemini-media', version: '1.1.0' },
  {
    instructions:
      'Generates and edits images (Nano Banana 3) and videos (Gemini Omni) with the user\'s own paid Gemini API key. ' +
      `Files are saved to ${OUTPUT_DIR}. Every generation costs money: make one unless asked for more, ` +
      'and do not repeat one that is still running. To change a result, pass its interaction_id as previous_interaction_id. ' +
      'If a call returns a job_id, call check_job until it is done.',
  },
);

const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const filename = z.string().max(100).optional().describe('Short file name without extension');
const previous = z.string().optional().describe('interaction_id of an earlier result to edit or continue');

server.registerTool('generate_image', {
  title: 'Generate or edit image',
  description:
    `Create an image from text, edit an image, or combine reference images with ${IMAGE_MODEL}. ` +
    'Approximate cost per image: 1K $0.03, 2K $0.05, 4K $0.11, 8K $0.34. ' +
    'Draft in 1K, then use upscale_image. The prompt may also ask for several transparent layers in one call.',
  inputSchema: {
    prompt: z.string().min(1).describe('What to create or change'),
    reference_images: z.array(z.string()).max(14).optional()
      .describe('Absolute local paths of images to edit or use as reference (PNG, JPEG, WebP, HEIC)'),
    previous_interaction_id: previous,
    aspect_ratio: z.enum(['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1']).optional(),
    image_size: z.enum(['1K', '2K', '4K', '8K']).default('1K'),
    transparent_background: z.boolean().default(false),
    format: z.enum(['png', 'jpeg']).default('png'),
    thinking_level: z.enum(['minimal', 'medium', 'high']).optional().describe('high for complex layouts, text or layers'),
    web_search: z.boolean().default(false).describe('Look up current facts with Google Search first'),
    filename,
  },
  annotations,
}, (a) => runJob('image', a.prompt, async () => {
  if (a.transparent_background && a.format === 'jpeg') throw new Error('A transparent background needs format "png"');
  const images = await Promise.all((a.reference_images ?? []).map(imageBlock));
  return generate({
    model: IMAGE_MODEL,
    input: [...images, { type: 'text', text: a.prompt }],
    ...(a.previous_interaction_id && { previous_interaction_id: a.previous_interaction_id }),
    ...(a.thinking_level && { generation_config: { thinking_level: a.thinking_level } }),
    ...(a.web_search && { tools: [{ type: 'google_search' }] }),
    response_format: {
      type: 'image',
      mime_type: `image/${a.format}`,
      image_size: a.image_size,
      ...(a.aspect_ratio && { aspect_ratio: a.aspect_ratio }),
      ...(a.transparent_background && { background: 'transparent' }),
    },
  }, safeName(a.filename ?? a.prompt));
}));

server.registerTool('upscale_image', {
  title: 'Upscale image',
  description:
    'Raise the resolution of a local image without changing its content. ' +
    '8K needs a source that is already 2K: upscale a 1K image to 2K first. Costs about $0.05 (2K), $0.11 (4K), $0.34 (8K).',
  inputSchema: {
    image: z.string().describe('Absolute local path of the image'),
    image_size: z.enum(['2K', '4K', '8K']).default('4K'),
    filename,
  },
  annotations,
}, (a) => runJob('upscale', a.image, async () => generate({
  model: IMAGE_MODEL,
  input: [await imageBlock(a.image)], // the API rejects text in upscale requests
  generation_config: { image_config: { task: 'upscale' } },
  response_format: { type: 'image', mime_type: 'image/png', image_size: a.image_size },
}, safeName(a.filename ?? `${path.basename(a.image, path.extname(a.image))}-${a.image_size}`))));

server.registerTool('generate_video', {
  title: 'Generate or edit video',
  description:
    `Create a video with sound from text and/or images, or edit/extend one, with ${VIDEO_MODEL}. ` +
    'Costs about $0.07 per second at 720p (10 s: about $0.70); 1080p and 4k cost more, 360p less. Takes minutes, so expect a job_id. ' +
    'State in the prompt how each image is used, e.g. "first image is the first frame, second is the last frame" ' +
    '(first+last frame: at most 10 s) or "use as character reference". ' +
    'To edit or extend an earlier result, pass previous_interaction_id and say so in the prompt ' +
    '(extension: 3-10 s per turn, 30 s in total). An interaction_id of an image can be animated the same way.',
  inputSchema: {
    prompt: z.string().min(1).describe('Scene, camera, action, sound and dialogue; or the change to make'),
    images: z.array(z.string()).max(6).optional().describe('Absolute local paths of start/end frames or reference images'),
    videos: z.array(z.string()).max(3).optional().describe(
      'Absolute local paths of videos to edit, extend or use as short (~3 s) references. ' +
      'Google blocks editing and extending uploaded videos in the EEA, Switzerland and the UK; use previous_interaction_id for generated ones.'),
    previous_interaction_id: previous,
    duration_seconds: z.number().int().min(3).max(15).optional().describe('Default 10'),
    resolution: z.enum(['360p', '720p', '1080p', '4k']).default('720p').describe('360p is a cheap draft mode'),
    aspect_ratio: z.enum(['16:9', '9:16']).optional(),
    task: z.enum(['text_to_video', 'image_to_video', 'reference_to_video', 'edit', 'extend']).optional()
      .describe('Only if the prompt alone was misunderstood. Cannot be combined with previous_interaction_id.'),
    filename,
  },
  annotations,
}, (a) => runJob('video', a.prompt, async () => {
  if (a.task && a.previous_interaction_id) throw new Error('task cannot be combined with previous_interaction_id');
  const images = await Promise.all((a.images ?? []).map(imageBlock));
  const videos = await Promise.all((a.videos ?? []).map(videoBlock));
  return generate({
    model: VIDEO_MODEL,
    input: [...images, ...videos, { type: 'text', text: a.prompt }],
    ...(a.previous_interaction_id && { previous_interaction_id: a.previous_interaction_id }),
    ...(a.task && { generation_config: { video_config: { task: a.task } } }),
    response_format: {
      type: 'video',
      delivery: 'uri',
      resolution: a.resolution,
      ...(a.duration_seconds && { duration: `${a.duration_seconds}s` }),
      ...(a.aspect_ratio && { aspect_ratio: a.aspect_ratio }),
    },
  }, safeName(a.filename ?? a.prompt));
}));

server.registerTool('check_job', {
  title: 'Check generation',
  description: `Wait up to ${WAIT_MS / 1000} s for a running generation and return its result. Without job_id, lists all jobs of this session.`,
  inputSchema: { job_id: z.string().optional() },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async ({ job_id }) => {
  if (!job_id) {
    const rows = jobs.list().map((j) => `${j.id}  ${j.state}  ${j.kind}  ${j.label.slice(0, 80)}`);
    return say(rows.join('\n') || 'No jobs yet.');
  }
  const job = jobs.get(job_id);
  if (!job) return say(`Unknown job ${job_id}. Jobs are lost when the server restarts; finished files are in ${OUTPUT_DIR}.`, true);
  return report(await jobs.wait(job, WAIT_MS));
});

server.connect(new StdioServerTransport()).catch((e) => {
  console.error(e);
  process.exit(1);
});
