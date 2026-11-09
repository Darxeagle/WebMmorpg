// The step both registry queries (`palette`, `decor`) start with: read the PUBLIC registry, and turn a problem with its file into the query's own
// diagnostic (QRY-005 / QRY-006) instead of a crash. Anything that is not the registry's own error is a bug and passes through.

import { AgentError } from '../kernel/errors.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import './codes.js';

/**
 * @template R
 * @param {() => R} read resolves the registry (it throws the registry's error when the file is missing, unreadable or invalid)
 * @param {{ ErrorClass: Function, code: string, fileName: string, hint: string }} onProblem
 *   the registry's error class, the QRY code to raise, the file name the diagnostic points at and the hint that says where the toolkit looks
 * @returns {R}
 * @throws {AgentError} `code` when the registry cannot be read
 */
export function readQueryRegistry(read, { ErrorClass, code, fileName, hint }) {
  try {
    return read();
  } catch (err) {
    if (!(err instanceof ErrorClass)) throw err;
    throw new AgentError(code, asciiSafe(err.message), { where: { kind: 'file', name: fileName }, hint });
  }
}
