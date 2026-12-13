// App 的大腦（等同真產品的「中控／雲端」那一層）
// 它只用 MQTT 跟裝置溝通：訂閱感測資料、發佈控制指令；自動化規則、歷史紀錄、通知都在這裡。

const LS = { rules: 'sr.rules.v1', hist: 'sr.hist.v1', demo: 'sr.demo.v1', alerts: 'sr.alerts.v1', mode: 'sr.mode.v1', world: 'sr.world.v1', prefs: 'sr.prefs.v1' };
const MIN = 60000;
const pad = n => String(n).padStart(2, '0');
export const hhmm = ms => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v === null || v === undefined ? d : v; } catch (e) { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 空間滿了就算了 */ } };

export const MODES = { home: '在家', away: '外出', sleep: '睡眠' };

export const DEFAULT_RULES = [
  { id: 'r-hot', name: '太熱就開風扇', enabled: true, trigger: { type: 'temp', op: '>', value: 28 }, conds: [],
    actions: [{ type: 'fan', value: 70 }, { type: 'notify', level: 'info', text: '室溫 {temp}°C，已自動開風扇' }] },
  { id: 'r-cool', name: '涼下來就關風扇', enabled: true, trigger: { type: 'temp', op: '<', value: 27 }, conds: [],
    actions: [{ type: 'fan', value: 0 }] },
  { id: 'r-dark', name: '有人又太暗就開燈', enabled: true, trigger: { type: 'motion' }, conds: [{ type: 'light', op: '<', value: 60 }, { type: 'mode', value: 'home' }],
    actions: [{ type: 'light', value: 'on' }] },
  { id: 'r-empty', name: '沒人 5 分鐘就關燈', enabled: true, trigger: { type: 'noMotion', minutes: 5 }, conds: [{ type: 'lightState', value: 'on' }],
    actions: [{ type: 'light', value: 'off' }] },
  { id: 'r-intrude', name: '外出時門被打開就警報', enabled: true, trigger: { type: 'door', value: 'open' }, conds: [{ type: 'mode', value: 'away' }],
    actions: [{ type: 'buzzer', value: 'alarm' }, { type: 'notify', level: 'critical', text: '外出模式中，門被打開了' }] },
  { id: 'r-humid', name: '太潮濕就提醒', enabled: true, trigger: { type: 'humidity', op: '>', value: 78 }, conds: [],
    actions: [{ type: 'notify', level: 'warn', text: '濕度 {hum}%，建議開除濕機或開窗' }] },
  { id: 'r-morning', name: '早安：06:30 切到在家', enabled: true, trigger: { type: 'time', at: '06:30' }, conds: [{ type: 'mode', value: 'sleep' }],
    actions: [{ type: 'mode', value: 'home' }] },
  { id: 'r-night', name: '晚安：23:30 睡眠模式', enabled: true, trigger: { type: 'time', at: '23:30' }, conds: [],
    actions: [{ type: 'mode', value: 'sleep' }, { type: 'light', value: 'off' }, { type: 'fan', value: 0 }] },
];

export function describeTrigger(t) {
  switch (t.type) {
    case 'temp': return `溫度${t.op === '>' ? '高於' : '低於'} ${t.value}°C`;
    case 'humidity': return `濕度${t.op === '>' ? '高於' : '低於'} ${t.value}%`;
    case 'light': return `亮度${t.op === '>' ? '高於' : '低於'} ${t.value} lux`;
    case 'motion': return '偵測到有人活動';
    case 'noMotion': return `連續 ${t.minutes} 分鐘沒人活動`;
    case 'door': return t.value === 'open' ? '門被打開' : '門被關上';
    case 'time': return `每天 ${t.at}`;
    case 'mode': return `切換到「${MODES[t.value]}」`;
  }
  return '';
}
export function describeCond(c) {
  switch (c.type) {
    case 'mode': return `目前是「${MODES[c.value]}」`;
    case 'light': return `亮度${c.op === '>' ? '高於' : '低於'} ${c.value} lux`;
    case 'lightState': return c.value === 'on' ? '主燈開著' : '主燈關著';
    case 'between': return `時間在 ${c.from}–${c.to}`;
  }
  return '';
}
export function describeAction(a) {
  switch (a.type) {
    case 'light': return a.value === 'on' ? '開主燈' : '關主燈';
    case 'fan': return Number(a.value) ? `風扇 ${a.value}%` : '關風扇';
    case 'buzzer': return a.value === 'alarm' ? '蜂鳴器警報' : a.value === 'beep' ? '蜂鳴器嗶一聲' : '停止蜂鳴器';
    case 'notify': return '通知：' + a.text.replace('{temp}', '…').replace('{hum}', '…');
    case 'mode': return `切到「${MODES[a.value]}」`;
  }
  return '';
}

