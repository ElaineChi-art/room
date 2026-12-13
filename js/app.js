// 智慧房間控制台：把虛擬裝置、MQTT、自動化、畫面接在一起
import { Broker } from './bus.js';
import { RaspberryPi } from './pi.js';
import { ArduinoUno } from './arduino.js';
import { ESP32 } from './esp32.js';
import { World, WEATHER, DAY_SCRIPT, demoSecondsPerHour, demoTotalSeconds, luxToVolts } from './world.js';
import { Hub, MODES, hhmm, describeTrigger, describeCond, describeAction } from './hub.js';
import { lineChart, timeline, sparkline, fmtTime } from './charts.js';
import { icon } from './icons.js';

// ------------------------------------------------------------------ 組裝
const broker = new Broker();
const pi = new RaspberryPi(broker);
const arduino = new ArduinoUno(pi);
const world = new World(pi, arduino);
const esp32 = new ESP32(broker, world);
const hub = new Hub({ broker, esp32, pi, arduino, world });
world.lamp = () => !!esp32.gpio[12];
world.fanDuty = () => hub.fanDuty;
try { world.load(JSON.parse(localStorage.getItem('sr.world.v1'))); } catch (e) { /* 第一次開 */ }
window.__sr = { broker, pi, arduino, world, esp32, hub };     // 方便測試與除錯

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const prefs = (() => { try { return JSON.parse(localStorage.getItem('sr.prefs.v1')) || {}; } catch (e) { return {}; } })();
const savePrefs = () => localStorage.setItem('sr.prefs.v1', JSON.stringify(prefs));
const COLORS = { temp: '#f47230', hum: '#257de0', light: '#d99a00' };

// ------------------------------------------------------------------ 輕量 DOM 更新（保留原本的元素，按鈕不會被換掉）
function morph(root, html) {
  const tpl = document.createElement('template'); tpl.innerHTML = html;
  patchChildren(root, tpl.content);
}
function patchChildren(a, b) {
  const an = [...a.childNodes], bn = [...b.childNodes];
  for (let i = 0; i < bn.length; i++) {
    const x = an[i], y = bn[i];
    if (!x) { a.appendChild(y.cloneNode(true)); continue; }
    if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName || (x.nodeType === 1 && (x.getAttribute('data-key') || '') !== (y.getAttribute('data-key') || ''))) {
      a.replaceChild(y.cloneNode(true), x); continue;
    }
    if (x.nodeType !== 1) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; continue; }
    if (x.hasAttribute('data-static')) continue;      // 圖表等由程式自己畫的區塊：整個不碰
    patchAttrs(x, y);
    patchChildren(x, y);
  }
  for (let i = an.length - 1; i >= bn.length; i--) a.removeChild(an[i]);
}
function patchAttrs(x, y) {
  for (const at of [...x.attributes]) if (!y.hasAttribute(at.name) && at.name !== 'data-dragging') x.removeAttribute(at.name);
  for (const at of [...y.attributes]) if (x.getAttribute(at.name) !== at.value) x.setAttribute(at.name, at.value);
  if (x.tagName === 'INPUT') {
    if (x.type === 'checkbox') x.checked = y.hasAttribute('checked');
    else if (!x.hasAttribute('data-dragging') && x !== document.activeElement && y.hasAttribute('value')) x.value = y.getAttribute('value');
  }
}

// ------------------------------------------------------------------ 導覽
const TABS = [
  { id: 'home', label: '首頁', icon: 'home', title: '我的房間' },
  { id: 'auto', label: '自動化', icon: 'bolt', title: '自動化' },
  { id: 'history', label: '紀錄', icon: 'chart', title: '紀錄與圖表' },
  { id: 'alerts', label: '通知', icon: 'bell', title: '通知' },
  { id: 'devices', label: '裝置', icon: 'chip', title: '裝置與引擎' },
];
let view = 'home';
function navHtml() {
  const unread = hub.alerts.filter(a => !a.read).length;
  return TABS.map(t => `<button class="nav-item ${view === t.id ? 'on' : ''}" data-go="${t.id}" aria-label="${t.label}" ${view === t.id ? 'aria-current="page"' : ''}>
    <span class="nav-ic">${icon(t.icon)}${t.id === 'alerts' && unread ? `<i class="badge">${unread > 99 ? '99+' : unread}</i>` : ''}</span><span>${t.label}</span></button>`).join('');
}
function go(id, push = true) {
  if (!TABS.find(t => t.id === id)) id = 'home';
  view = id;
  for (const t of TABS) $('#view-' + t.id).hidden = t.id !== id;
  $('#pageTitle').textContent = TABS.find(t => t.id === id).title;
  if (push) history.replaceState(null, '', '#' + id);
  if (id === 'alerts') setTimeout(() => { hub.markAllRead(); }, 1200);
  window.scrollTo(0, 0);
  renderAll(true);
}

// ------------------------------------------------------------------ 共用小元件
const modeIcon = { home: 'home', away: 'plane', sleep: 'moon' };
function ago(t) {
  const s = Math.max(0, Math.round((hub.now() - t) / 1000));
  if (s < 10) return '剛剛';
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
  return hhmm(t);
}
function comfort() {
  const { temp, hum } = hub.sensors;
  if (temp === null) return { text: '等待感測器…', cls: '' };
  if (temp >= 29) return { text: '偏熱', cls: 'warm' };
  if (temp <= 17) return { text: '偏冷', cls: 'cool' };
  if (hum !== null && hum >= 78) return { text: '潮濕', cls: 'humid' };
  if (hum !== null && hum <= 35) return { text: '乾燥', cls: 'dry' };
  return { text: '舒適', cls: 'ok' };
}
function feedItem(a) {
  const ic = a.kind === 'rule' ? 'bolt' : a.kind === 'mode' ? modeIcon[hub.mode] || 'home' : a.key === 'door' ? 'door' : a.key === 'light' ? 'bulb' : a.key === 'fan' ? 'fan' : a.key === 'buzzer' ? 'speaker' : 'info';
  const sub = a.kind === 'rule' ? `自動化 · ${esc(a.by)}` : a.by ? esc(a.by) : '感測器';
  return `<li class="feed-item k-${a.kind}"><span class="feed-ic">${icon(ic)}</span><div><b>${esc(a.text)}</b><small>${sub}</small></div><time>${hhmm(a.t)}</time></li>`;
}

