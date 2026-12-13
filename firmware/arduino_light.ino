// 智慧房間：Arduino Uno 光線感測節點
// 接線：5V ─ 光敏電阻(LDR) ─ A0 ─ 10kΩ ─ GND（分壓電路，越亮 LDR 電阻越小 → A0 電壓越高）
// 每 1 秒用 analogRead(A0) 讀一次（10 位元：0–1023），從 USB 序列埠送給樹莓派：「LIGHT,<讀值>」
// 做法同書 2.6.3／2.9.5：Arduino Serial.println → 樹莓派 Node-RED 的 serial in 節點
const int LDR_PIN = A0;
unsigned long last = 0;

void setup() {
  Serial.begin(9600);          // 跟書上一樣用 9600 bps
  pinMode(LED_BUILTIN, OUTPUT); // 板子上的 L 燈：每送一筆閃一下
}

void loop() {
  if (millis() - last >= 1000) {
    last = millis();
    // 連讀 4 次取平均（降低雜訊，書第 3 章濾波的最簡單版本）
    long sum = 0;
    for (int i = 0; i < 4; i++) sum += analogRead(LDR_PIN);
    int raw = sum / 4;
    digitalWrite(LED_BUILTIN, HIGH);
    Serial.print("LIGHT,");
    Serial.println(raw);
    digitalWrite(LED_BUILTIN, LOW);
  }
}