export class Hub {
  constructor({ broker, esp32, pi, arduino, world }) {
    Object.assign(this, { broker, esp32, pi, arduino, world });
    this.listeners = new Set();
    this.clock = { demo: false, simMs: Date.now() };
    this.sensors = { temp: null, hum: null, light: null, motion: 0, door: 'closed' };
    this.seen = {};                      // 主題 → 最後收到的真實時間
    this.lastMotion = Date.now();        // 模擬時鐘
    this.mode = load(LS.mode, 'home');
    this.rules = load(LS.rules, null) || JSON.parse(JSON.stringify(DEFAULT_RULES));
    this.ruleState = {};                 // id → {prev, lastFired, firedDay}
    this.alerts = load(LS.alerts, []);
    this.live = this._emptyStore(load(LS.hist, null));
    this.demo = null;                    // 模擬一天進行中/最後一次的資料
    this.lastDemo = load(LS.demo, null);
    this.offlineNotified = {};
    this.alarmTimer = null;
  }
  _emptyStore(s) {
    s = s || {};
    return { fine: s.fine || { temp: [], hum: [], light: [] }, minute: s.minute || { temp: [], hum: [], light: [] },
      states: s.states || [], activity: s.activity || [], bucket: {} };
  }
  get store() { return this.clock.demo ? this.demo : this.live; }
  now() { return this.clock.demo ? this.clock.simMs : Date.now(); }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, data) { for (const fn of this.listeners) fn(kind, data); }

  // ------------------------------------------------------------ MQTT
  connect() {
    try { this.client = this.broker.connect('smartroom-app'); } catch (e) { setTimeout(() => this.connect(), 500); return; }
    this.client.onMessage = (topic, payload) => this._onMessage(topic, payload);
    this.client.subscribe('esp32/#', 1);
    this.client.subscribe('room/#', 1);
  }
  _onMessage(topic, payload) {
    this.seen[topic] = performance.now();
    const st = this.store, t = this.now();
    const num = Number(payload);
    switch (topic) {
      case 'esp32/temperature': this.sensors.temp = num; this._record('temp', num); break;
      case 'esp32/humidity': this.sensors.hum = num; this._record('hum', num); break;
      case 'room/light': this.sensors.light = num; this._record('light', num); break;
      case 'room/motion':
        if (num !== this.sensors.motion) this._state('motion', num);
        if (num || this.sensors.motion) { this.lastMotion = t; }   // 動作開始與結束都算「最後有人活動」的時間
        this.sensors.motion = num;
        if (num) this.motionSeen = true;
        break;
      case 'room/door':
        if (payload !== this.sensors.door) {
          this._state('door', payload === 'open' ? 1 : 0);
          if (this.sensors.door !== null) this.activity('sensor', 'door', payload === 'open' ? '門被打開' : '門關上了');
        }
        this.sensors.door = payload; break;
    }
    this.evaluate();
    this.emit('sensors');
  }
  // 實際輸出（看裝置腳位的真實狀態，不是看按鈕）
  get lightOn() { return !!this.esp32.gpio[12]; }
  get fanDuty() { const p = this.pi.gpio[18]; return p ? p.duty : 0; }
  get buzzerOn() { const p = this.pi.gpio[23]; return !!(p && p.value); }
  online() {
    const n = performance.now(), age = k => this.seen[k] ? n - this.seen[k] : Infinity;
    return {
      esp32: age('esp32/temperature') < 8000,
      arduino: age('room/light') < 5000,
      pi: this.pi.running && this.broker.running,
    };
  }

  // ------------------------------------------------------------ 指令
  setLight(on, by = '你') {
    if (!this.client) return;
    this.client.publish('esp32/output', on ? 'on' : 'off', { qos: 1 });   // 作者 4.5 的主題與訊息
    this.activity('cmd', 'light', `${on ? '開' : '關'}主燈`, by);
  }
  setFan(duty, by = '你') {
    duty = Math.max(0, Math.min(100, Math.round(duty)));
    this.client && this.client.publish('room/cmd/fan', String(duty), { qos: 1 });
    this.activity('cmd', 'fan', duty ? `風扇 ${duty}%` : '關風扇', by);
  }
  buzzer(kind, by = '你') {
    if (!this.client) return;
    clearTimeout(this.alarmTimer);
    if (kind === 'off') { this.client.publish('room/cmd/buzzer', '0', { qos: 1 }); this.activity('cmd', 'buzzer', '停止蜂鳴器', by); return; }
    this.client.publish('room/cmd/buzzer', '1', { qos: 1 });
    const ms = kind === 'alarm' ? (this.clock.demo ? 5000 : 30000) : 350;
    this.alarmTimer = setTimeout(() => this.client.publish('room/cmd/buzzer', '0', { qos: 1 }), ms);
    if (kind === 'alarm') this.activity('cmd', 'buzzer', '蜂鳴器警報', by);
  }
  setMode(m, by = '你') {
    if (!MODES[m] || m === this.mode) return;
    this.mode = m; if (!this.clock.demo) save(LS.mode, m);
    this._state('mode', m);
    this.activity('mode', 'mode', `切到「${MODES[m]}」模式`, by);
    this.evaluate(); this.emit('mode');
  }

  // ------------------------------------------------------------ 自動化規則
  _triggerActive(r) {
    const t = r.trigger, s = this.sensors;
    switch (t.type) {
      case 'temp': return s.temp !== null && (t.op === '>' ? s.temp > t.value : s.temp < t.value);
      case 'humidity': return s.hum !== null && (t.op === '>' ? s.hum > t.value : s.hum < t.value);
      case 'light': return s.light !== null && (t.op === '>' ? s.light > t.value : s.light < t.value);
      case 'motion': return s.motion === 1;
      case 'noMotion': return s.motion === 0 && this.now() - this.lastMotion >= t.minutes * MIN;
      case 'door': return s.door === t.value;
      case 'mode': return this.mode === t.value;
      case 'time': {
        const [H, M] = t.at.split(':').map(Number);
        const d = new Date(this.now()); const at = new Date(d); at.setHours(H, M, 0, 0);
        return this.now() >= at.getTime() && this.now() - at.getTime() < 30 * MIN;
      }
    }
    return false;
  }
  _condOk(c) {
    const s = this.sensors;
    switch (c.type) {
      case 'mode': return this.mode === c.value;
      case 'light': return s.light !== null && (c.op === '>' ? s.light > c.value : s.light < c.value);
      case 'lightState': return this.lightOn === (c.value === 'on');
      case 'between': {
        const m = (x) => { const [h, mm] = x.split(':').map(Number); return h * 60 + mm; };
        const d = new Date(this.now()), cur = d.getHours() * 60 + d.getMinutes(), a = m(c.from), b = m(c.to);
        return a <= b ? cur >= a && cur < b : cur >= a || cur < b;
      }
    }
    return true;
  }
  evaluate() {
    if (this._evaluating) return; this._evaluating = true;
    try {
      for (const r of this.rules) {
        const rs = this.ruleState[r.id] || (this.ruleState[r.id] = { prev: false, lastFired: 0, firedDay: '' });
        // 「當」與「而且」一起成立的那一刻觸發（例如：先變暗、後來才有人走動，或已經有人、後來才變暗，都會開燈）
        const active = r.enabled && this._triggerActive(r) && (r.conds || []).every(c => this._condOk(c));
        const rising = active && !rs.prev;
        rs.prev = active;
        if (!rising) continue;
        if (r.trigger.type === 'time') {                 // 每天只觸發一次
          const day = new Date(this.now()).toDateString();
          if (rs.firedDay === day) continue; rs.firedDay = day;
        }
        this.fire(r);
      }
    } finally { this._evaluating = false; }
  }
  // 規則要做的事是否全都「已經是那樣」了（例如風扇本來就關著）→ 不必動作、也不記錄
  _wouldChange(r) {
    // 有控制裝置的規則：裝置都已經是那樣了就不必再做（也不重複通知）；純通知的規則每次都通知
    const dev = r.actions.filter(a => a.type !== 'notify');
    if (!dev.length) return true;
    return dev.some(a =>
      a.type === 'light' ? this.lightOn !== (a.value === 'on') :
      a.type === 'fan' ? this.fanDuty !== Number(a.value) :
      a.type === 'mode' ? this.mode !== a.value :
      a.type === 'buzzer' ? !(a.value === 'off' && !this.buzzerOn) : true);
  }
  fire(r, manual = false) {
    if (!manual && !this._wouldChange(r)) return;
    const rs = this.ruleState[r.id] || (this.ruleState[r.id] = { prev: false, lastFired: 0, firedDay: '' });
    rs.lastFired = this.now();
    r.lastFired = this.now(); r.count = (r.count || 0) + 1;
    const by = '自動化：' + r.name;
    this.activity('rule', 'rule', r.name, (manual ? '手動執行' : describeTrigger(r.trigger)) + ' → ' + r.actions.filter(a => a.type !== 'notify').map(describeAction).concat(r.actions.some(a => a.type === 'notify') ? ['通知'] : []).join('、'), r.id);
    for (const a of r.actions) {
      if (a.type === 'light') { if (this.lightOn !== (a.value === 'on')) this.setLight(a.value === 'on', by); }
      else if (a.type === 'fan') { if (this.fanDuty !== Number(a.value)) this.setFan(Number(a.value), by); }
      else if (a.type === 'buzzer') this.buzzer(a.value, by);
      else if (a.type === 'mode') this.setMode(a.value, by);
      else if (a.type === 'notify') this.notify(a.level || 'info', r.name, a.text.replace('{temp}', this.sensors.temp ?? '–').replace('{hum}', this.sensors.hum ?? '–'));
    }
    if (!this.clock.demo) this.saveRules();
    this.emit('rule', r);
  }
  saveRules() { save(LS.rules, this.rules.map(r => ({ ...r }))); }
  upsertRule(r) {
    const i = this.rules.findIndex(x => x.id === r.id);
    if (i >= 0) this.rules[i] = r; else this.rules.push(r);
    delete this.ruleState[r.id];
    this.saveRules(); this.emit('rules');
  }
  deleteRule(id) { this.rules = this.rules.filter(r => r.id !== id); this.saveRules(); this.emit('rules'); }
  resetRules() { this.rules = JSON.parse(JSON.stringify(DEFAULT_RULES)); this.ruleState = {}; this.saveRules(); this.emit('rules'); }

  // ------------------------------------------------------------ 通知、動態
  notify(level, title, body) {
    const a = { id: Math.random().toString(36).slice(2), t: this.now(), real: Date.now(), level, title, body, read: false, demo: this.clock.demo };
    this.alerts.unshift(a); this.alerts.length = Math.min(this.alerts.length, 200);
    save(LS.alerts, this.alerts);
    this.emit('alert', a);
  }
  markAllRead() { this.alerts.forEach(a => a.read = true); save(LS.alerts, this.alerts); this.emit('alerts'); }
  clearAlerts() { this.alerts = []; save(LS.alerts, this.alerts); this.emit('alerts'); }
  activity(kind, key, text, by = '', ruleId = '') {
    const st = this.store; if (!st) return;
    st.activity.unshift({ t: this.now(), kind, key, text, by, ruleId });
    if (st.activity.length > 400) st.activity.length = 400;
    this.emit('activity');
  }

  // ------------------------------------------------------------ 歷史資料
  _record(metric, v) {
    const st = this.store; if (!st || isNaN(v)) return;
    const t = this.now();
    const add = (arr, size, keep) => {
      const b = Math.floor(t / size) * size;
      const last = arr[arr.length - 1];
      if (last && last[0] === b) { last[2] += v; last[3]++; last[1] = +(last[2] / last[3]).toFixed(2); }
      else arr.push([b, v, v, 1]);
      while (arr.length && arr[0][0] < t - keep) arr.shift();
    };
    if (this.clock.demo) add(st.minute[metric], 5 * MIN, 2 * 86400000);
    else { add(st.fine[metric], 10000, 3 * 3600000); add(st.minute[metric], MIN, 7 * 86400000); }
  }
  _state(key, value) {
    const st = this.store; if (!st) return;
    st.states.push([this.now(), key, value]);
    if (st.states.length > 6000) st.states.splice(0, st.states.length - 6000);
  }
  // 每次 tick 檢查實際輸出有沒有變（主燈、風扇、蜂鳴器）
  snapshotStates() {
    const cur = { light: this.lightOn ? 1 : 0, fan: this.fanDuty, buzzer: this.buzzerOn ? 1 : 0 };
    this._lastOut = this._lastOut || {};
    let changed = false;
    for (const k in cur) {
      if (this._lastOut[k] !== cur[k]) {
        const st = this.store; st && st.states.push([this.now(), k, cur[k]]);
        this._lastOut[k] = cur[k]; changed = true;
      }
    }
    if (changed) this.emit('outputs');
  }
  persist() {
    const { fine, minute, states, activity } = this.live;
    save(LS.hist, { fine, minute, states: states.filter(s => s[0] > Date.now() - 7 * 86400000), activity: activity.slice(0, 300) });
    save(LS.world, this.world.dump());
  }
  series(metric, range) {
    if (range === 'demo') { const d = this.demo || this.lastDemo; return d ? d.minute[metric].map(p => [p[0], p[1]]) : []; }
    const now = Date.now();
    if (range === '1h') return this.live.fine[metric].filter(p => p[0] > now - 3600000).map(p => [p[0], p[1]]);
    const span = range === '7d' ? 7 * 86400000 : 86400000;
    let pts = this.live.minute[metric].filter(p => p[0] > now - span);
    if (range === '7d') {                                        // 7 天：每 10 分鐘一點
      const out = []; let cur = null;
      for (const p of pts) { const b = Math.floor(p[0] / 600000) * 600000; if (!cur || cur[0] !== b) { cur = [b, 0, 0]; out.push(cur); } cur[1] += p[1]; cur[2]++; }
      return out.map(c => [c[0], +(c[1] / c[2]).toFixed(2)]);
    }
    return pts.map(p => [p[0], p[1]]);
  }
  statesIn(range) {
    if (range === 'demo') { const d = this.demo || this.lastDemo; return d ? d.states : []; }
    const now = Date.now(), span = range === '1h' ? 3600000 : range === '7d' ? 7 * 86400000 : 86400000;
    return this.live.states.filter(s => s[0] > now - span - 86400000);
  }

  // ------------------------------------------------------------ 模擬一天
  beginDemo(dayStartMs) {
    this._liveSnapshot = { mode: this.mode, world: { ...this.world.s }, ruleState: this.ruleState, lastMotion: this.lastMotion, sensors: { ...this.sensors } };
    this.demo = this._emptyStore(null);
    this.demo.start = dayStartMs; this.demo.summary = null;
    this.clock = { demo: true, simMs: dayStartMs };
    this.ruleState = {}; this.lastMotion = dayStartMs; this.motionSeen = false;
    this.rules.forEach(r => { r._demoCount = 0; });
  }
  endDemo(completed) {
    const d = this.demo;
    if (d) {
      d.completed = completed;
      d.fired = d.activity.filter(a => a.kind === 'rule').length;
      const keep = { start: d.start, minute: d.minute, states: d.states, activity: d.activity, fired: d.fired, completed };
      this.lastDemo = keep; save(LS.demo, keep);
    }
    const snap = this._liveSnapshot || {};
    this.clock = { demo: false, simMs: Date.now() };
    this.demo = null;
    this.mode = snap.mode || 'home';
    this.ruleState = snap.ruleState || {};
    for (const id in this.ruleState) this.ruleState[id].prev = true;   // 回到即時：不要一回來就把所有規則觸發一次
    this.lastMotion = Date.now();
    this.emit('mode');
    return snap.world;
  }
}
