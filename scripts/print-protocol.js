#!/usr/bin/env node
// Prints what the language model is told about the puppet, generated from the
// same tables the validator uses (core/puppet-spec.js). Handy when building
// fine-tuning data or a server-side chat template.
//
//   node scripts/print-protocol.js              # the `perform` tool definition (OpenAI function format)
//   node scripts/print-protocol.js --prompt     # system-prompt section for native tool calls
//   node scripts/print-protocol.js --inline     # system-prompt section for inline JSON replies
//   node scripts/print-protocol.js --channels   # every joint channel with range, unit and meaning
//   node scripts/print-protocol.js --examples   # example beats (one JSON object per line)
//   node scripts/print-protocol.js --acts       # what he can do on the desktop: the verbs of "act" and their parameters
//
// Add --desktop to the first, second, third or fifth form for what the model is told while
// Cornelius is out on the desktop (the `act` parameter, the prompt section on it, desktop examples).
import { buildToolDefinition, buildProtocolPrompt, PROTOCOL_EXAMPLES, DESKTOP_PROTOCOL_EXAMPLES } from '../core/tool-spec.js';
import { CHANNELS, REACH_TARGET_IDS, EXPRESSIONS, EASES } from '../core/puppet-spec.js';
import { ACTS, ACT_ALIASES, ACT_LIMITS, PLACES, SEATS } from '../core/desktop-spec.js';
import { DEMO_SCENES } from '../core/demo-script.js';
import { DESKTOP_SCENES } from '../core/desktop-demo.js';

const args = new Set(process.argv.slice(2));
const desktop = args.has('--desktop');
if (args.has('--prompt')) console.log(buildProtocolPrompt('native', { desktop }));
else if (args.has('--inline')) console.log(buildProtocolPrompt('inline', { desktop }));
else if (args.has('--acts')) {
  for (const [verb, act] of Object.entries(ACTS)) {
    const aliases = Object.entries(ACT_ALIASES).filter(([, target]) => target === verb).map(([alias]) => alias);
    console.log(`${verb.padEnd(7)} ${act.about.padEnd(52)} ${act.params.length ? act.params.join(', ') : '-'}${aliases.length ? `\n${' '.repeat(8)}also understood: ${aliases.join(', ')}` : ''}`);
  }
  console.log(`\nplaces on the floor ("to"): ${Object.keys(PLACES).join(', ')}, a fraction of the width (0..1) or a pixel x`);
  console.log(`seats on a window ("at"): ${Object.keys(SEATS).filter((name) => !['centre', 'middle'].includes(name)).join(', ')}`);
  console.log(`limits: ${ACT_LIMITS.perBeat} acts per beat, ${ACT_LIMITS.queue} waiting, by +/-${ACT_LIMITS.by} px, speed ${ACT_LIMITS.speed.join('..')}, ${ACT_LIMITS.seconds} s per act`);
} else if (args.has('--channels')) {
  for (const channel of CHANNELS) console.log(`${channel.id.padEnd(20)} ${String(channel.min).padStart(6)} .. ${String(channel.max).padEnd(5)} ${channel.unit.padEnd(7)} ${channel.about}`);
  console.log(`\nreach targets: ${REACH_TARGET_IDS.join(', ')}`);
  console.log(`faces: ${EXPRESSIONS.join(', ')}`);
  console.log(`eases: ${EASES.join(', ')}`);
} else if (args.has('--examples')) {
  for (const example of desktop ? DESKTOP_PROTOCOL_EXAMPLES : PROTOCOL_EXAMPLES) console.log(JSON.stringify(example));
  for (const scene of desktop ? DESKTOP_SCENES : DEMO_SCENES) for (const beat of scene.reply.beats) console.log(JSON.stringify(beat));
} else console.log(JSON.stringify(buildToolDefinition({ desktop }), null, 2));
