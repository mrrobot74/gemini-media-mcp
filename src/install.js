// Registers the MCP server in Codex, Antigravity, Hermes and OpenCode.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyEdits, modify, parse as parseJsonc } from 'jsonc-parser';
import { isMap, parseDocument } from 'yaml';

const NAME = 'gemini-media';
const HOME = os.homedir();
const APP_DIR = path.join(HOME, '.gemini-media');
const SERVER = path.join(APP_DIR, 'server.cjs');
const CONFIG = path.join(APP_DIR, 'config.json');
// Absolute path: desktop apps often start without the PATH of the user's shell.
const NODE = process.execPath;

function setJson(text, keys, value) {
  const source = text.trim() ? text : '{}\n';
  const errors = [];
  const root = parseJsonc(source, errors, { allowTrailingComma: true });
  if (errors.length || typeof root !== 'object' || root === null || Array.isArray(root)) {
    throw new Error('Die Datei enthält kein gültiges JSON');
  }
  if (value === undefined && !root[keys[0]]?.[keys[1]]) return text;
  return applyEdits(source, modify(source, keys, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
}

function setYaml(text, keys, value) {
  const doc = parseDocument(text);
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) throw new Error('Die Datei enthält kein gültiges YAML');
  if (value === undefined) {
    if (!doc.hasIn(keys)) return text;
    doc.deleteIn(keys);
  } else {
    if (doc.get(keys[0]) == null) doc.set(keys[0], doc.createNode({}));
    doc.setIn(keys, doc.createNode(value));
  }
  return doc.toString({ lineWidth: 0 });
}

// Works on whole tables, so the rest of the file stays untouched.
function setToml(text, value) {
  const own = /^\s*\[\s*mcp_servers\s*\.\s*(?:"gemini-media"|'gemini-media'|gemini-media)\s*(?:\.[^\]]*)?\]/;
  let skipping = false;
  const kept = text.split('\n').filter((line) => {
    if (/^\s*\[/.test(line)) skipping = own.test(line);
    return !skipping;
  });
  const rest = kept.join('\n');
  if (value === undefined) return rest === text ? text : rest;
  const q = JSON.stringify; // JSON strings are valid TOML basic strings
  const block = `[mcp_servers.${NAME}]\ncommand = ${q(value.command)}\nargs = [${value.args.map(q).join(', ')}]\ntool_timeout_sec = 120\n`;
  return `${rest.trimEnd()}${rest.trim() ? '\n\n' : ''}${block}`;
}

const stdio = { command: NODE, args: [SERVER] };

const TARGETS = {
  codex: {
    title: 'Codex',
    file: () => path.join(process.env.CODEX_HOME || path.join(HOME, '.codex'), 'config.toml'),
    edit: (text, on) => setToml(text, on ? stdio : undefined),
  },
  antigravity: {
    title: 'Antigravity',
    file: () => path.join(HOME, '.gemini', 'config', 'mcp_config.json'),
    edit: (text, on) => setJson(text, ['mcpServers', NAME], on ? stdio : undefined),
  },
  hermes: {
    title: 'Hermes',
    file: () => path.join(
      process.env.HERMES_HOME ||
        (process.platform === 'win32'
          ? path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'hermes')
          : path.join(HOME, '.hermes')),
      'config.yaml',
    ),
    edit: (text, on) => setYaml(text, ['mcp_servers', NAME], on ? { ...stdio, timeout: 120 } : undefined),
  },
  opencode: {
    title: 'OpenCode',
    file: () => {
      const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'opencode');
      const names = ['opencode.jsonc', 'opencode.json'];
      return path.join(dir, names.find((n) => fs.existsSync(path.join(dir, n))) ?? 'opencode.json');
    },
    edit: (text, on) => setJson(text, ['mcp', NAME], on
      ? { type: 'local', command: [NODE, SERVER], enabled: true, timeout: 60000 }
      : undefined),
  },
};

function apply(target, on) {
  const file = target.file();
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!on && !before) return `${target.title}: war nicht eingerichtet`;
  const after = target.edit(before, on);
  if (after === before) return `${target.title}: ${on ? 'bereits aktuell' : 'war nicht eingerichtet'}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before && !fs.existsSync(`${file}.vor-${NAME}`)) fs.copyFileSync(file, `${file}.vor-${NAME}`);
  fs.writeFileSync(file, after);
  return `${target.title}: ${on ? 'eingerichtet' : 'entfernt'} (${file})`;
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  } catch {
    return {};
  }
}

// Reads the key without showing it on screen.
function askKey() {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) {
      reject(new Error('Kein API-Schlüssel: im Terminal starten oder GEMINI_API_KEY setzen'));
      return;
    }
    stdout.write('Gemini API-Schlüssel (Eingabe bleibt unsichtbar): ');
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    let key = '';
    const finish = (fn, value) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeAllListeners('data');
      stdout.write('\n');
      fn(value);
    };
    stdin.on('data', (chunk) => {
      for (const ch of chunk.replace(/\u001b\[20[01]~/g, '')) {
        if (ch === '\r' || ch === '\n') return finish(resolve, key.trim());
        if (ch === '\u0003') return finish(reject, new Error('Abgebrochen'));
        if (ch === '\u007f' || ch === '\b') key = key.slice(0, -1);
        else if (ch >= ' ') key += ch;
      }
    });
  });
}

const HELP = `Aufruf: node dist/install.cjs <programm ...> [--key] [--uninstall]

Programme: ${Object.keys(TARGETS).join(', ')} oder all
--key        API-Schlüssel neu eingeben
--uninstall  Eintrag wieder entfernen`;

async function main() {
  const args = process.argv.slice(2);
  const flags = args.filter((a) => a.startsWith('-'));
  let names = args.filter((a) => !a.startsWith('-'));
  const wrong = [
    ...names.filter((n) => n !== 'all' && !Object.hasOwn(TARGETS, n)),
    ...flags.filter((f) => !['--key', '--uninstall'].includes(f)),
  ];
  if (!names.length || wrong.length) {
    if (wrong.length) console.error(`Unbekannt: ${wrong.join(', ')}\n`);
    console.log(HELP);
    process.exitCode = 1;
    return;
  }
  if (names.includes('all')) names = Object.keys(TARGETS);
  const on = !flags.includes('--uninstall');

  if (on) {
    const config = readConfig();
    const key = process.env.GEMINI_API_KEY?.trim()
      || (!flags.includes('--key') && config.GEMINI_API_KEY)
      || (await askKey());
    if (!key) throw new Error('Kein API-Schlüssel eingegeben');
    fs.mkdirSync(APP_DIR, { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(path.dirname(process.argv[1]), 'server', 'index.cjs'), SERVER);
    fs.writeFileSync(CONFIG, `${JSON.stringify({ ...config, GEMINI_API_KEY: key }, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(CONFIG, 0o600);
  }
  for (const name of new Set(names)) {
    try {
      console.log(apply(TARGETS[name], on));
    } catch (e) {
      console.error(`${TARGETS[name].title}: NICHT geändert. ${e.message} (${TARGETS[name].file()})`);
      process.exitCode = 1;
    }
  }
  console.log(on
    ? '\nFertig. Bitte die Programme neu starten.'
    : `\nServer und Schlüssel liegen weiter in ${APP_DIR}. Den Ordner löschen, wenn kein Programm sie mehr braucht.`);
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
