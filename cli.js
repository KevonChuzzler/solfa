#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { convert, createLogger } from './src/index.js';

const args = process.argv.slice(2);
if (!args.length || args.includes('-h')) {
  console.log('Usage: node cli.js <input.txt> [-o output.musicxml] [-v|--verbose] [--log file.log]');
  process.exit(args.length ? 0 : 1);
}
const input = args[0];
const oi = args.indexOf('-o');
const output = oi >= 0 ? args[oi + 1] : input.replace(/\.[^.]*$/, '') + '.musicxml';
const li = args.indexOf('--log');
const logger = createLogger({ level: args.includes('-v') || args.includes('--verbose') ? 'debug' : 'info' });
logger.audit('cli run', { input, output, user: process.env.USERNAME || process.env.USER });
let code = 0;
try {
  const { xml, warnings } = convert(readFileSync(input, 'utf8'), { logger });
  writeFileSync(output, xml);
  logger.audit('wrote file', { output, bytes: xml.length });
  for (const w of warnings) console.error('warning:', w);
  console.log(`Wrote ${output}`);
} catch (e) {
  logger.error('cli', e.message, { stack: e.stack });
  console.error('error:', e.message);
  code = 1;
}
if (li >= 0) writeFileSync(args[li + 1], logger.toText() + '\n');
process.exit(code);
