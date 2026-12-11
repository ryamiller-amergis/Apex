import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');

const VALID_CHANNELS = new Set(['dev', 'staging', 'prod']);
const requested = process.argv[2] ?? 'dev';

if (!VALID_CHANNELS.has(requested)) {
  console.error(`Invalid channel "${requested}". Expected one of: dev, staging, prod.`);
  process.exit(1);
}

execSync('npx tsc -p tsconfig.json', {
  cwd: desktopRoot,
  stdio: 'inherit',
});

const builtChannelPath = path.join(desktopRoot, 'dist', 'main', 'channel.js');
const raw = fs.readFileSync(builtChannelPath, 'utf8');
const token = "'__APEX_CHANNEL__'";

if (!raw.includes(token)) {
  console.error(`Expected build-time placeholder ${token} in ${builtChannelPath}.`);
  process.exit(1);
}

const stamped = raw.replaceAll(token, `'${requested}'`);
fs.writeFileSync(builtChannelPath, stamped, 'utf8');

console.log(`[desktop] Built channel "${requested}" -> dist/`);
