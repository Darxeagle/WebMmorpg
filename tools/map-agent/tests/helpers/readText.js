// Reads a text file (a README, a doc) the way the README-driven tests want it: UTF-8 with LF line ends. A checkout with core.autocrlf=true holds the
// markdown files as CRLF, and a fenced ```json block is then no longer matched by the "\n" based extractors, so every reader goes through here.

import fs from 'node:fs';

/** @param {string} file absolute path @returns {string} */
export function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}
