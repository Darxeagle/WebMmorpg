#!/usr/bin/env node
// CLI entry: node tools/map-agent/bin/map-agent.mjs <command> [arguments] [--flags]
// Prints ONE JSON envelope on stdout (ASCII only), logs on stderr, exit code 0 = ok / 1 = failed.
// All logic lives in lib/cli/run.js so tests call it in-process; this file only wires it to the process.

import { runCli } from '../lib/cli/run.js';

const { exitCode, text } = await runCli(process.argv.slice(2));
process.stdout.write(`${text}\n`);
process.exitCode = exitCode;
