const { spawn } = require("child_process");
const readline = require("readline");

// One persistent powershell.exe running scripts/screen-worker.ps1.
// Requests are answered in order; keep slow OCR and fast probes on separate workers.
class ScreenWorker {
  constructor(scriptPath, { name = "screen", startTimeoutMs = 20000 } = {}) {
    this.scriptPath = scriptPath;
    this.name = name;
    this.startTimeoutMs = startTimeoutMs;
    this.child = null;
    this.ready = null;
    this.pending = new Map();
    this.nextId = 1;
    this.stopped = false;
    this.failedAt = 0;
  }

  start() {
    if (this.ready) return this.ready;
    this.stopped = false;
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", this.scriptPath],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
    );
    this.child = child;
    child.stderr.on("data", () => {});
    child.stdin.on("error", () => {});
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`${this.name} worker did not start`));
        this.kill();
      }, this.startTimeoutMs);
      this.pending.set(0, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
    this.ready.catch(() => {});
    readline.createInterface({ input: child.stdout }).on("line", (line) => this.onLine(line));
    child.on("exit", () => this.onExit(child));
    child.on("error", () => this.onExit(child));
    return this.ready;
  }

  onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line.replace(/^\uFEFF/, ""));
    } catch {
      return;
    }
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || "worker error"));
  }

  onExit(child) {
    if (this.child !== child) return;
    this.child = null;
    this.ready = null;
    this.failedAt = Date.now();
    for (const entry of this.pending.values()) entry.reject(new Error(`${this.name} worker exited`));
    this.pending.clear();
  }

  async request(op, payload = {}, timeoutMs = 5000) {
    if (this.stopped) throw new Error(`${this.name} worker stopped`);
    if (!this.child && Date.now() - this.failedAt < 2000) throw new Error(`${this.name} worker restarting`);
    await this.start();
    const child = this.child;
    if (!child) throw new Error(`${this.name} worker not running`);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.name} ${op} timed out`));
        // A stuck worker would block every later request, so replace it.
        this.kill();
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      child.stdin.write(`${JSON.stringify({ id, op, ...payload })}\n`);
    });
  }

  kill() {
    const child = this.child;
    if (!child) return;
    this.onExit(child);
    try {
      child.kill();
    } catch {
      // already gone
    }
  }

  stop() {
    this.stopped = true;
    this.kill();
  }
}

module.exports = { ScreenWorker };