// ------------------------------------------------------------------ 首頁
const pending = {};   // 指令送出後等裝置回報
function cmdPending(key, want) { pending[key] = { want, t: performance.now() }; }
function pendingOf(key, actual) {
  const p = pending[key]; if (!p) return false;
  if (p.want === actual) { delete pending[key]; return false; }
  if (performance.now() - p.t > 4000) { delete pending[key]; toast('warn', '裝置沒有回應', key === 'light' ? 'ESP32 沒有回報主燈狀態，請到「裝置」頁看連線' : '樹莓派沒有回應'); return false; }
  return true;
}
function homeHtml() {
  const s = hub.sensors, on = hub.online(), c = comfort();
  const lightOn = hub.lightOn, fan = hub.fanDuty, buzz = hub.buzzerOn;
  const lp = pendingOf('light', lightOn), fp = pendingOf('fan', fan);
  const motionTxt = s.motion ? '偵測到有人' : hub.motionSeen ? `${ago(hub.lastMotion)}有人活動` : '還沒偵測到動作';
  const allOn = on.esp32 && on.arduino && on.pi;
  const last = hub.store.activity.slice(0, 5);
  const welcome = !prefs.welcomed ? `
    <article class="card welcome">
      <div class="welcome-ic">${icon('home')}</div>
      <div><h2>歡迎來到你的智慧房間</h2>
      <p>這間房間裡有三塊虛擬開發板：<b>ESP32</b> 量溫濕度、控制主燈；<b>Arduino Uno</b> 量亮度；<b>樹莓派</b> 管人體感測、門、風扇、蜂鳴器，並負責傳遞訊息。它們都在你的瀏覽器裡執行。</p>
      <p>先按「模擬一天」看一間房間 24 小時裡自動化怎麼運作，或按右上角「模擬環境」自己製造狀況。</p>
      <div class="row"><button class="btn primary" data-act="demo-start">${icon('play')}模擬一天</button><button class="btn" data-act="welcome-ok">知道了</button></div></div>
    </article>` : '';
  return `${welcome}
  <div class="mode-seg" role="radiogroup" aria-label="模式">
    ${Object.entries(MODES).map(([k, v]) => `<button role="radio" aria-checked="${hub.mode === k}" class="${hub.mode === k ? 'on' : ''}" data-act="mode" data-v="${k}">${icon(modeIcon[k])}${v}</button>`).join('')}
  </div>
  <div class="home-grid">
    <article class="card climate">
      <div class="climate-main">
        <div class="big-temp"><span class="num">${s.temp ?? '--'}</span><span class="unit">°C</span></div>
        <div class="climate-side">
          <span class="pill ${c.cls}">${c.text}</span>
          <div class="climate-row">${icon('drop')}<b>${s.hum ?? '--'}</b><small>% 濕度</small></div>
          <div class="climate-row">${icon('sun')}<b>${s.light ?? '--'}</b><small>lux 亮度</small></div>
        </div>
      </div>
      <div class="climate-foot"><div class="spark" data-static id="sparkTemp" data-key="spark"></div><small>${hub.clock.demo ? '模擬的一天' : '最近 1 小時'} · 室外約 ${Math.round(world.outT)}°C</small></div>
    </article>
    <div class="sensor-grid">
      <article class="card sensor ${s.motion ? 'active' : ''}"><span class="s-ic">${icon('walk')}</span><div><small>人體感測</small><b>${s.motion ? '有人活動' : '沒有動靜'}</b><em>${s.motion ? '現在' : esc(motionTxt)}</em></div></article>
      <article class="card sensor ${s.door === 'open' ? 'active alert' : ''}"><span class="s-ic">${icon(s.door === 'open' ? 'doorOpen' : 'door')}</span><div><small>房門</small><b>${s.door === 'open' ? '開著' : '關著'}</b><em>門磁感測器</em></div></article>
      <article class="card sensor"><span class="s-ic">${icon('sun')}</span><div><small>亮度</small><b>${s.light === null ? '--' : s.light < 60 ? '昏暗' : s.light < 300 ? '柔和' : '明亮'}</b><em>${s.light ?? '--'} lux</em></div></article>
      <article class="card sensor ${allOn ? '' : 'warn'}" data-go="devices" role="button" tabindex="0"><span class="s-ic">${icon('wifi')}</span><div><small>裝置</small><b>${allOn ? '3 台在線' : `${[on.esp32, on.arduino, on.pi].filter(Boolean).length}/3 在線`}</b><em>${allOn ? 'MQTT 正常' : !on.esp32 ? 'ESP32 沒有回報' : !on.arduino ? 'Arduino 沒有回報' : '樹莓派離線'}</em></div></article>
    </div>
  </div>
  <h3 class="sec">控制</h3>
  <div class="tiles">
    <button class="tile light ${lightOn ? 'on' : ''} ${lp ? 'busy' : ''}" data-act="light" aria-pressed="${lightOn}">
      <span class="t-ic">${icon('bulb')}</span><b>主燈</b><small>${lp ? '傳送中…' : lightOn ? '開著' : '關著'}</small><span class="t-foot">點一下${lightOn ? '關燈' : '開燈'}</span>
    </button>
    <div class="tile fan ${fan ? 'on' : ''} ${fp ? 'busy' : ''}">
      <button class="tile-hit" data-act="fan" aria-pressed="${!!fan}" aria-label="風扇開關"></button>
      <span class="t-ic ${fan ? 'spin' : ''}" style="--spin:${fan ? (2.2 - fan / 60).toFixed(2) : 0}s">${icon('fan')}</span><b>風扇</b><small>${fp ? '傳送中…' : fan ? `${fan}%` : '關著'}</small>
      <div class="speed" role="group" aria-label="風速">${[[30, '低'], [60, '中'], [100, '高']].map(([v, l]) => `<button class="${fan === v ? 'on' : ''}" data-act="fan-speed" data-v="${v}">${l}</button>`).join('')}</div>
    </div>
    <div class="tile buzzer ${buzz ? 'on ringing' : ''}">
      <span class="t-ic">${icon('speaker')}</span><b>蜂鳴器</b><small>${buzz ? '響鈴中' : '安靜'}</small>
      <div class="speed">${buzz ? `<button class="on stopper" data-act="buzzer-off">停止</button>` : `<button data-act="buzzer-beep">試響一聲</button>`}</div>
    </div>
  </div>
  ${hub.clock.demo ? '' : `<article class="card promo">
    <div><h3>模擬一天</h3><p>用約 ${Math.round(demoTotalSeconds() / 60 * 10) / 10} 分鐘看完房間的 24 小時：起床、出門、有人闖入、天氣變熱、回家、睡覺——看自動化怎麼一件件處理。</p></div>
    <button class="btn primary" data-act="demo-start">${icon('play')}開始</button></article>`}
  <h3 class="sec">最近發生 <button class="link" data-go="history">全部紀錄 ${icon('chevron')}</button></h3>
  ${last.length ? `<ul class="feed card">${last.map(feedItem).join('')}</ul>` : `<div class="card empty">還沒有事件。試著開燈，或在「模擬環境」裡開門。</div>`}`;
}

