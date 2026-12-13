export async function fetchText(url, tries = 4) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error(r.status + ' ' + url); return await r.text(); }
    catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 400 * (i + 1))); }
  }
}
// 主執行緒這一側的 Arduino Uno：開 Worker 跑真韌體，USB 序列埠（/dev/ttyACM0）接到樹莓派
export class ArduinoUno {
  constructor(pi) {
    this.pi = pi; this.state = { running: false, baud: 0, txBytes: 0, simSeconds: 0, speed: 0, d13: false, d13Blinks: 0, lines: [] };
    this.listeners = new Set(); this._line = '';
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  async boot(hexUrl) {
    this.hex = await fetchText(hexUrl);
    this._spawn();
    // 看門狗：開機 6 秒內沒動靜（例如網路不穩，模擬器的程式沒下載完整）就重開，最多 3 次
    this._tries = 0;
    this._watch = setInterval(() => {
      if (this.state.txBytes > 0 || !this.state.running && this._userStopped) return;
      if (performance.now() - this._spawnAt > 6000 && this._tries < 3) { this._tries++; this._spawn(); }
    }, 1500);
  }
  _spawn() {
    if (this.worker) this.worker.terminate();
    this.state.error = null; this._spawnAt = performance.now();
    this.worker = new Worker(new URL('./arduino-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => this._msg(e.data);
    this.worker.onerror = (e) => { this.state.error = e.message || '模擬器載入失敗'; this._emit(); };
    this.worker.postMessage({ type: 'load', hex: this.hex });
  }
  _msg(m) {
    if (m.type === 'loaded') { if (!this._userStopped) this.start(); return; }
    if (m.type !== 'tick') return;
    Object.assign(this.state, { baud: m.baud, txBytes: m.txBytes, simSeconds: m.simSeconds, speed: m.speed, d13: m.d13, d13Blinks: m.d13Blinks });
    if (m.bytes) {
      this.pi.serialReceive('/dev/ttyACM0', m.bytes, m.baud);
      for (const b of m.bytes) {
        if (b === 10) { this.state.lines.push(this._line); if (this.state.lines.length > 40) this.state.lines.shift(); this._line = ''; }
        else if (b !== 13) this._line += String.fromCharCode(b);
      }
    }
    this._emit();
  }
  _emit() { for (const fn of this.listeners) fn(this.state); }
  start() { this._userStopped = false; this.state.running = true; this.worker && this.worker.postMessage({ type: 'start' }); this._emit(); }
  stop() { this._userStopped = true; this.state.running = false; this.worker && this.worker.postMessage({ type: 'stop' }); this._emit(); }
  setA0(volts) { this.worker && this.worker.postMessage({ type: 'a0', v: volts }); }
}
