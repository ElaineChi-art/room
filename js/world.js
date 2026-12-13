// 房間的物理世界：溫度、濕度、日照、有沒有人、門
// 這一層取代「真的房間」：它只負責在感測器的腳位上產生電壓／讀值，
// 裝置（ESP32、Arduino、樹莓派）照自己的程式去讀，App 完全只看 MQTT 收到的資料。

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);

export const WEATHER = {
  cool: { label: '涼爽', base: 19, amp: 4 },
  mild: { label: '舒適', base: 23, amp: 4.5 },
  hot: { label: '炎熱', base: 26.5, amp: 5 },
};

// 光敏電阻 GL5528：10 lux 約 15kΩ，γ≈0.7；分壓電路 5V ─ LDR ─ A0 ─ 10kΩ ─ GND
export function luxToVolts(lux) {
  const r = 15000 * Math.pow(Math.max(lux, 0.05) / 10, -0.7);
  return 5 * 10000 / (10000 + r);
}

export class World {
  constructor(pi, arduino) {
    this.pi = pi; this.arduino = arduino;
    this.s = {
      roomT: 25.6, roomH: 62, weather: 'mild',
      present: true, awake: true, door: false, curtains: true,
      sunOverride: null,          // null＝跟著時間；0–1＝手動
      dhtOk: true,
    };
    this.lamp = () => false; this.fanDuty = () => 0;          // 由 app 接到實際裝置的輸出腳
    this.pir = { until: 0, next: performance.now() + 2000, holdMs: 2500 };
    this.lux = 0; this.outT = 24; this.outH = 70; this.sun = 0;
    this.listeners = new Set();
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  load(saved) { if (saved) Object.assign(this.s, saved, { door: false, sunOverride: null, dhtOk: true }); }
  dump() { const { roomT, roomH, weather, present, awake, curtains } = this.s; return { roomT, roomH, weather, present, awake, curtains }; }

  hourOf(ms) { const d = new Date(ms); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600; }
  outdoor(h) {
    const w = WEATHER[this.s.weather] || WEATHER.mild;
    return {
      t: w.base + w.amp * Math.sin(2 * Math.PI * (h - 9) / 24),
      h: 66 + 10 * Math.cos(2 * Math.PI * (h - 4) / 24),
    };
  }
  // 台灣 12 月：約 06:36 日出、17:18 日落
  sunAt(h) { return h < 6.6 || h > 17.3 ? 0 : clamp(Math.sin(Math.PI * (h - 6.6) / 10.7), 0, 1) ** 0.8; }

  // dtSim：模擬的秒數；clockMs：模擬時鐘；demo：是否在「模擬一天」
  tick(dtSim, clockMs, demo) {
    const h = this.hourOf(clockMs);
    const o = this.outdoor(h); this.outT = o.t; this.outH = o.h;
    this.sun = this.s.sunOverride !== null ? this.s.sunOverride : this.sunAt(h);
    const dtH = dtSim / 3600;
    const fan = this.fanDuty() / 100;
    const s = this.s;
    // 溫度（每小時）：牆壁與窗戶跟室外交換熱、太陽從窗戶曬進來、人體發熱、排風扇把熱空氣排出去
    const dT = 0.22 * (o.t - s.roomT) + 1.35 * this.sun * (s.curtains ? 1 : 0.4) + (s.present ? 0.25 : 0)
      - 2.6 * fan * (Math.max(0, s.roomT - o.t) + 1.2);
    s.roomT = clamp(s.roomT + dT * dtH, 5, 45);
    // 濕度：跟室外交換（開風扇交換更快）、有人在時稍微增加
    const dH = (0.35 + 1.2 * fan) * (o.h - s.roomH) + (s.present ? 0.4 : 0);
    s.roomH = clamp(s.roomH + dH * dtH, 15, 99);
    // 亮度：窗外日光＋主燈＋一點雜訊
    const day = 620 * this.sun * (s.curtains ? 1 : 0.15);
    this.lux = Math.max(0.5, (day + (this.lamp() ? 330 : 0) + 1.5) * (1 + rnd(-0.02, 0.02)));
    this.arduino.setA0(luxToVolts(this.lux));
    // PIR：有人醒著就不時有動作；HC-SR501 偵測到後輸出 3.3V 一段時間（保持時間可調）
    const now = performance.now();
    // 模擬一天時 1 模擬分鐘只有約 0.1 秒，所以動作要密一點、保持時間短一點，才不會被誤判成「沒人」
    this.pir.holdMs = demo ? 300 : 2500;
    if (s.present && s.awake && now > this.pir.next) {
      this.pir.until = now + this.pir.holdMs;
      this.pir.next = now + (demo ? rnd(250, 600) : rnd(4000, 14000));
    }
    if (!s.present || !s.awake) this.pir.next = Math.max(this.pir.next, now + 500);
    this.pi.setInputVoltage(17, now < this.pir.until ? 3.3 : 0);
    // 門磁：門關著＝磁鐵貼住＝接地 0V；門打開＝上拉 3.3V
    this.pi.setInputVoltage(27, s.door ? 3.3 : 0);
    for (const fn of this.listeners) fn(this);
  }
  // DHT11 量到的值（有感測器誤差）；拔掉就回 null
  dht11() {
    if (!this.s.dhtOk) return null;
    return { t: this.s.roomT + rnd(-0.3, 0.3), h: this.s.roomH + rnd(-1, 1) };
  }
  wave() { this.pir.until = performance.now() + this.pir.holdMs; }
  setDoor(open) { this.s.door = !!open; }
}

// ------------------------------------------------------------------ 模擬一天的劇本
// 時間：模擬時鐘的「幾點」；act：要做的事（app.js 執行）；say：畫面上的旁白
export const DAY_SCRIPT = [
  { h: 0.0, act: 'start', say: '午夜，她已經睡了（睡眠模式）' },
  { h: 3.2, act: 'nightWalk', say: '03:12 半夜起來喝水，人體感測器偵測到動作' },
  { h: 6.7, act: 'wake', say: '06:42 起床，天還沒全亮' },
  { h: 7.6, act: 'shower', say: '07:36 洗完澡，濕度上升' },
  { h: 8.5, act: 'leave', say: '08:30 出門：開門、走出去' },
  { h: 8.55, act: 'doorClose', say: '' },
  { h: 8.6, act: 'away', say: '08:36 在手機上按「外出」' },
  { h: 13.3, act: 'intrude', say: '13:18 沒人在家，門卻被打開了' },
  { h: 13.4, act: 'intrudeEnd', say: '13:24 門又關上了' },
  { h: 18.4, act: 'arrive', say: '18:24 快到家了：按下「我回家了」、開門進來' },
  { h: 18.5, act: 'doorClose', say: '' },
  { h: 22.2, act: 'curtains', say: '22:12 拉上窗簾' },
  { h: 23.3, act: 'sleep', say: '23:18 關燈睡覺' },
];
// 每「模擬小時」要花幾秒真實時間：夜裡快轉、白天慢一點好看清楚
export function demoSecondsPerHour(h) { return h < 6.5 ? 2.2 : 6.4; }
export function demoTotalSeconds() { let s = 0; for (let h = 0; h < 24; h += 0.01) s += demoSecondsPerHour(h) * 0.01; return s; }