// ------------------------------------------------------------------ 自動化
function autoHtml() {
  const fired = (r) => r.lastFired ? `上次 ${hhmm(r.lastFired)}` : '還沒觸發過';
  return `<p class="lead">規則會一直盯著感測器。「當」條件成立的那一刻，如果「而且」也都符合，就自動「做」後面的事。</p>
  <div class="row end"><button class="btn primary" data-act="rule-new">${icon('plus')}新增規則</button></div>
  <ul class="rules">
  ${hub.rules.map(r => `<li class="card rule ${r.enabled ? '' : 'off'}" data-key="${r.id}">
    <button class="rule-main" data-act="rule-edit" data-id="${r.id}">
      <b>${esc(r.name)}</b>
      <span class="rule-line"><i>當</i>${esc(describeTrigger(r.trigger))}</span>
      ${(r.conds || []).length ? `<span class="rule-line"><i>而且</i>${r.conds.map(c => esc(describeCond(c))).join('、')}</span>` : ''}
      <span class="rule-line"><i>就</i>${r.actions.map(a => esc(describeAction(a))).join('、')}</span>
      <small class="rule-fired">${icon('clock')}${fired(r)}${r.count ? ` · 共 ${r.count} 次` : ''}</small>
    </button>
    <label class="switch" aria-label="啟用「${esc(r.name)}」"><input type="checkbox" data-act="rule-toggle" data-id="${r.id}" ${r.enabled ? 'checked' : ''}><span></span></label>
  </li>`).join('')}
  </ul>
  <div class="row center"><button class="btn ghost small" data-act="rules-reset">${icon('refresh')}恢復預設規則</button></div>`;
}

// 規則編輯表單
function ruleForm(r) {
  const t = r.trigger, cMode = (r.conds || []).find(c => c.type === 'mode'), cLight = (r.conds || []).find(c => c.type === 'light'),
    cLs = (r.conds || []).find(c => c.type === 'lightState'), cBt = (r.conds || []).find(c => c.type === 'between');
  const a = k => r.actions.find(x => x.type === k);
  const sel = (name, opts, v) => `<select name="${name}">${opts.map(([k, l]) => `<option value="${k}" ${String(v) === String(k) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  return `<form id="ruleForm" class="form" data-id="${r.id}">
    <label class="field"><span>名稱</span><input name="name" value="${esc(r.name)}" maxlength="30" required></label>
    <fieldset><legend>當…</legend>
      ${sel('ttype', [['temp', '溫度'], ['humidity', '濕度'], ['light', '亮度'], ['motion', '偵測到有人活動'], ['noMotion', '一段時間沒人活動'], ['door', '門'], ['time', '每天固定時間'], ['mode', '切換模式']], t.type)}
      <div class="sub" data-show="temp humidity light">${sel('top', [['>', '高於'], ['<', '低於']], t.op || '>')}<input name="tvalue" type="number" inputmode="decimal" step="1" value="${t.value ?? 28}"><em data-unit></em></div>
      <div class="sub" data-show="noMotion">連續<input name="tmin" type="number" inputmode="numeric" min="1" max="600" value="${t.minutes ?? 5}">分鐘</div>
      <div class="sub" data-show="door">${sel('tdoor', [['open', '被打開'], ['closed', '被關上']], t.value || 'open')}</div>
      <div class="sub" data-show="time"><input name="tat" type="time" value="${t.at || '07:00'}"></div>
      <div class="sub" data-show="mode">${sel('tmode', Object.entries(MODES), t.value || 'away')}</div>
    </fieldset>
    <fieldset><legend>而且…（可以不設）</legend>
      <label class="field inline"><span>模式</span>${sel('cmode', [['', '不限'], ...Object.entries(MODES)], cMode ? cMode.value : '')}</label>
      <label class="field inline"><span>亮度</span>${sel('clight', [['', '不限'], ['<', '低於'], ['>', '高於']], cLight ? cLight.op : '')}<input name="clightv" type="number" inputmode="numeric" value="${cLight ? cLight.value : 60}"><em class="u-lux">lux</em></label>
      <label class="field inline"><span>主燈</span>${sel('cls', [['', '不限'], ['on', '開著'], ['off', '關著']], cLs ? cLs.value : '')}</label>
      <label class="field inline"><span>時段</span>${sel('cbt', [['', '不限'], ['1', '只在']], cBt ? '1' : '')}<input name="cfrom" type="time" value="${cBt ? cBt.from : '18:00'}"><em class="u-to">到</em><input name="cto" type="time" value="${cBt ? cBt.to : '06:00'}"></label>
    </fieldset>
    <fieldset><legend>就…</legend>
      <label class="field inline"><span>主燈</span>${sel('alight', [['', '不動'], ['on', '打開'], ['off', '關掉']], a('light') ? a('light').value : '')}</label>
      <label class="field inline"><span>風扇</span>${sel('afan', [['', '不動'], ['0', '關掉'], ['30', '低速 30%'], ['60', '中速 60%'], ['70', '70%'], ['100', '高速 100%']], a('fan') ? a('fan').value : '')}</label>
      <label class="field inline"><span>蜂鳴器</span>${sel('abuzz', [['', '不動'], ['beep', '嗶一聲'], ['alarm', '警報'], ['off', '停止']], a('buzzer') ? a('buzzer').value : '')}</label>
      <label class="field inline"><span>模式</span>${sel('amode', [['', '不動'], ...Object.entries(MODES)], a('mode') ? a('mode').value : '')}</label>
      <label class="field inline"><span>通知</span>${sel('anlevel', [['', '不通知'], ['info', '一般'], ['warn', '提醒'], ['critical', '緊急']], a('notify') ? a('notify').level : '')}</label>
      <label class="field"><span>通知內容（{temp}＝溫度、{hum}＝濕度）</span><input name="antext" value="${esc(a('notify') ? a('notify').text : '')}" maxlength="60" placeholder="例如：室溫 {temp}°C，已開風扇"></label>
    </fieldset>
    <p class="form-err" id="formErr" hidden></p>
    <div class="row">
      <button class="btn primary" type="submit">${icon('check')}儲存</button>
      <button class="btn" type="button" data-act="rule-test">${icon('play')}現在試跑</button>
      ${hub.rules.some(x => x.id === r.id) ? `<button class="btn danger" type="button" data-act="rule-delete">${icon('trash')}刪除</button>` : ''}
    </div>
  </form>`;
}
function readRuleForm(f) {
  const v = n => f.elements[n].value;
  const tt = v('ttype'); const trigger = { type: tt };
  if (['temp', 'humidity', 'light'].includes(tt)) { trigger.op = v('top'); trigger.value = Number(v('tvalue')); }
  if (tt === 'noMotion') trigger.minutes = Math.max(1, Number(v('tmin')) || 5);
  if (tt === 'door') trigger.value = v('tdoor');
  if (tt === 'time') trigger.at = v('tat') || '07:00';
  if (tt === 'mode') trigger.value = v('tmode');
  const conds = [];
  if (v('cmode')) conds.push({ type: 'mode', value: v('cmode') });
  if (v('clight')) conds.push({ type: 'light', op: v('clight'), value: Number(v('clightv')) || 0 });
  if (v('cls')) conds.push({ type: 'lightState', value: v('cls') });
  if (v('cbt')) conds.push({ type: 'between', from: v('cfrom'), to: v('cto') });
  const actions = [];
  if (v('alight')) actions.push({ type: 'light', value: v('alight') });
  if (v('afan') !== '') actions.push({ type: 'fan', value: Number(v('afan')) });
  if (v('abuzz')) actions.push({ type: 'buzzer', value: v('abuzz') });
  if (v('amode')) actions.push({ type: 'mode', value: v('amode') });
  if (v('anlevel')) actions.push({ type: 'notify', level: v('anlevel'), text: v('antext').trim() || v('name').trim() });
  return { name: v('name').trim(), trigger, conds, actions };
}
function syncRuleForm(f) {
  const tt = f.elements.ttype.value;
  f.querySelectorAll('[data-show]').forEach(d => d.hidden = !d.dataset.show.split(' ').includes(tt));
  const u = f.querySelector('[data-unit]'); if (u) u.textContent = tt === 'temp' ? '°C' : tt === 'humidity' ? '%' : 'lux';
  // 選「不限」時把後面的數值欄藏起來
  const vis = (el, on) => { el.style.display = on ? '' : 'none'; };
  const lo = !!f.elements.clight.value; vis(f.elements.clightv, lo); vis(f.querySelector('.u-lux'), lo);
  const bt = !!f.elements.cbt.value; vis(f.elements.cfrom, bt); vis(f.elements.cto, bt); vis(f.querySelector('.u-to'), bt);
  const nt = !!f.elements.anlevel.value; vis(f.elements.antext.closest('.field'), nt);
}
function openRule(r) {
  const isNew = !r;
  r = r || { id: 'u-' + Date.now().toString(36), name: '', enabled: true, trigger: { type: 'temp', op: '>', value: 28 }, conds: [], actions: [] };
  openSheet(isNew ? '新增規則' : '編輯規則', ruleForm(r), 'rule');
  const f = $('#ruleForm'); syncRuleForm(f);
  f.addEventListener('change', () => syncRuleForm(f));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = readRuleForm(f), err = $('#formErr');
    const bad = !d.name ? '請幫規則取個名字' : !d.actions.length ? '「就…」至少要選一件事' : (d.trigger.value !== undefined && typeof d.trigger.value === 'number' && isNaN(d.trigger.value)) ? '數值不正確' : '';
    if (bad) { err.textContent = bad; err.hidden = false; return; }
    const old = hub.rules.find(x => x.id === r.id) || {};
    hub.upsertRule({ ...old, id: r.id, enabled: old.enabled ?? true, ...d });
    closeSheet(); toast('ok', '已儲存規則', d.name); renderAll(true);
  });
}

