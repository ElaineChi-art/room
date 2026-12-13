# 智慧房間控制台

一間「虛擬智慧房間」的手機 App（PWA）：三塊虛擬開發板在瀏覽器裡執行，透過 MQTT 溝通，App 負責自動化規則、歷史圖表與通知。

- **Arduino Uno**：用 [avr8js](https://github.com/wokwi/avr8js) 逐條指令模擬 ATmega328P，執行 avr-gcc 編出來的真韌體 `firmware/arduino_light.ino.hex`（光敏電阻 → A0 → USB 序列埠）。
- **樹莓派 4B**：迷你 Node-RED 執行環境，直接執行標準流程檔 `flows/pi-gateway.json`（MQTT broker、PIR、門磁、PWM 風扇、蜂鳴器）。
- **ESP32**：Arduino API 薄層＋氣候／主燈節點程式（DHT11、GPIO12），主題 `esp32/temperature`、`esp32/humidity`、`esp32/output`。
- **房間**：溫度、濕度、日照、人與門的物理模型；「模擬一天」用約 2 分鐘跑完 24 小時。

所有資料只存在你的瀏覽器（localStorage），不會上傳。純靜態網站，沒有後端。

學習用作品，依《物聯網高手的自我修練》（葉志鈞）第 2、4 章的硬體與 MQTT 觀念自行實作；本 repo 不含書籍內容。

授權：`lib/avr8js` 為 MIT（見該資料夾 LICENSE）。
