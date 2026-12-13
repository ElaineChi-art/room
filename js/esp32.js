// 虛擬 ESP32：一層很薄的 Arduino API（Serial、WiFi、PubSubClient、SimpleDHT11、GPIO、delay），
// 上面跑「氣候＋主燈節點」程式 —— 依書 4.5 作者範例（esp32_node-red_mqtt.ino）的流程逐段改寫成 JavaScript：
//   setup：開序列埠 → GPIO12 設輸出 → 連 Wi-Fi → 設定 MQTT 伺服器與回呼函式
//   loop ：讀 DHT11 → 沒連線就 reconnect（連上後訂閱 esp32/output）→ 發佈 esp32/temperature、esp32/humidity → 等 2 秒
//   callback：收到 esp32/output 的 "on"／"off" → GPIO12 HIGH／LOW（這裡 GPIO12 接主燈的繼電器）
// 主題、Client ID、訊息格式（"25.00"）都跟作者程式一樣，所以換成真的 ESP32＋作者 .ino 也能直接接上這個 App。

const HIGH = 1, LOW = 0, OUTPUT = 'OUTPUT';
const WL_CONNECTED = 3, WL_DISCONNECTED = 6;

export class ESP32 {
  constructor(broker, world) {
    this.broker = broker; this.world = world;
    this.gpio = {}; this.mode = {};
    this.serial = [];                 // 序列埠監控視窗
    this.wifi = '未開機';
    this.listeners = new Set();
    this.running = false; this.t0 = performance.now();
    this.dhtReads = 0; this.dhtFails = 0;
    this._buildApi();
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit() { for (const fn of this.listeners) fn(this); }

  _buildApi() {
    const self = this;
    let line = '';
    const out = (s) => {
      line += s;
      const parts = line.split('\n');
      line = parts.pop();
      for (const p of parts) { self.serial.push([Date.now(), p]); if (self.serial.length > 80) self.serial.shift(); }
      self._emit();
    };
    this.Serial = {
      begin(b) { self.baud = b; },
      print(x) { out(String(x)); },
      println(x = '') { out(String(x) + '\n'); },
    };
    this.millis = () => Math.floor(performance.now() - self.t0);
    this.delay = (ms) => new Promise(r => { self._wake = r; self._sleep = setTimeout(r, ms); });
    this.pinMode = (pin, m) => { self.mode[pin] = m; };
    this.digitalWrite = (pin, v) => { self.gpio[pin] = v ? 1 : 0; self._emit(); };
    // Wi-Fi：沒有真的無線電，約 0.8 秒後「連上」
    let wifiSt = WL_DISCONNECTED, wifiT = 0;
    this.WiFi = {
      mode() {},
      begin(ssid) { self.wifi = `連線中「${ssid}」`; wifiSt = WL_DISCONNECTED; wifiT = performance.now(); self._emit(); },
      status() {
        if (wifiSt !== WL_CONNECTED && performance.now() - wifiT > 800) { wifiSt = WL_CONNECTED; self.wifi = '已連線'; self._emit(); }
        return wifiSt;
      },
      localIP() { return '192.168.1.23'; },
    };
    // DHT11：向房間（物理模型）要溫濕度；DHT11 只有整數
    this.SimpleDHT11 = class {
      constructor(pin) { this.pin = pin; }
      read() {
        self.dhtReads++;
        const r = self.world.dht11();
        if (!r) { self.dhtFails++; return { err: 0x10 }; }             // SimpleDHTErrStartLow：感測器沒接好
        return { err: 0, temperature: Math.max(0, Math.min(255, Math.floor(r.t))), humidity: Math.max(0, Math.min(255, Math.floor(r.h))) };
      }
    };
    // PubSubClient：跟官方函式庫同名的方法
    this.PubSubClient = class {
      constructor() { this.c = null; this.cb = null; this.inbox = []; this._state = -1; }
      setServer(host, port) { this.host = host; this.port = port; }
      setCallback(cb) { this.cb = cb; }
      connect(id) {
        try {
          this.c = self.broker.connect(id);
          this.c.onMessage = (t, p) => this.inbox.push([t, p]);
          this._state = 0; return true;
        } catch (e) { this._state = -2; return false; }          // MQTT_CONNECT_FAILED
      }
      connected() { return !!(this.c && this.c.connected); }
      state() { return this._state; }
      subscribe(t) { return this.c.subscribe(t, 0); }
      publish(t, p) { return this.connected() && this.c.publish(t, p, { qos: 0 }); }
      loop() {                                                    // 處理收到的訊息 → 呼叫回呼函式
        while (this.inbox.length) { const [t, p] = this.inbox.shift(); this.cb && this.cb(t, p); }
        return this.connected();
      }
    };
  }

  // ---------------------------------------------------------------- 節點程式（依作者 4.5 範例改寫）
  async run() {
    const { Serial, WiFi, delay, pinMode, digitalWrite, SimpleDHT11, PubSubClient } = this;
    const self = this;
    const ledPin = 12;                    // GPIO12 → 主燈繼電器
    const pinDHT = 15;                    // GPIO15 → DHT11 DATA
    const dht11 = new SimpleDHT11(pinDHT);
    const ssid = 'MyHome-2.4G';
    const mqtt_server = '192.168.1.10';   // 樹莓派閘道器（broker）
    const client = new PubSubClient();
    this.client = client;

    function callback(topic, message) {
      Serial.print('message arrived, topic: '); Serial.print(topic); Serial.print('. message: ');
      Serial.print(message);
      if (topic === 'esp32/output') {
        if (message === 'on') { Serial.println('on'); digitalWrite(ledPin, HIGH); }
        else if (message === 'off') { Serial.println('off'); digitalWrite(ledPin, LOW); }
        else Serial.println('');
      } else Serial.println('');
    }
    async function reconnect() {
      while (self.running && !client.connected()) {
        Serial.print('connecting…');
        if (client.connect('ESP32Client')) {
          Serial.println('connected');
          client.subscribe('esp32/output');
        } else {
          Serial.print('connect failed, status code:'); Serial.print(client.state());
          Serial.println('connect again in 5 seconds...');
          await delay(5000);
        }
      }
    }
    // setup()
    Serial.begin(9600);
    pinMode(ledPin, OUTPUT); digitalWrite(ledPin, LOW);
    WiFi.mode('WIFI_STA'); WiFi.begin(ssid);
    while (WiFi.status() !== WL_CONNECTED) await delay(500);
    Serial.println('IP address:'); Serial.println(WiFi.localIP());
    client.setServer(mqtt_server, 1883);
    client.setCallback(callback);
    // loop()
    while (this.running) {
      const r = dht11.read();
      if (r.err) {
        Serial.print('Read DHT11 failed, err='); Serial.println(r.err);
        await delay(1000);
        if (!client.connected()) await reconnect();   // 讀不到也要處理開關燈指令（作者原程式此處會漏收指令，見 README）
        client.loop();
        continue;
      }
      Serial.print('DHT11 Sample OK: '); Serial.print(r.temperature); Serial.print(' degree, '); Serial.print(r.humidity); Serial.println(' %');
      if (!client.connected()) await reconnect();
      client.loop();
      const tempString = r.temperature.toFixed(2);   // dtostrf(t, 1, 2, buf) → "25.00"
      client.publish('esp32/temperature', tempString);
      const humString = r.humidity.toFixed(2);
      client.publish('esp32/humidity', humString);
      // delay(2000)：等待時每 100 毫秒處理一次 MQTT（讓開關燈即時反應，見 README「與作者程式的差別」）
      for (let i = 0; i < 20 && this.running; i++) { await delay(100); client.loop(); }
    }
  }
  start() {
    if (this.running) return;
    this.running = true; this.t0 = performance.now();
    this.serial.push([Date.now(), '--- 虛擬 ESP32 開機：氣候＋主燈節點 ---']);
    this.run().catch(e => { this.serial.push([Date.now(), '程式錯誤：' + e.message]); this._emit(); });
  }
  stop() {
    this.running = false; clearTimeout(this._sleep); this._wake && this._wake();
    if (this.client && this.client.c) this.client.c._drop('ESP32 斷電');
    this.wifi = '離線'; this._emit();
  }
}