// ------------------------------------------------------------------ 紀錄
let range = '24h';
function historyHtml() {
  const hasDemo = !!(hub.demo || hub.lastDemo);
  const ranges = [['1h', '1 小時'], ['24h', '24 小時'], ['7d', '7 天'], ...(hasDemo ? [['demo', '模擬的一天']] : [])];
  if (range === 'demo' && !hasDemo) range = '24h';
  const acts = range === 'demo' ? (hub.demo || hub.lastDemo).activity : hub.live.activity;
  const [t0, t1] = domain();
  const list = acts.filter(a => a.t >= t0 && a.t <= t1).slice(0, 40);
  return `<div class="chips" role="tablist">${ranges.map(([k, l]) => `<button role="tab" aria-selected="${range === k}" class="chip ${range === k ? 'on' : ''}" data-act="range" data-v="${k}">${l}</button>`).join('')}</div>
  ${range === 'demo' ? `<p class="lead small">這是「模擬一天」記下來的資料（時間軸是模擬的時鐘）。</p>` : !hub.live.minute.temp.length ? `<p class="lead small">App 開著的時候才會記錄；第一次打開，資料會從現在開始累積。</p>` : ''}
  <div class="charts">
    <article class="card chart-card"><header><span class="dot" style="background:${COLORS.temp}"></span><h3>溫度</h3><small>°C · ESP32＋DHT11</small></header><div class="chart-box chart" data-static id="chTemp"></div></article>
    <article class="card chart-card"><header><span class="dot" style="background:${COLORS.hum}"></span><h3>濕度</h3><small>% · ESP32＋DHT11</small></header><div class="chart-box chart" data-static id="chHum"></div></article>
    <article class="card chart-card"><header><span class="dot" style="background:${COLORS.light}"></span><h3>亮度</h3><small>lux · Arduino＋光敏電阻</small></header><div class="chart-box chart" data-static id="chLight"></div></article>
    <article class="card chart-card wide"><header><h3>誰在什麼時候開著</h3><small>色塊＝開著／有人／門開</small></header><div class="chart-box chart" data-static id="chTimeline"></div></article>
  </div>
  <h3 class="sec">事件紀錄</h3>
  ${list.length ? `<ul class="feed card">${list.map(feedItem).join('')}</ul>` : `<div class="card empty">這段時間沒有事件。</div>`}`;
}
function domain() {
  if (range === 'demo') { const d = hub.demo || hub.lastDemo; return [d.start, d.start + 86400000]; }
  // 資料還不滿整段時間時，從第一筆資料開始畫（剛開始用的人不會看到一大片空白）
  const now = Date.now(), span = range === '1h' ? 3600000 : range === '7d' ? 7 * 86400000 : 86400000;
  const first = Math.min(...['temp', 'hum', 'light'].map(m => (hub.live.fine[m][0] || hub.live.minute[m][0] || [now])[0]));
  return [Math.max(now - span, Math.min(first, now - 5 * 60000) - 60000), now];
}
function segmentsFor(key, states, t0, t1, endT) {
  const evs = states.filter(s => s[1] === key).sort((a, b) => a[0] - b[0]);
  const out = []; let cur = null;
  for (const [t, , v] of evs) {
    const onv = key === 'mode' ? v : Number(v);
    if (cur && (onv === 0 || onv !== cur[2])) { cur[1] = t; out.push(cur); cur = null; }
    if (onv && !cur) cur = [t, null, onv];
  }
  if (cur) { cur[1] = endT; out.push(cur); }
  return out.filter(s => s[1] >= t0 && s[0] <= t1);
}
let lastChartDraw = 0;
function drawCharts(force) {
  if (view !== 'history') return;
  if (!force && performance.now() - lastChartDraw < (hub.clock.demo ? 1500 : 5000)) return;
  lastChartDraw = performance.now();
  const [t0, t1] = domain();
  const gap = range === '1h' ? 60000 : range === 'demo' ? 3 * 3600000 : 15 * 60000;
  const thr = (type) => hub.rules.filter(r => r.enabled && r.trigger.type === type && r.trigger.value !== undefined).map(r => ({ v: r.trigger.value, label: `${r.trigger.value}${type === 'temp' ? '°' : type === 'humidity' ? '%' : ''} ${r.name}` }));
  const box = id => document.getElementById(id);
  if (!box('chTemp')) return;
  lineChart(box('chTemp'), { points: hub.series('temp', range), color: COLORS.temp, unit: '°C', xDomain: [t0, t1], thresholds: thr('temp'), gap, step: true, decimals: 1, label: '溫度折線圖' });
  lineChart(box('chHum'), { points: hub.series('hum', range), color: COLORS.hum, unit: '%', xDomain: [t0, t1], thresholds: thr('humidity'), gap, step: true, decimals: 0, label: '濕度折線圖' });
  lineChart(box('chLight'), { points: hub.series('light', range), color: COLORS.light, unit: ' lux', xDomain: [t0, t1], gap, floor: 0, minSpan: 20, decimals: 0, label: '亮度折線圖' });
  const states = hub.statesIn(range);
  const endT = range === 'demo' ? (hub.demo ? hub.clock.simMs : t1) : Date.now();
  timeline(box('chTimeline'), {
    xDomain: [t0, t1], rows: [
      { label: '有人活動', color: '#00a888', segments: segmentsFor('motion', states, t0, t1, endT) },
      { label: '門開著', color: '#ec4647', segments: segmentsFor('door', states, t0, t1, endT) },
      { label: '主燈', color: '#f2a600', segments: segmentsFor('light', states, t0, t1, endT) },
      { label: '風扇', color: '#257de0', segments: segmentsFor('fan', states, t0, t1, endT), fade: true, fmt: v => v + '%' },
      { label: '蜂鳴器', color: '#6a4ce2', segments: segmentsFor('buzzer', states, t0, t1, endT) },
      { label: '外出模式', color: '#8a8f98', segments: segmentsFor('mode', states, t0, t1, endT).filter(s => s[2] === 'away'), fmt: () => '外出' },
    ],
  });
}

