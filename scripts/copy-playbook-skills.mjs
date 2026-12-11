/**
 * Copies foundation skills into dist so a deploy that only ships the build output
 * still has the Agent task Skill list. The quick dev workflow on main does that.
 */
import fs from 'node:fs';
import path from 'node:path';

for (const directory of ['foundation-skills/foundation', 'agent-skills']) {
  const source = path.resolve(directory);
  const destination = path.resolve('dist', directory);
  if (!fs.statSync(source).isDirectory()) throw new Error(`Missing skill directory: ${source}`);
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
  console.log(`Copied ${directory} to ${destination}`);
}
