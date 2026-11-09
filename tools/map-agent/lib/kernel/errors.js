/**
 * The one error type the toolkit throws for anything that is the agent's/user's problem (bad input, missing
 * map, refused publish ...) as opposed to a bug. The command runner turns it into an error Diagnostic and an
 * `ok: false` envelope; anything else thrown is reported as CLI-006 (internal error).
 *
 * `code` must be a registered diagnostic code (see diagnostics.js).
 */
export class AgentError extends Error {
  /**
   * @param {string} code diagnostic code, e.g. 'DOC-001'
   * @param {string} message ASCII-only, one line
   * @param {{ where?: import('./diagnostics.js').Where, hint?: string, details?: unknown, diagnostics?: import('./diagnostics.js').Diagnostic[] }} [extra]
   *   `diagnostics`: additional diagnostics to report next to this one (e.g. the full list of publish guard
   *   violations when several fired at once).
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
    this.where = extra.where;
    this.hint = extra.hint;
    this.details = extra.details;
    this.diagnostics = extra.diagnostics;
  }
}