// ------------------------------------------------------------------ 通知
function alertsHtml() {
  const L = hub.alerts;
  const lvl = { info: ['info', '一般'], warn: ['alert', '提醒'], critical: ['alert', '緊急'] };
  return `<div class="row end">${L.length ? `<button class="btn ghost small" data-act="alerts-clear">${icon('trash')}清除全部</button>` : ''}</div>
  ${L.length ? `<ul class="alerts">${L.map(a => `<li class="card alert-item lv-${a.level} ${a.read ? '' : 'unread'}" data-key="${a.id}">
    <span class="a-ic">${icon(lvl[a.level][0])}</span>
    <div><b>${esc(a.body)}</b><small>${lvl[a.level][1]} · ${esc(a.title)}${a.demo ? ' · 模擬一天' : ''}</small></div>
    <time>${a.demo ? '模擬 ' + hhmm(a.t) : new Date(a.real).toDateString() === new Date().toDateString() ? hhmm(a.real) : `${new Date(a.real).getMonth() + 1}/${new Date(a.real).getDate()} ${hhmm(a.real)}`}</time></li>`).join('')}</ul>`
    : `<div class="card empty big">${icon('bell')}<b>沒有通知</b><span>規則觸發「通知」或發生警報時，會出現在這裡。</span></div>`}`;
}

// ------------------------------------------------------------------ 裝置
let trafficSeen = {};
broker.onTraffic(e => { if (e.kind === 'pub') trafficSeen[e.from] = performance.now(); });
const recent = (id) => performance.now() - (trafficSeen[id] || 0) < 600;
function devicesHtml() {
  const on = hub.online(), ar = arduino.state, local = /^(127\.|localhost)/.test(location.hostname);
  const gp = (b) => pi.gpio[b] || {};
  const nodes = pi.live ? Object.values(pi.live) : [];
  const traffic = broker.log.filter(e => e.kind === 'pub').slice(-14).reverse();
  return `<p class="lead">三塊開發板各司其職，彼此只透過 <b>MQTT</b>（像布告欄：發佈到「主題」，有訂閱的人就收到）溝通。App 本身也只是訂閱者之一。</p>
  <div class="arch card" aria-label="系統架構圖">
    <div class="node n-ard ${on.arduino ? 'ok' : 'bad'}"><b>Arduino Uno</b><small>光敏電阻 → A0</small></div>
    <div class="lnk l-usb"><span>USB 序列埠 9600 bps</span></div>
    <div class="node n-pi ${on.pi ? 'ok' : 'bad'} ${recent('pi-gateway') ? 'pulse' : ''}"><b>樹莓派 4B</b><small>Node-RED＋MQTT broker・PIR・門磁・風扇・蜂鳴器</small></div>
    <div class="lnk l-wifi"><span>Wi-Fi・MQTT</span></div>
    <div class="node n-esp ${on.esp32 ? 'ok' : 'bad'} ${recent('ESP32Client') ? 'pulse' : ''}"><b>ESP32</b><small>DHT11 溫濕度・GPIO12 主燈</small></div>
    <div class="lnk l-app v"><span>MQTT</span></div>
    <div class="node n-app ${recent('smartroom-app') ? 'pulse' : ''}"><b>這個 App</b><small>自動化・紀錄・通知</small></div>
  </div>
  <div class="dev-grid">
    <article class="card dev">
      <header><span class="led ${on.esp32 ? 'ok' : 'bad'}"></span><h3>ESP32（氣候＋主燈節點）</h3></header>
      <dl>
        <dt>Wi-Fi</dt><dd>${esc(esp32.wifi)}</dd>
        <dt>MQTT</dt><dd>${esp32.client && esp32.client.connected() ? 'ESP32Client 已連線，訂閱 esp32/output' : '未連線'}</dd>
        <dt>DHT11（GPIO15）</dt><dd>${world.s.dhtOk ? `已讀 ${esp32.dhtReads} 次` : '<span class="bad-t">讀取失敗（接觸不良）</span>'}</dd>
        <dt>GPIO12 主燈</dt><dd>${esp32.gpio[12] ? '<b class="hi">HIGH</b>（繼電器吸合，燈亮）' : 'LOW（燈暗）'}</dd>
      </dl>
      <div class="serial" aria-label="ESP32 序列埠監控">${esp32.serial.slice(-7).map(l => `<div>${esc(l[1])}</div>`).join('')}</div>
      <small class="src">程式流程依書 4.5 作者範例 esp32_node-red_mqtt：主題 esp32/temperature、esp32/humidity、esp32/output 都相同</small>
    </article>
    <article class="card dev">
      <header><span class="led ${on.arduino ? 'ok' : 'bad'}"></span><h3>Arduino Uno（光線節點）</h3></header>
      <dl>
        <dt>處理器</dt><dd>ATmega328P 16 MHz，逐條指令模擬（avr8js）</dd>
        <dt>執行速度</dt><dd>${ar.speed ? Math.round(ar.speed * 100) + '%（100%＝跟真的板子一樣快）' : '啟動中…'}</dd>
        <dt>序列埠</dt><dd>${ar.baud ? Math.round(ar.baud) + ' bps（韌體設 9600）' : '–'}，已送 ${ar.txBytes} bytes</dd>
        <dt>A0 電壓</dt><dd>${luxToVolts(world.lux).toFixed(2)} V → analogRead ≈ ${Math.round(luxToVolts(world.lux) / 5 * 1023)}</dd>
        <dt>L 燈（D13）</dt><dd><span class="led small ${ar.d13 ? 'ok' : ''}"></span> 每送一筆閃一下，共 ${ar.d13Blinks} 次</dd>
      </dl>
      <div class="serial">${ar.lines.slice(-5).map(l => `<div>${esc(l)}</div>`).join('') || '<div>等待資料…</div>'}</div>
      <small class="src">跑的是用 avr-gcc 編出來的真韌體 <a href="firmware/arduino_light.ino" target="_blank" rel="noopener">arduino_light.ino</a>（<a href="firmware/arduino_light.ino.hex" target="_blank" rel="noopener">.hex</a>），做法同書 2.6、2.9：Serial → 樹莓派</small>
    </article>
    <article class="card dev">
      <header><span class="led ${on.pi ? 'ok' : 'bad'}"></span><h3>樹莓派 4B（閘道器）</h3></header>
      <dl>
        <dt>GPIO17 PIR</dt><dd>${pi.readInput(17) ? '<b class="hi">1</b> 有人' : '0'}</dd>
        <dt>GPIO27 門磁</dt><dd>${pi.readInput(27) ? '<b class="hi">1</b> 門開' : '0 門關'}</dd>
        <dt>GPIO18 PWM</dt><dd>佔空比 ${gp(18).duty || 0}%（${gp(18).freq || 100} Hz）→ 風扇</dd>
        <dt>GPIO23</dt><dd>${gp(23).value ? '<b class="hi">HIGH</b> 蜂鳴器響' : 'LOW'}</dd>
        <dt>broker</dt><dd>${broker.running ? `埠 ${broker.port}，${broker.clients.size} 個連線，已轉送 ${broker.stats.messages} 則` : '未啟動'}</dd>
      </dl>
      <div class="flow-nodes" aria-label="Node-RED 流程節點">${nodes.map(n => `<div class="fnode"><span class="led small ${n.status ? n.status.fill === 'green' ? 'ok' : 'bad' : ''}"></span><code>${esc(n.type)}</code><span>${esc(n.name || (n.def.topic || ''))}</span><em>${esc(n.status ? n.status.text : '')}</em></div>`).join('')}</div>
      <small class="src">執行標準 Node-RED 流程檔 <a href="flows/pi-gateway.json" target="_blank" rel="noopener">pi-gateway.json</a>（可匯入真的 Node-RED）；節點用法同書 2.1、2.5、4.4</small>
    </article>
    <article class="card dev">
      <header><h3>MQTT 即時流量</h3></header>
      <ol class="traffic">${traffic.map(e => `<li><time>${hhmm(e.t)}:${String(new Date(e.t).getSeconds()).padStart(2, '0')}</time><code>${esc(e.topic)}</code><b>${esc(e.payload)}</b><small>${esc(e.from)}</small></li>`).join('')}</ol>
    </article>
  </div>
  <article class="card note">
    <h3>換成真的硬體會怎樣？</h3>
    <p>主題名稱、訊息格式、Node-RED 流程、Arduino 韌體都跟真的裝置相同。把流程檔匯入樹莓派上的 Node-RED、把韌體燒進 Arduino、ESP32 照書 4.5 的程式燒錄，它們就會發佈同樣的訊息；差別只在這個網頁版把 broker 放在瀏覽器裡，要接真的裝置需要一個 WebSocket 版的 MQTT broker。</p>
    ${local ? '' : ''}
  </article>`;
}

