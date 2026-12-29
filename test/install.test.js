import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parse } from 'jsonc-parser';
import { parse as parseYaml } from 'yaml';

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini install ü '));
  const env = { ...process.env, HOME: home, USERPROFILE: home, GEMINI_API_KEY: 'k-1', HERMES_HOME: path.join(home, '.hermes') };
  for (const k of ['CODEX_HOME', 'XDG_CONFIG_HOME']) delete env[k];
  const file = (p) => path.join(home, p);
  return {
    file,
    env,
    read: (p) => fs.readFileSync(file(p), 'utf8'),
    write: (p, text) => { fs.mkdirSync(path.dirname(file(p)), { recursive: true }); fs.writeFileSync(file(p), text); },
    run: (...args) => spawnSync(process.execPath, ['dist/install.cjs', ...args], { env, encoding: 'utf8' }),
  };
}
const FILES = {
  codex: '.codex/config.toml', antigravity: '.gemini/config/mcp_config.json',
  hermes: '.hermes/config.yaml', opencode: '.config/opencode/opencode.jsonc',
};

test('keeps existing settings and comments, is repeatable, and uninstalls cleanly', () => {
  const s = sandbox();
  s.write(FILES.codex, '# mein Kommentar\nmodel = "x"\n\n[mcp_servers.gemini-media]\ncommand = "alt"\n\n[mcp_servers.gemini-media.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "foo"\n');
  s.write(FILES.antigravity, '');
  s.write(FILES.hermes, '# Kommentar\nmodel: abc\nmcp_servers:\n  other:\n    command: foo # bleibt\n');
  s.write(FILES.opencode, '{\n  // Kommentar\n  "model": "abc",\n  "mcp": { "other": { "type": "local", "command": ["foo"] }, },\n}\n');
  let r = s.run('all');
  assert.equal(r.status, 0, r.stderr);
  const server = s.file('.gemini-media/server.cjs');
  const codex = s.read(FILES.codex);
  assert.match(codex, /# mein Kommentar\nmodel = "x"/);
  assert.match(codex, /\[mcp_servers\.other\]\ncommand = "foo"/);
  assert.ok(!codex.includes('"alt"') && !codex.includes('gemini-media.env'));
  assert.ok(codex.includes(`args = [${JSON.stringify(server)}]`));
  assert.deepEqual(JSON.parse(s.read(FILES.antigravity)).mcpServers['gemini-media'], { command: process.execPath, args: [server] });
  assert.match(s.read(FILES.hermes), /# Kommentar[\s\S]*# bleibt/);
  assert.deepEqual(Object.keys(parseYaml(s.read(FILES.hermes)).mcp_servers), ['other', 'gemini-media']);
  assert.match(s.read(FILES.opencode), /\/\/ Kommentar/);
  assert.deepEqual(parse(s.read(FILES.opencode)).mcp['gemini-media'].command, [process.execPath, server]);

  for (const f of Object.values(FILES)) assert.ok(!s.read(f).includes('k-1'), 'key must only be stored once');
  assert.equal(JSON.parse(s.read('.gemini-media/config.json')).GEMINI_API_KEY, 'k-1');
  if (process.platform !== 'win32') assert.equal(fs.statSync(s.file('.gemini-media/config.json')).mode & 0o777, 0o600);

  const snapshot = Object.values(FILES).map(s.read);
  delete s.env.GEMINI_API_KEY; // the stored key is reused
  r = s.run('all');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.values(FILES).map(s.read), snapshot);

  assert.equal(s.run('all', '--uninstall').status, 0);
  for (const f of Object.values(FILES)) assert.ok(!s.read(f).includes('gemini-media'), f);
  assert.match(s.read(FILES.codex), /mcp_servers\.other/);
});

test('leaves broken files alone and reports it', () => {
  const s = sandbox();
  s.write(FILES.antigravity, '{ "mcpServers": { ');
  s.write(FILES.hermes, 'a: [1\nb: }');
  const r = s.run('antigravity', 'hermes', 'codex');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Antigravity: NICHT geändert[\s\S]*Hermes: NICHT geändert/);
  assert.equal(s.read(FILES.antigravity), '{ "mcpServers": { ');
  assert.match(s.read(FILES.codex), /gemini-media/);
});

test('unknown program and missing key fail without writing', () => {
  const s = sandbox();
  assert.equal(s.run('cursor').status, 1);
  delete s.env.GEMINI_API_KEY;
  const r = s.run('codex');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Kein API-Schlüssel/);
  assert.ok(!fs.existsSync(s.file(FILES.codex)));
});
