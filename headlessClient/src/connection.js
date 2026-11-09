import WebSocket from "ws";

/**
 * Raw WS transport — mirrors clientGodot/src/net/network_client.gd's shape (same {type, payload}
 * wire format, same ping cadence) but built on the `ws` package instead of the browser WebSocket global,
 * since this runs from a terminal, not a page.
 */
export class Connection {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.onMessage = null;
    // Called as onClose(intentional) whenever the socket closes — lets AgentClient tell an
    // unexpected drop (network blip, server restart) apart from a deliberate close() and only
    // auto-reconnect for the former. Mirrors clientGodot/src/net/network_client.gd's
    // onCloseHandler exactly, so the headless client notices a dropped session the same way a real
    // player's browser tab does, instead of silently going on with a dead connection.
    this.onClose = null;
    this._pingInterval = null;
    this._intentionalClose = false;
  }

  connect() {
    this._intentionalClose = false;
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.once("open", resolve);
      this.ws.once("error", reject);
      this.ws.on("message", (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === "AuthResult" && msg.success) this._startPing();
        this.onMessage?.(msg);
      });
      this.ws.on("close", () => {
        this._stopPing();
        this.onClose?.(this._intentionalClose);
      });
    });
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error("ws not open");
    this.ws.send(JSON.stringify(obj));
  }

  /** Deliberate disconnect — marks the close as intentional so onClose's caller doesn't try to
   * reconnect. Nothing in this tool logs out/switches character today, so this is unused in
   * practice, kept only for symmetry with NetworkController.disconnect(). */
  close() {
    this._intentionalClose = true;
    this._stopPing();
    try { this.ws?.close(); } catch { /* already closed */ }
  }

  _startPing() {
    if (this._pingInterval) return;
    this._pingInterval = setInterval(() => {
      try { this.send({ type: "Ping", clientTime: Date.now() }); } catch { /* socket likely closing */ }
    }, 3000);
  }

  _stopPing() {
    if (!this._pingInterval) return;
    clearInterval(this._pingInterval);
    this._pingInterval = null;
  }
}
