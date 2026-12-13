// 瀏覽器裡的 MQTT 代理人（broker）
// 角色等同書 4.4 在樹莓派上用 aedes 節點架的 broker：裝置「發佈」訊息到主題、誰「訂閱」誰就收到。
// 支援：萬用字元 + / #、保留訊息（retain）、遺囑（will，裝置斷線時代為發佈）、QoS 0/1 標記、流量紀錄。
// 沒有 TCP：所有裝置都在同一個網頁裡，訊息用非同步佇列傳遞（跟網路一樣，不會在發佈當下立刻收到）。

export function topicMatch(filter, topic) {
  const f = filter.split('/'), t = topic.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

export class Broker {
  constructor() {
    this.running = false;
    this.port = 1883;
    this.clients = new Map();       // id -> client
    this.retained = new Map();      // topic -> {payload, qos}
    this.log = [];                  // 最近流量
    this.listeners = new Set();     // 流量監看（裝置頁用）
    this.stats = { messages: 0, since: Date.now() };
  }
  start(port) {
    this.running = true; this.port = port || 1883;
    this._trace({ kind: 'sys', text: `broker 啟動（埠 ${this.port}）` });
  }
  stop() {
    for (const c of [...this.clients.values()]) c._drop('broker 關閉');
    this.running = false;
  }
  onTraffic(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _trace(e) {
    e.t = Date.now();
    this.log.push(e); if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
    for (const fn of this.listeners) fn(e);
  }
  // 建立連線：回傳 client；broker 沒啟動就丟錯（跟 CONNACK 失敗一樣）
  connect(id, opts = {}) {
    if (!this.running) throw new Error('連不上 broker');
    const old = this.clients.get(id);
    if (old) old._drop('同一個 Client ID 重新連線，舊連線被踢掉');   // MQTT 規格：Client ID 不可重複
    const c = new BusClient(this, id, opts);
    this.clients.set(id, c);
    this._trace({ kind: 'sys', text: `${id} 連線（CONNECT → CONNACK）` });
    return c;
  }
  _publish(from, topic, payload, { qos = 0, retain = false } = {}) {
    payload = payload === undefined || payload === null ? '' : String(payload);
    if (retain) {
      if (payload === '') this.retained.delete(topic); else this.retained.set(topic, { payload, qos });
    }
    this.stats.messages++;
    this._trace({ kind: 'pub', from, topic, payload, qos, retain });
    for (const c of this.clients.values()) {
      for (const s of c.subs) {
        if (topicMatch(s.filter, topic)) { c._deliver(topic, payload, Math.min(qos, s.qos), false); break; }
      }
    }
  }
}

class BusClient {
  constructor(broker, id, opts) {
    this.broker = broker; this.id = id; this.subs = []; this.connected = true;
    this.will = opts.will || null; this.onMessage = null;
  }
  subscribe(filter, qos = 0) {
    if (!this.connected) return false;
    this.subs = this.subs.filter(s => s.filter !== filter);
    this.subs.push({ filter, qos });
    this.broker._trace({ kind: 'sys', text: `${this.id} 訂閱 ${filter}` });
    for (const [topic, r] of this.broker.retained) {            // 保留訊息：一訂閱就收到最後一筆
      if (topicMatch(filter, topic)) this._deliver(topic, r.payload, Math.min(qos, r.qos), true);
    }
    return true;
  }
  publish(topic, payload, opts) {
    if (!this.connected) return false;
    this.broker._publish(this.id, topic, payload, opts);
    return true;
  }
  _deliver(topic, payload, qos, retained) {
    setTimeout(() => { if (this.connected && this.onMessage) this.onMessage(topic, payload, { qos, retained }); }, 0);
  }
  disconnect() {                                                 // 正常斷線：不發遺囑
    if (!this.connected) return;
    this.connected = false; this.broker.clients.delete(this.id);
    this.broker._trace({ kind: 'sys', text: `${this.id} 斷線（DISCONNECT）` });
  }
  _drop(reason) {                                                // 異常斷線：broker 代發遺囑
    if (!this.connected) return;
    this.connected = false;
    if (this.broker.clients.get(this.id) === this) this.broker.clients.delete(this.id);
    this.broker._trace({ kind: 'sys', text: `${this.id} 斷線：${reason}` });
    if (this.will) this.broker._publish(this.id + '（遺囑）', this.will.topic, this.will.payload, { qos: this.will.qos || 0, retain: !!this.will.retain });
  }
}