// ------------------------------------------------------------------ 模擬環境（抽屜）
function envHtml() {
  const s = world.s;
  const row = (act, label, sub, checked, ic) => `<label class="env-row"><span class="env-ic">${icon(ic)}</span><span><b>${label}</b><small>${sub}</small></span><span class="switch"><input type="checkbox" data-act="${act}" ${checked ? 'checked' : ''}><span></span></span></label>`;
  const hs = hub.sensors;
  return `<div class="env-status" aria-label="App 目前看到的">
    <span>${icon('thermo')}${hs.temp ?? '--'}°</span><span>${icon('drop')}${hs.hum ?? '--'}%</span><span>${icon('sun')}${hs.light ?? '--'}</span>
    <span class="${hub.lightOn ? 'on' : ''}">${icon('bulb')}${hub.lightOn ? '開' : '關'}</span><span class="${hub.fanDuty ? 'on' : ''}">${icon('fan')}${hub.fanDuty}%</span>${hub.buzzerOn ? `<span class="on bad">${icon('speaker')}響</span>` : ''}
  </div>
  <p class="lead small">這裡是「真實世界」。改變房間，看感測器怎麼讀到、規則怎麼反應。App 本身看不到這裡，只看得到裝置傳來的 MQTT 訊息。</p>
  <div class="env-list">
    ${row('env-present', '有人在房間', s.present ? '人體感測器會不時偵測到動作' : '房間沒人', s.present, 'walk')}
    ${row('env-awake', '醒著', s.awake ? '走來走去' : '睡著了，幾乎不動', s.awake, 'sun')}
    ${row('env-door', '房門打開', s.door ? '門磁分開（GPIO27 = 1）' : '門磁貼合（GPIO27 = 0）', s.door, 'door')}
    ${row('env-curtains', '窗簾拉開', s.curtains ? '日光照進來' : '擋住大部分日光', s.curtains, 'curtain')}
    ${row('env-dht', 'DHT11 接線正常', s.dhtOk ? 'ESP32 讀得到溫濕度' : '模擬接觸不良：讀取失敗', s.dhtOk, 'plug')}
  </div>
  <button class="btn wide" data-act="env-wave">${icon('hand')}在感測器前揮手</button>
  <div class="env-slider"><div><b>室溫</b><output>${s.roomT.toFixed(1)}°C</output></div><input type="range" min="12" max="36" step="0.5" value="${s.roomT.toFixed(1)}" data-act="env-temp" aria-label="室溫"></div>
  <div class="env-slider"><div><b>濕度</b><output>${Math.round(s.roomH)}%</output></div><input type="range" min="25" max="95" step="1" value="${Math.round(s.roomH)}" data-act="env-hum" aria-label="濕度"></div>
  <div class="env-slider"><div><b>天色</b><output>${s.sunOverride === null ? '跟著時間（' + Math.round(world.sun * 100) + '%）' : Math.round(s.sunOverride * 100) + '%'}</output></div>
    <input type="range" min="0" max="100" step="1" value="${Math.round(world.sun * 100)}" data-act="env-sun" aria-label="天色">
    ${s.sunOverride !== null ? `<button class="btn ghost small" data-act="env-sun-auto">${icon('clock')}改回跟著時間</button>` : ''}</div>
  <div class="env-weather"><b>今天天氣</b><div class="chips">${Object.entries(WEATHER).map(([k, w]) => `<button class="chip ${s.weather === k ? 'on' : ''}" data-act="env-weather" data-v="${k}">${w.label}</button>`).join('')}</div><small>室外現在約 ${world.outT.toFixed(1)}°C；會慢慢影響室溫</small></div>
  <details class="env-raw"><summary>感測器腳位上的原始訊號</summary>
    <dl><dt>DHT11 → ESP32</dt><dd>${s.dhtOk ? `${Math.floor(s.roomT)}°C / ${Math.floor(s.roomH)}%（只有整數）` : '沒有回應'}</dd>
    <dt>光敏電阻 → Arduino A0</dt><dd>${luxToVolts(world.lux).toFixed(2)} V（${Math.round(world.lux)} lux）</dd>
    <dt>PIR → 樹莓派 GPIO17</dt><dd>${pi.readInput(17) ? '3.3 V' : '0 V'}</dd>
    <dt>門磁 → 樹莓派 GPIO27</dt><dd>${pi.readInput(27) ? '3.3 V（門開）' : '0 V（門關）'}</dd></dl>
  </details>`;
}

