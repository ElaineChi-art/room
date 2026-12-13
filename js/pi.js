// 虛擬樹莓派 4B：GPIO 腳位＋迷你 Node-RED 執行環境
// 跟本機實驗台（vpi/）同一個想法：程式不改，只換掉「硬體那一層」。
// 這裡直接讀 flows/pi-gateway.json（標準 Node-RED 匯出格式，可以貼回真的 Node-RED），
// 依節點類型執行；function 節點裡的 JavaScript 原封不動地跑。

// 實體腳位 → BCM（同 node-red-node-pi-gpio）
const PIN2BCM = { 3: 2, 5: 3, 7: 4, 8: 14, 10: 15, 11: 17, 12: 18, 13: 27, 15: 22, 16: 23, 18: 24, 19: 10, 21: 9, 22: 25, 23: 11, 24: 8, 26: 7, 29: 5, 31: 6, 32: 12, 33: 13, 35: 19, 36: 16, 37: 26, 38: 20, 40: 21 };

export class RaspberryPi {
  constructor(broker) {
    this.broker = broker;
    this.gpio = {};                 // bcm -> {mode, value, duty, freq, pull, inV, owner}
    this.serialPorts = {};          // 名稱 -> {baud, listeners:Set, rx, tx}
    this.nodes = [];                // 執行中的節點
    this.listeners = new Set();
    this.timers = [];
    this.debug = [];
    this.running = false;
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit() { for (const fn of this.listeners) fn(this); }
  pin(bcm) {
    if (!this.gpio[bcm]) this.gpio[bcm] = { mode: null, value: 0, duty: 0, freq: 0, pull: 'none', inV: null, owner: '' };
    return this.gpio[bcm];
  }
  // 外界（感測器）在輸入腳加電壓：3.3V 邏輯，≥2.0V＝1、≤0.8V＝0
  setInputVoltage(bcm, volts) {
    const p = this.pin(bcm);
    const old = this.readInput(bcm);
    p.inV = volts;
    if (volts >= 2.0) p.value = 1; else if (volts <= 0.8) p.value = 0;
    if (p.mode === 'in' && this.readInput(bcm) !== old) for (const fn of p.watchers || []) fn(p.value);
    this._emit();
  }
  readInput(bcm) {
    const p = this.pin(bcm);
    if (p.inV === null) return p.pull === 'up' ? 1 : 0;
    return p.value;
  }
  // 序列埠（USB /dev/ttyACM0 接 Arduino）
  serial(name) {
    if (!this.serialPorts[name]) this.serialPorts[name] = { baud: 0, listeners: new Set(), rx: 0, tx: 0, open: false };
    return this.serialPorts[name];
  }
  serialReceive(name, bytes, baud) {                       // 外部裝置送進來的位元組
    const sp = this.serial(name); sp.rx += bytes.length;
    let data = bytes;
    if (sp.open && sp.baud && baud && Math.abs(baud - sp.baud) / sp.baud > 0.05) {
      data = Uint8Array.from(bytes, b => (b * 37 + 0x80) & 0xff);   // 鮑率不合 → 亂碼（真的 UART 也會這樣）
    }
    for (const fn of sp.listeners) fn(data);
  }

  // ------------------------------------------------------------ Node-RED 迷你執行環境
  async loadFlow(url) {
    let flow;
    for (let i = 0; ; i++) {
      try { const r = await fetch(url); if (!r.ok) throw new Error(r.status); flow = await r.json(); break; }
      catch (e) { if (i >= 3) throw e; await new Promise(r => setTimeout(r, 400 * (i + 1))); }
    }
    this.flow = flow;
    this.start();
  }
  start() {
    if (this.running) return;
    this.running = true;
    const flow = this.flow;
    const byId = Object.fromEntries(flow.map(n => [n.id, n]));
    const live = {};
    const self = this;
    const send = (node, out) => {
      const outs = Array.isArray(out) ? out : [out];
      (node.def.wires || []).forEach((targets, i) => {
        const m = outs[i];
        if (m === null || m === undefined) return;
        for (const t of targets) if (live[t]) setTimeout(() => live[t].input(clone(m)), 0);
      });
    };
    const mk = (def) => {
      const node = { def, id: def.id, type: def.type, name: def.name || '', status: null, input: () => {}, close: () => {} };
      node.setStatus = (s) => { node.status = s; this._emit(); };
      node.warn = (t) => this._debug(node, 'warn', t);
      node.error = (t) => this._debug(node, 'error', t);
      return node;
    };
    // 先處理設定節點（broker、序列埠）
    const configs = {};
    for (const def of flow) {
      if (def.type === 'mqtt-broker') {
        configs[def.id] = { def, client: null, users: [], subs: [] };
      } else if (def.type === 'serial-port') {
        configs[def.id] = { def };
      }
    }
    // 一般節點
    for (const def of flow) {
      if (!def.z || ['tab', 'mqtt-broker', 'serial-port'].includes(def.type)) continue;
      const node = mk(def);
      live[def.id] = node;
      switch (def.type) {
        case 'aedes broker':                                // 書 4.4：自己架 broker
          this.broker.start(Number(def.mqtt_port) || 1883);
          node.setStatus({ fill: 'green', text: `埠 ${this.broker.port}` });
          break;
        case 'rpi-gpio in': {
          const bcm = def.bcm === true || def.bcm === 'true' ? Number(def.pin) : PIN2BCM[Number(def.pin)];
          const p = this.pin(bcm);
          p.mode = 'in'; p.pull = def.intype || 'none'; p.owner = 'node-red'; p.watchers = p.watchers || [];
          const deb = Number(def.debounce || 25);
          let last = this.readInput(bcm), timer = null;
          node.setStatus({ fill: 'green', text: String(last) });
          if (def.read === true || def.read === 'true') setTimeout(() => send(node, { topic: 'pi/' + def.pin, payload: last }), 50);
          p.watchers.push(() => {                           // 去彈跳：狀態維持 debounce 毫秒才算數
            clearTimeout(timer);
            timer = setTimeout(() => {
              const v = this.readInput(bcm);
              if (v !== last) { last = v; node.setStatus({ fill: 'green', text: String(v) }); send(node, { topic: 'pi/' + def.pin, payload: v }); }
            }, deb);
          });
          break;
        }
        case 'rpi-gpio out': {
          const bcm = def.bcm === true || def.bcm === 'true' ? Number(def.pin) : PIN2BCM[Number(def.pin)];
          const p = this.pin(bcm);
          p.owner = 'node-red';
          if (def.out === 'pwm') { p.mode = 'pwm'; p.duty = 0; p.freq = Number(def.freq || 100); p.value = 0; }
          else { p.mode = 'out'; if (def.set === true || def.set === 'true') p.value = Number(def.level || 0); }
          node.input = (msg) => {
            let v = msg.payload; if (v === true || v === 'true') v = 1; if (v === false || v === 'false') v = 0; v = Number(v);
            if (def.out === 'pwm') {
              if (isNaN(v) || v < 0 || v > 100) return node.warn('Invalid input: ' + msg.payload);
              p.duty = v; p.value = v > 0 ? 1 : 0; node.setStatus({ fill: 'green', text: v + '%' });
            } else {
              if (v !== 0 && v !== 1) return node.warn('Invalid input: ' + msg.payload);
              p.value = v; node.setStatus({ fill: 'green', text: String(v) });
            }
            this._emit();
          };
          break;
        }
        case 'function': {
          let fn;
          try {
            fn = new Function('msg', 'node', 'context', 'flow', 'global', 'env', 'RED', def.func);
          } catch (e) { node.error('function 語法錯誤：' + e.message); break; }
          const ctx = {}; const store = (o) => ({ get: k => o[k], set: (k, v) => { o[k] = v; } });
          node.input = (msg) => {
            try {
              const out = fn(msg, { warn: node.warn, error: node.error, status: node.setStatus, send: m => send(node, m) }, store(ctx), store({}), store({}), { get: () => undefined }, {});
              if (out !== undefined && out !== null) send(node, out);
            } catch (e) { node.error(e.message); }
          };
          break;
        }
        case 'mqtt out': {
          const cfg = configs[def.broker]; cfg.users.push(node);
          node.input = (msg) => {
            if (!cfg.client || !cfg.client.connected) return;
            const topic = def.topic || msg.topic;
            const p = typeof msg.payload === 'object' ? JSON.stringify(msg.payload) : String(msg.payload);
            cfg.client.publish(topic, p, { qos: Number(def.qos || 0), retain: def.retain === true || def.retain === 'true' });
          };
          break;
        }
        case 'mqtt in': {
          const cfg = configs[def.broker]; cfg.users.push(node);
          cfg.subs.push({ filter: def.topic, qos: Number(def.qos || 0), node });
          break;
        }
        case 'serial in': {
          const cfg = configs[def.serial].def;
          const sp = this.serial(cfg.serialport); sp.baud = Number(cfg.serialbaud || 57600); sp.open = true;
          const sep = cfg.newline === '\\n' ? 10 : cfg.newline === '\\r' ? 13 : 10;
          let buf = [];
          sp.listeners.add((bytes) => {
            for (const b of bytes) {
              buf.push(b);
              if (b === sep) {
                const text = new TextDecoder('latin1').decode(Uint8Array.from(buf)); buf = [];
                send(node, { payload: text, port: cfg.serialport });
              }
            }
          });
          node.setStatus({ fill: 'green', text: '已連線' });
          break;
        }
        case 'inject': {
          const fire = () => send(node, { topic: def.topic || '', payload: def.payloadType === 'date' ? Date.now() : def.payload });
          if (def.once) this.timers.push(setTimeout(fire, Number(def.onceDelay || 0.1) * 1000));
          if (Number(def.repeat)) this.timers.push(setInterval(fire, Number(def.repeat) * 1000));
          break;
        }
        default:
          node.warn('這個迷你執行環境不支援節點類型：' + def.type);
      }
    }
    // broker 啟動後，mqtt 設定節點去連線（含 birth / will）
    setTimeout(() => {
      for (const cfg of Object.values(configs)) {
        if (cfg.def.type !== 'mqtt-broker') continue;
        const d = cfg.def;
        const connect = () => {
          try {
            cfg.client = this.broker.connect(d.clientid || 'node-red', { will: d.willTopic ? { topic: d.willTopic, payload: d.willPayload, qos: Number(d.willQos || 0), retain: d.willRetain === 'true' } : null });
          } catch (e) {
            for (const u of cfg.users) u.setStatus({ fill: 'red', text: '未連線' });
            this.timers.push(setTimeout(connect, 5000)); return;
          }
          cfg.client.onMessage = (topic, payload, meta) => {
            for (const s of cfg.subs) {
              if (!topicMatchLocal(s.filter, topic)) continue;
              let v = payload;
              if (s.node.def.datatype === 'auto-detect' || s.node.def.datatype === 'json') {
                if (/^-?\d+(\.\d+)?$/.test(payload)) v = Number(payload);
                else { try { v = JSON.parse(payload); } catch (e) { v = payload; } }
              }
              send(s.node, { topic, payload: v, qos: meta.qos, retain: meta.retained });
            }
          };
          for (const s of cfg.subs) cfg.client.subscribe(s.filter, s.qos);
          if (d.birthTopic) cfg.client.publish(d.birthTopic, d.birthPayload, { qos: Number(d.birthQos || 0), retain: d.birthRetain === 'true' });
          for (const u of cfg.users) u.setStatus({ fill: 'green', text: '已連線' });
        };
        connect();
      }
    }, 30);
    this.live = live;
    this._emit();
  }
  _debug(node, level, text) {
    this.debug.push({ t: Date.now(), node: node.name || node.type, level, text: String(text) });
    if (this.debug.length > 50) this.debug.shift();
    this._emit();
  }
}

function topicMatchLocal(filter, topic) {
  const f = filter.split('/'), t = topic.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}
function clone(m) { try { return structuredClone(m); } catch (e) { return JSON.parse(JSON.stringify(m)); } }
