// 虛擬 Arduino Uno（Web Worker）：用 avr8js（ATmega328P 指令級模擬器）逐條執行 avr-gcc 編出來的真韌體 .hex
// 跟本機版 vpi/arduino-uno.js 同一套做法，只是搬到瀏覽器背景執行緒，畫面不會卡。
import * as avr from '../lib/avr8js/index.js';

const F_CPU = 16e6;
let cpu, usart, adc, portB, baud = 0, txBytes = 0, t0 = 0, running = false, timer = null;
let txBuf = [], lastPost = 0, d13 = false, d13Blinks = 0;

function load(hex) {
  const prog = new Uint8Array(0x8000);
  for (const line of hex.split(/\r?\n/)) {
    if (!line.startsWith(':')) continue;
    const n = parseInt(line.substr(1, 2), 16), addr = parseInt(line.substr(3, 4), 16), type = parseInt(line.substr(7, 2), 16);
    if (type === 0) for (let i = 0; i < n; i++) prog[addr + i] = parseInt(line.substr(9 + i * 2, 2), 16);
  }
  cpu = new avr.CPU(new Uint16Array(prog.buffer));
  new avr.AVRTimer(cpu, avr.timer0Config); new avr.AVRTimer(cpu, avr.timer1Config); new avr.AVRTimer(cpu, avr.timer2Config);
  portB = new avr.AVRIOPort(cpu, avr.portBConfig);
  new avr.AVRIOPort(cpu, avr.portCConfig); new avr.AVRIOPort(cpu, avr.portDConfig);
  usart = new avr.AVRUSART(cpu, avr.usart0Config, F_CPU);
  adc = new avr.AVRADC(cpu, avr.adcConfig);
  adc.channelValues[0] = 2.5;                       // A0：光敏電阻分壓電路的電壓（主執行緒依房間亮度更新）
  usart.onConfigurationChange = () => {
    const d = cpu.data, c = avr.usart0Config;
    const ubrr = (d[c.UBRRH] << 8) | d[c.UBRRL], u2x = (d[c.UCSRA] & 2) ? 1 : 0;
    baud = F_CPU / ((u2x ? 8 : 16) * (ubrr + 1));
  };
  usart.onByteTransmit = b => { txBytes++; txBuf.push(b); };
  portB.addListener(() => { const v = portB.pinState(5) === avr.PinState.High; if (v && !d13) d13Blinks++; d13 = v; });
}

function tick() {
  const wall = (performance.now() - t0) / 1000;
  const target = Math.min(wall * F_CPU, cpu.cycles + F_CPU * 0.05);   // 一次最多補 0.05 秒，跟不上就變慢（不會卡死）
  while (cpu.cycles < target) { avr.avrInstruction(cpu); cpu.tick(); }
  const now = performance.now();
  if (txBuf.length || now - lastPost > 400) {
    postMessage({ type: 'tick', bytes: txBuf.length ? Uint8Array.from(txBuf) : null, baud, txBytes, simSeconds: cpu.cycles / F_CPU, speed: (cpu.cycles / F_CPU) / Math.max(wall, 1e-6), d13, d13Blinks });
    txBuf = []; lastPost = now;
  }
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'load') { load(m.hex); postMessage({ type: 'loaded' }); }
  else if (m.type === 'start') {
    if (running) return; running = true;
    // 暫停後繼續：讓牆上時鐘接著模擬時間走，不要一口氣補跑
    t0 = performance.now() - (cpu.cycles / F_CPU) * 1000;
    timer = setInterval(tick, 10);
  } else if (m.type === 'stop') { running = false; clearInterval(timer); }
  else if (m.type === 'a0') { if (adc) adc.channelValues[0] = Math.max(0, Math.min(5, m.v)); }
};