// ------------------------------------------------------------------ 抽屜（sheet）
let sheetKind = null;
function openSheet(title, html, kind) {
  sheetKind = kind;
  $('#sheetTitle').textContent = title; $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false; $('#scrim').hidden = false;
  $('#sheet').classList.toggle('env', kind === 'env'); $('#scrim').classList.toggle('env', kind === 'env');
  document.body.classList.toggle('env-open', kind === 'env');
  requestAnimationFrame(() => { $('#sheet').classList.add('open'); $('#scrim').classList.add('open'); });
  if (kind !== 'env' || innerWidth < 980) document.body.classList.add('sheet-open');
}
function closeSheet() {
  sheetKind = null; $('#sheet').classList.remove('open'); $('#scrim').classList.remove('open');
  document.body.classList.remove('sheet-open', 'env-open');
  setTimeout(() => { if (!sheetKind) { $('#sheet').hidden = true; $('#scrim').hidden = true; $('#sheetBody').innerHTML = ''; } }, 250);
}

// ------------------------------------------------------------------ 通知小卡（toast）
function toast(level, title, body) {
  const box = $('#toasts');
  const t = document.createElement('div');
  t.className = `toast lv-${level}`;
  t.innerHTML = `<span class="a-ic">${icon(level === 'ok' ? 'check' : level === 'info' ? 'bolt' : 'alert')}</span><div><b>${esc(title)}</b>${body ? `<small>${esc(body)}</small>` : ''}</div>`;
  t.addEventListener('click', () => t.remove());
  box.prepend(t);
  while (box.children.length > 3) box.lastChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, level === 'critical' ? 8000 : 4200);
}
hub.onChange((kind, d) => {
  if (kind === 'alert') toast(d.level, d.body, d.title);
  else if (kind === 'rule' && !d.actions.some(a => a.type === 'notify')) toast('info', '自動化：' + d.name, d.actions.map(describeAction).join('、'));
  if (kind === 'rules' || kind === 'rule' || kind === 'alert' || kind === 'alerts' || kind === 'mode') renderAll(true);
});

// ------------------------------------------------------------------ 模擬一天
let demo = null;
function startDemo() {
  if (hub.clock.demo) return;
  closeSheet();
  prefs.welcomed = true; savePrefs();
  const d = new Date(); d.setHours(0, 0, 0, 0);
  hub.beginDemo(d.getTime());
  demo = { idx: 0, say: '', savedWorld: { ...world.s }, startReal: performance.now() };
  Object.assign(world.s, { weather: 'hot', roomT: 25, roomH: 64, present: true, awake: false, door: false, curtains: true, sunOverride: null, dhtOk: true });
  if (hub.lightOn) hub.setLight(false, '劇本');
  if (hub.fanDuty) hub.setFan(0, '劇本');
  hub.mode = 'home'; hub.setMode('sleep', '劇本：深夜');
  go('home');
  renderAll(true);
}
function runScript() {
  const h = (hub.clock.simMs - hub.demo.start) / 3600000;
  while (demo.idx < DAY_SCRIPT.length && DAY_SCRIPT[demo.idx].h <= h) {
    const e = DAY_SCRIPT[demo.idx++];
    if (e.say) demo.say = e.say;
    const s = world.s;
    switch (e.act) {
      case 'nightWalk': world.wave(); setTimeout(() => world.wave(), 600); break;
      case 'wake': s.awake = true; break;
      case 'shower': s.roomH = Math.min(95, s.roomH + 12); break;
      case 'leave': s.door = true; s.present = false; break;
      case 'doorClose': s.door = false; break;
      case 'away': hub.setMode('away', '她在手機上按「外出」'); break;
      case 'intrude': s.door = true; break;
      case 'intrudeEnd': s.door = false; break;
      case 'arrive': hub.setMode('home', '她在手機上按「我回家了」'); s.door = true; s.present = true; s.awake = true; break;
      case 'curtains': s.curtains = false; break;
      case 'sleep': s.awake = false; break;
    }
  }
}
function finishDemo(completed) {
  if (!hub.clock.demo) return;
  const d = hub.demo;
  const fired = d.activity.filter(a => a.kind === 'rule').reverse();
  const saved = demo ? demo.savedWorld : null;
  hub.endDemo(completed);
  if (saved) Object.assign(world.s, saved, { door: false });
  if (hub.buzzerOn) hub.buzzer('off', '劇本結束');
  demo = null;
  renderAll(true);
  if (completed) {
    openSheet('這一天，自動化幫你做了 ' + fired.length + ' 件事', `
      <ul class="feed">${fired.map(a => `<li class="feed-item k-rule"><span class="feed-ic">${icon('bolt')}</span><div><b>${esc(a.text)}</b><small>${esc(a.by)}</small></div><time>${hhmm(a.t)}</time></li>`).join('')}</ul>
      <div class="row"><button class="btn primary" data-act="see-demo-charts">${icon('chart')}看這一天的圖表</button><button class="btn" data-act="sheet-close">回到現在</button></div>`, 'summary');
  } else toast('info', '已停止模擬', '回到現在的房間');
}
function demoBarHtml() {
  if (!hub.clock.demo || !demo) return '';
  const p = Math.min(1, (hub.clock.simMs - hub.demo.start) / 86400000);
  const h = new Date(hub.clock.simMs).getHours();
  const ic = h < 6 || h >= 18 ? 'moon' : 'sun';
  return `<div class="demo-inner"><span class="demo-ic">${icon(ic)}</span>
    <div class="demo-text"><small>模擬一天</small><b>${hhmm(hub.clock.simMs)}</b><span>${esc(demo.say)}</span></div>
    <button class="btn small" data-act="demo-stop">${icon('stop')}停止</button></div>
    <div class="demo-progress"><i style="width:${(p * 100).toFixed(1)}%"></i></div>`;
}

// ------------------------------------------------------------------ 畫面更新
function subline() {
  const t = hub.now(), d = new Date(t);
  const wd = '日一二三四五六'[d.getDay()];
  return hub.clock.demo ? `模擬中 · ${hhmm(t)} · 室外 ${Math.round(world.outT)}°C`
    : `星期${wd} ${d.getMonth() + 1}/${d.getDate()} · ${hhmm(t)} · ${icon(modeIcon[hub.mode], 'tiny')}${MODES[hub.mode]}模式`;
}
let lastSpark = 0;
function renderAll(force) {
  morph($('#sideNav'), navHtml());
  morph($('#tabbar'), navHtml());
  morph($('#subline'), subline());
  const bar = $('#demoBar'); const bh = demoBarHtml(); bar.hidden = !bh; morph(bar, bh);
  document.body.classList.toggle('demo-on', hub.clock.demo);
  const v = $('#view-' + view);
  if (view === 'home') {
    morph(v, homeHtml());
    if (force || performance.now() - lastSpark > 3000) {
      lastSpark = performance.now();
      const pts = hub.clock.demo ? hub.series('temp', 'demo') : hub.series('temp', '1h');
      const sp = document.getElementById('sparkTemp'); if (sp) sparkline(sp, pts, COLORS.temp);
    }
  } else if (view === 'auto') morph(v, autoHtml());
  else if (view === 'history') { morph(v, historyHtml()); drawCharts(force); }
  else if (view === 'alerts') morph(v, alertsHtml());
  else if (view === 'devices') morph(v, devicesHtml());
  if (sheetKind === 'env') morph($('#sheetBody'), envHtml());
}

