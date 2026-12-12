// Sends an nginx/Apache combined-format access log to an Agent Analytics server.
// Usage: npm run import-log -- <file> --key <site key> [--url http://localhost:8787]
import fs from 'node:fs';
import readline from 'node:readline';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const key = opt('--key', process.env.AA_SITE_KEY);
const url = (opt('--url', process.env.AA_URL || 'http://localhost:8787')).replace(/\/$/, '');

if (!file || !key) {
  console.error('Usage: npm run import-log -- <access.log> --key <site key> [--url http://localhost:8787]');
  process.exit(1);
}

const CHUNK = 5000;
let buffer = [];
let accepted = 0;
let skipped = 0;

async function send() {
  if (!buffer.length) return;
  const body = buffer.join('\n');
  buffer = [];
  const res = await fetch(`${url}/api/import`, { method: 'POST', headers: { 'x-aa-key': key, 'content-type': 'text/plain' }, body });
  if (!res.ok) throw new Error(`server answered ${res.status}: ${await res.text()}`);
  const r = await res.json();
  accepted += r.accepted;
  skipped += r.skipped;
  process.stdout.write(`\rimported ${accepted} requests, skipped ${skipped} lines`);
}

const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
for await (const line of rl) {
  buffer.push(line);
  if (buffer.length >= CHUNK) await send();
}
await send();
process.stdout.write('\n');