// ------------------------------------------------------------------ 事件
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-go]');
  if (g) { go(g.dataset.go); return; }
  const b = e.target.closest('[data-act]');
  if (!b || b.tagName === 'INPUT') return;
  const a = b.dataset.act, v = b.dataset.v;
  switch (a) {
    case 'mode': hub.setMode(v); break;
    case 'light': { const want = !hub.lightOn; cmdPending('light', want); hub.setLight(want); break; }
    case 'fan': { const want = hub.fanDuty ? 0 : (prefs.fanLast || 60); cmdPending('fan', want); hub.setFan(want); break; }
    case 'fan-speed': { const want = Number(v); prefs.fanLast = want; savePrefs(); cmdPending('fan', want); hub.setFan(want); break; }
    case 'buzzer-beep': hub.buzzer('beep'); break;
    case 'buzzer-off': hub.buzzer('off'); break;
    case 'welcome-ok': prefs.welcomed = true; savePrefs(); break;
    case 'demo-start': startDemo(); break;
    case 'demo-stop': finishDemo(false); break;
    case 'see-demo-charts': closeSheet(); range = 'demo'; go('history'); break;
    case 'sheet-close': closeSheet(); break;
    case 'rule-new': openRule(null); break;
    case 'rule-edit': openRule(JSON.parse(JSON.stringify(hub.rules.find(r => r.id === b.dataset.id)))); break;
    case 'rule-test': {
      const f = $('#ruleForm'); const d = readRuleForm(f);
      if (!d.actions.length) { const err = $('#formErr'); err.textContent = '「就…」至少要選一件事'; err.hidden = false; return; }
      hub.fire({ id: f.dataset.id, name: d.name || '試跑', ...d }, true); break;
    }
    case 'rule-delete': {
      const id = $('#ruleForm').dataset.id; const r = hub.rules.find(x => x.id === id);
      if (confirm(`刪除「${r ? r.name : ''}」？`)) { hub.deleteRule(id); closeSheet(); toast('ok', '已刪除規則', r ? r.name : ''); }
      break;
    }
    case 'rules-reset': if (confirm('把規則恢復成預設的 8 條？你自己新增或修改的會被取代。')) { hub.resetRules(); toast('ok', '已恢復預設規則'); } break;
    case 'range': range = v; renderAll(true); drawCharts(true); break;
    case 'alerts-clear': if (confirm('清除所有通知？')) hub.clearAlerts(); break;
    case 'env-wave': world.wave(); toast('ok', '揮手了', '看看人體感測器'); break;
    case 'env-sun-auto': world.s.sunOverride = null; break;
    case 'env-weather': world.s.weather = v; break;
  }
  renderAll(true);
});
document.addEventListener('change', (e) => {
  const t = e.target; const a = t.dataset && t.dataset.act; if (!a) return;
  const s = world.s;
  if (a === 'rule-toggle') { const r = hub.rules.find(x => x.id === t.dataset.id); r.enabled = t.checked; hub.saveRules(); toast('ok', `${r.name}`, t.checked ? '已啟用' : '已暫停'); }
  else if (a === 'env-present') s.present = t.checked;
  else if (a === 'env-awake') s.awake = t.checked;
  else if (a === 'env-door') s.door = t.checked;
  else if (a === 'env-curtains') s.curtains = t.checked;
  else if (a === 'env-dht') s.dhtOk = t.checked;
  renderAll(true);
});
document.addEventListener('input', (e) => {
  const t = e.target; const a = t.dataset && t.dataset.act; if (!a) return;
  const s = world.s, val = Number(t.value);
  if (a === 'env-temp') s.roomT = val;
  else if (a === 'env-hum') s.roomH = val;
  else if (a === 'env-sun') s.sunOverride = val / 100;
  const out = t.parentElement.querySelector('output');
  if (out) out.textContent = a === 'env-temp' ? val.toFixed(1) + '°C' : a === 'env-hum' ? val + '%' : val + '%';
});
for (const ev of ['pointerdown', 'touchstart']) document.addEventListener(ev, (e) => { if (e.target.type === 'range') e.target.setAttribute('data-dragging', ''); }, { passive: true });
for (const ev of ['pointerup', 'touchend', 'change']) document.addEventListener(ev, (e) => { if (e.target.type === 'range') setTimeout(() => e.target.removeAttribute('data-dragging'), 300); }, { passive: true });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheetKind) closeSheet(); if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button][data-go]')) go(e.target.dataset.go); });
$('#btnEnv').addEventListener('click', () => { openSheet('模擬環境', envHtml(), 'env'); });
$('#envIcon').innerHTML = icon('flask');
$('#sheetClose').innerHTML = icon('x');
$('#sheetClose').addEventListener('click', closeSheet);
$('#scrim').addEventListener('click', closeSheet);
window.addEventListener('hashchange', () => go(location.hash.slice(1) || 'home', false));
window.addEventListener('resize', () => { if (view === 'history') drawCharts(true); });

// ------------------------------------------------------------------ 主迴圈
let lastT = performance.now(), lastRender = 0, lastPersist = performance.now();
function loop() {
  const n = performance.now();
  const dt = Math.min((n - lastT) / 1000, 1); lastT = n;
  let dtSim = dt;
  if (hub.clock.demo && demo) {
    const h = world.hourOf(hub.clock.simMs);
    dtSim = dt * 3600 / demoSecondsPerHour(h);
    hub.clock.simMs += dtSim * 1000;
    runScript();
    if (hub.clock.simMs >= hub.demo.start + 86400000 - 1000) { hub.clock.simMs = hub.demo.start + 86400000 - 1000; finishDemo(true); }
  }
  world.tick(dtSim, hub.now(), hub.clock.demo);
  hub.evaluate();
  hub.snapshotStates();
  if (n - lastRender > 450) { lastRender = n; renderAll(false); }
  if (n - lastPersist > 20000) { lastPersist = n; hub.persist(); }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hub.persist(); arduino.stop(); }
  else { lastT = performance.now(); arduino.start(); renderAll(true); }
});
window.addEventListener('pagehide', () => hub.persist());

async function boot() {
  try {
    await pi.loadFlow('flows/pi-gateway.json');
    hub.connect();
    esp32.start();
    await arduino.boot('firmware/arduino_light.ino.hex');
  } catch (e) {
    toast('critical', '啟動失敗', e.message);
    console.error(e);
  }
  go(location.hash.slice(1) || 'home', false);
  setInterval(loop, 200);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
