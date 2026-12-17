/**
 * =========================================================================================
 * SEPCS — ESP8266 MASTER GATEWAY + MAN HINH I2C (COM4)
 * =========================================================================================
 * Kien truc phan tang Master - Slave:
 *   [Camera Vision (PC)] <== Wi-Fi LAN UDP :18892 (Xu ly bien ~5-15ms) ==> [ESP32 SLAVE (COM3)]
 *                                                                                 |  ^
 *                                                   ESP-NOW v2 (2 chieu ~3ms)     |  | Lenh Web /control
 *                                                   Trang thai thuc 65 byte       v  | (Barie/Relay/Quat/Sac)
 *   [EMQX Cloud / Web SEPCS] <== Wi-Fi + MQTT TLS :8883 ==> [ESP8266 MASTER (COM4) + Man hinh I2C]
 *
 * Chuc nang chinh cua ESP8266 MASTER (COM4):
 *   1. Tu dong ket noi Wi-Fi 2.4GHz (3 mang du phong) -> tu dong trung kenh Wi-Fi voi ESP32 Slave.
 *      Neu mat Wi-Fi router, tu chuyen sang che do quet kenh ESP-NOW CH 1..13 de van ghep cap duoc ESP32!
 *   2. Tu dong tim & ghep cap 2 chieu voi ESP32 Slave qua ESP-NOW (tu hoc MAC, khong can nhap tay).
 *   3. Man hinh I2C (tu dong nhan OLED 0.96" SSD1306 / 1.3" SH1106 @ 0x3C-0x3D hoac LCD 16x2 @ 0x27-0x3F):
 *      - Khi khoi dong: hien thi ro trang thai dang ket noi Wi-Fi & ket noi ESP32.
 *      - Khi da ket noi ESP32: hien thi thong bao thanh cong roi chuyen sang man hinh DON GIAN:
 *        so xe hien tai (0/4 XE, 1/4 XE, 2/4 XE...) va so o trong (O TRONG: 4/4, 3/4...).
 *      - Bam nut FLASH (GPIO0) tren NodeMCU de xem them trang chi tiet 4 o hoac thong so ket noi.
 *   4. Dam nhiem giao tiep Web SEPCS qua EMQX Cloud (MQTT TLS :8883):
 *      - Day toan bo trang thai he thong (sepcs/v1/lot1/status + /lwt) len Web & Cloud Hub (Supabase).
 *      - Nhan lenh dieu khien tu Web (sepcs/v1/lot1/control) va chuyen tuc thi xuong ESP32 Slave qua ESP-NOW!
 *
 * Dau noi I2C tren ESP8266 NodeMCU:
 *   - OLED I2C: VCC -> 3V3, GND -> G (GND), SCL -> D5 (GPIO14), SDA -> D6 (GPIO12) [du phong D1/D2]
 *   - LCD 16x2: VCC -> VIN/VU (5V), GND -> G (GND), SCL -> D5 (GPIO14), SDA -> D6 (GPIO12) [du phong D1/D2]
 *
 * Lenh Serial Monitor (115200 baud):
 *   INFO | SCAN | RESYNC | PAGE | SSD1306 | SH1106 | FLIP
 * =========================================================================================
 */

#include <Arduino.h>
#include <stddef.h>
#include <ESP8266WiFi.h>
#include <WiFiClientSecureBearSSL.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <U8g2lib.h>

extern "C" {
    #include <espnow.h>
    #include <user_interface.h>
}

// ==================== 1. CAU HINH WI-FI & EMQX CLOUD (MASTER DAM NHIEM WEB) ====================
const char* WIFI_SSID         = "";
const char* WIFI_PASS         = "";
const char* WIFI_ALT_SSID     = "";
const char* WIFI_ALT_PASS     = "";
const char* WIFI_THIRD_SSID   = "";
const char* WIFI_THIRD_PASS   = "";
uint8_t     activeWifiSlot    = 0;

static bool getWifiProfile(uint8_t slot, const char*& outSsid, const char*& outPass) {
    if (slot == 0)      { outSsid = WIFI_SSID;       outPass = WIFI_PASS;       }
    else if (slot == 1) { outSsid = WIFI_ALT_SSID;   outPass = WIFI_ALT_PASS;   }
    else if (slot == 2) { outSsid = WIFI_THIRD_SSID; outPass = WIFI_THIRD_PASS; }
    else                { outSsid = "";              outPass = ""; return false; }
    return (outSsid != nullptr && strlen(outSsid) > 0 && strcmp(outSsid, "TEN_WIFI_CUA_BAN") != 0);
}

const char*    MQTT_HOST   = "m116b616.ala.asia-southeast1.emqxsl.com";
const uint16_t MQTT_PORT   = 8883;
const char*    MQTT_USER   = "sepcs_device";
const char*    MQTT_PASS   = "";
const char*    MQTT_PREFIX = "sepcs/v1/lot1";

// ==================== 2. CAU HINH PHAN CUNG ESP8266 NODEMCU ====================
constexpr uint8_t PIN_I2C_SDA_DEFAULT = 12; // D6 (GPIO12) — uu tien D5(SCL)/D6(SDA)
constexpr uint8_t PIN_I2C_SCL_DEFAULT = 14; // D5 (GPIO14) — uu tien D5(SCL)/D6(SDA)
constexpr uint8_t PIN_BTN_MODE        = 0;  // Nut FLASH (D3 / GPIO0), Active-LOW
constexpr uint8_t PIN_STATUS_LED      = LED_BUILTIN; // GPIO2, Active-LOW

constexpr uint32_t CHANNEL_HOP_MS        = 240UL;  // Chi dung khi hoan toan khong co Wi-Fi router
constexpr uint32_t PING_SEARCH_MS        = 800UL;  // Ban PING tim ESP32 tren kenh Wi-Fi moi 0.8s
constexpr uint32_t KEEPALIVE_PING_MS     = 2500UL; // Giu ket noi 2 chieu moi 2.5s khi da ghep cap
constexpr uint32_t LINK_TIMEOUT_MS       = 6500UL; // Qua 6.5s mat goi tu ESP32 -> bao mat ket noi & tim lai
constexpr uint32_t DISPLAY_REFRESH_MS    = 300UL;  // Lam moi man hinh dinh ky
constexpr uint32_t LOADING_REFRESH_MS    = 90UL;   // Toc do thanh loading % muot
constexpr uint32_t I2C_HOTPLUG_MS        = 3000UL; // Thu do lai man hinh neu chua cam / vua cam lai
constexpr uint32_t MQTT_RETRY_MS         = 4000UL; // Thu noi lai EMQX moi 4s
constexpr uint32_t MQTT_HEARTBEAT_MS     = 1500UL; // Day heartbeat /status dinh ky 1.5s (+ day tuc thi khi doi trang thai!)
constexpr uint32_t WIFI_RETRY_MS         = 14000UL;
constexpr uint32_t WIFI_CONNECT_GUARD_MS = 10000UL; // Giu yen 10s cho WiFi.begin() ket noi (KHONG goi wifi_set_channel pha ngang!)
constexpr uint32_t LOADING_100_HOLD_MS   = 700UL;  // Giu man hinh LOADING 100% 0.7s cho ro rang
constexpr uint32_t CONNECTED_BANNER_MS   = 2000UL; // Sau 100% hien "KET NOI THANH CONG" 2.0s roi chuyen ve 0/4 XE

// ==================== 3. GIAO THUC ESP-NOW v2 (DONG BO 100% VOI ESP32 SLAVE board.ino) ====================
constexpr uint8_t SEPCS_ESPNOW_MAGIC[4] = {'S', 'P', 'E', 'N'};
constexpr uint8_t SEPCS_ESPNOW_VER      = 3;
constexpr uint8_t SEPCS_MSG_STATUS      = 0x01; // Slave (ESP32) -> Master (ESP8266)
constexpr uint8_t SEPCS_MSG_PING        = 0x02; // Master (ESP8266) -> Slave (ESP32)
constexpr uint8_t SEPCS_MSG_CMD         = 0x03; // Master (ESP8266) -> Slave (ESP32): Lenh /control tu Web

struct __attribute__((packed)) SepcsEspNowPing {
    uint8_t  magic[4];
    uint8_t  ver;
    uint8_t  msgType;      // SEPCS_MSG_PING
    uint8_t  channel;
    uint8_t  displayType;
    uint32_t seq;
    uint8_t  masterFlags;  // bit0=masterWifiOk, bit1=masterMqttOk
    uint8_t  checksum;
};

struct __attribute__((packed)) SepcsEspNowCmd {
    uint8_t  magic[4];
    uint8_t  ver;
    uint8_t  msgType;      // SEPCS_MSG_CMD
    uint32_t seq;
    uint8_t  jsonLen;      // <= 200
    char     jsonBody[200];
    uint8_t  checksum;
};

struct __attribute__((packed)) SepcsSlotCompact {
    uint8_t  flags;            // bit0=occupied, bit1=charging, bit2=alignBlocked, bit3=tempFault, bit4=tempOk, bit5=ultraOk, bit6=occludedBlocked, bit7=tempActive
    uint8_t  flags2;           // bit0..1=alignCode(0=NONE,1=ALIGNED,2=TILTED,3=MISALIGNED), bit2..3=cableCode(0=NONE,1=IN_SLOT,2=CONNECTED), bit4=ultraOor
    int16_t  tempX10;          // Nhiet do x10 (-999 = N/A)
    int16_t  rorX100;          // Toc do tang nhiet RoR x100 C/s (vd 50 = +0.50 C/s)
    uint16_t distMm;           // Khoang cach mm (0xFFFF = OOR / loi)
    uint8_t  confirmSec;       // 0..30
    uint8_t  confirmTargetSec; // 3 hoac 30
    uint8_t  chargePct;        // 0 hoac 100
};

struct __attribute__((packed)) SepcsEspNowStatus {
    uint8_t  magic[4];
    uint8_t  ver;
    uint8_t  msgType;      // SEPCS_MSG_STATUS
    uint8_t  wifiChannel;
    uint32_t seq;
    char bootId[33];
    uint64_t lastCommandSeq;
    uint8_t  priorityNum;  // 0..5
    uint8_t  fsmCode;      // 0=NORMAL, 1=WARNING, 2=TRIPPED, 3=FAULT, 4=STOPPED
    uint8_t  parkedCount;  // 0..4
    uint8_t  systemFlags;  // bit0=emergency, bit1=safeForReset, bit2=relayClosed, bit3=barrierOpen, bit4=buzzerOn, bit5=camOnline, bit6=camOccluded, bit7=edgePaired
    uint8_t  netFlags;     // bit0=slaveWifiOk, bit1=slaveMqttOk, bit2=anyTempActive, bit3=gasOk
    int16_t  maxTempX10;   // Max temp x10 (-999 = N/A)
    uint16_t gasAdc;       // 0..3700
    uint8_t  gasPct;       // 0..100
    uint8_t  fanPct;       // 0..100
    uint16_t resetWaitMs;  // 0..5000
    uint8_t  ipOctets[4];  // ESP32 Slave localIp
    SepcsSlotCompact slots[4];
    uint8_t  checksum;
};

static uint8_t calcSepcsEspNowChecksum(const uint8_t* buf, size_t len) {
    uint8_t c = 0xA5;
    for (size_t i = 0; i < len; i++) {
        c ^= buf[i];
        c = (uint8_t)((c << 1) | (c >> 7));
    }
    return c;
}

// ==================== 4. MAN HINH I2C TIET KIEM RAM (PAGE BUFFER _1_ CHO BEARSSL TLS!) ====================
enum DisplayKind : uint8_t {
    DISP_NONE         = 0,
    DISP_OLED_SH1106  = 1,
    DISP_OLED_SSD1306 = 2,
    DISP_LCD_1602     = 3
};

// Dung page buffer (_1_: chi ton 128 byte RAM thay vi 2048 byte!) de danh tron RAM cho BearSSL TLS EMQX!
U8G2_SSD1306_128X64_NONAME_1_HW_I2C oledSsd1306(U8G2_R0, U8X8_PIN_NONE, PIN_I2C_SCL_DEFAULT, PIN_I2C_SDA_DEFAULT);
U8G2_SH1106_128X64_NONAME_1_HW_I2C  oledSh1106(U8G2_R0, U8X8_PIN_NONE, PIN_I2C_SCL_DEFAULT, PIN_I2C_SDA_DEFAULT);
U8G2*       activeOled     = &oledSsd1306;
DisplayKind displayKind    = DISP_NONE;
uint8_t     displayAddr    = 0x00;
uint8_t     activeSdaPin   = PIN_I2C_SDA_DEFAULT;
uint8_t     activeSclPin   = PIN_I2C_SCL_DEFAULT;
bool        preferSsd1306  = true;  // Mac dinh SSD1306/1315 (bat 0x8D 0x14 -> sang ca 0.96" & 1.3"); go "SH1106" neu can
bool        oledFlipped180 = true; // Mac dinh 0 do; go "FLIP" neu can dao 180 do
uint8_t     displayMode    = 0;     // 0=DON GIAN (0/4 XE + O TRONG), 1=Chi tiet 4 o, 2=Thong so ket noi

class SimpleLcdI2c {
public:
    uint8_t addr = 0x27;
    uint8_t backlight = 0x08;
    char prevLine0[17] = {0};
    char prevLine1[17] = {0};

    void begin(uint8_t i2cAddr) {
        addr = i2cAddr;
        memset(prevLine0, 0, sizeof(prevLine0));
        memset(prevLine1, 0, sizeof(prevLine1));
        delay(50);
        expanderWrite(0x00);
        delay(10);
        write4Bits(0x30); delayMicroseconds(4500);
        write4Bits(0x30); delayMicroseconds(4500);
        write4Bits(0x30); delayMicroseconds(150);
        write4Bits(0x20);
        command(0x28);
        command(0x0C);
        command(0x06);
        command(0x01);
        delay(2);
    }

    void printLines(const char* l0, const char* l1) {
        char b0[17], b1[17];
        snprintf(b0, sizeof(b0), "%-16.16s", l0 ? l0 : "");
        snprintf(b1, sizeof(b1), "%-16.16s", l1 ? l1 : "");
        if (strcmp(b0, prevLine0) != 0) {
            setCursor(0, 0);
            for (int i = 0; i < 16; i++) writeChar((uint8_t)b0[i]);
            memcpy(prevLine0, b0, sizeof(b0));
        }
        if (strcmp(b1, prevLine1) != 0) {
            setCursor(0, 1);
            for (int i = 0; i < 16; i++) writeChar((uint8_t)b1[i]);
            memcpy(prevLine1, b1, sizeof(b1));
        }
    }

private:
    void expanderWrite(uint8_t data) {
        Wire.beginTransmission(addr);
        Wire.write(data | backlight);
        Wire.endTransmission();
    }
    void pulseEnable(uint8_t data) {
        expanderWrite(data | 0x04);
        delayMicroseconds(1);
        expanderWrite(data & ~0x04);
        delayMicroseconds(45);
    }
    void write4Bits(uint8_t val) {
        expanderWrite(val);
        pulseEnable(val);
    }
    void sendByte(uint8_t val, uint8_t mode) {
        write4Bits((val & 0xF0) | mode);
        write4Bits(((val << 4) & 0xF0) | mode);
    }
    void command(uint8_t cmd) { sendByte(cmd, 0x00); }
    void writeChar(uint8_t ch) { sendByte(ch, 0x01); }
    void setCursor(uint8_t col, uint8_t row) {
        static const uint8_t rowOffsets[2] = {0x00, 0x40};
        command(0x80 | (col + rowOffsets[row & 1]));
    }
};

SimpleLcdI2c lcd1602;

// ==================== 5. TRANG THAI ESP-NOW + WI-FI + EMQX MQTT ====================
uint8_t ESPNOW_BROADCAST_MAC[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

volatile bool      rxPacketPending = false;
SepcsEspNowStatus  rxStagingPkt    = {};
uint8_t            rxStagingMac[6] = {0};

bool               espNowReady     = false;
bool               hasValidData    = false;
bool               espNowLocked    = false;
bool               everConnected   = false;
uint8_t            currentChannel  = 1;
uint8_t            esp32PeerMac[6] = {0};
SepcsEspNowStatus  liveStatus      = {};

uint32_t           rxCount         = 0;
uint32_t           rxBadCount      = 0;
uint32_t           txPingCount     = 0;
uint32_t           txCmdCount      = 0;
uint32_t           txOkCount       = 0;
uint32_t           txFailCount     = 0;
uint32_t           mqttPubCount    = 0;
uint32_t           mqttPubFailCount = 0;
int                lastPubBytes    = 0;
bool               unicastPeerVerified = false;
static char        mqttPubBuf[2560];
unsigned long      lastValidRxMs   = 0;
unsigned long      loading100UntilMs      = 0;
unsigned long      connectedBannerUntilMs = 0;
unsigned long      lastPingMs      = 0;
unsigned long      lastDisplayMs   = 0;
unsigned long      lastI2cRetryMs  = 0;
unsigned long      lastSerialLogMs = 0;
unsigned long      lastMqttTryMs   = 0;
unsigned long      lastMqttPubMs   = 0;
unsigned long      lastWifiTryMs   = 0;
unsigned long      ledBlinkUntilMs = 0;
bool               lastBtnState    = HIGH;
unsigned long      lastBtnChangeMs = 0;
uint32_t           lastPubSigHash  = 0;
uint8_t            loadingPctDisplay = 0;
uint8_t            loadingPctTarget  = 15;
bool               wifiConnectingNow = false;
char               bootStageText[28] = "Khoi dong Master...";

BearSSL::WiFiClientSecure mqttNet;
PubSubClient mqtt(mqttNet);

// ==================== 6. CALLBACK ESP-NOW ====================
void onEspNowDataSent(uint8_t* macAddr, uint8_t sendStatus) {
    if (sendStatus == 0) {
        txOkCount++;
        if (macAddr && espNowLocked && memcmp(macAddr, esp32PeerMac, 6) == 0) {
            unicastPeerVerified = true;
        }
    } else {
        txFailCount++;
        if (macAddr && espNowLocked && memcmp(macAddr, esp32PeerMac, 6) == 0) {
            unicastPeerVerified = false;
        }
    }
}

char sepcsAckQueue[4][201] = {};
volatile uint8_t sepcsAckHead=0,sepcsAckTail=0,sepcsAckCount=0;
void publishSepcsQueuedAck() {
    if(!sepcsAckCount||!mqtt.connected())return;
    if(mqtt.publish((String(MQTT_PREFIX)+"/ack").c_str(),sepcsAckQueue[sepcsAckHead],false)){
        noInterrupts();sepcsAckHead=(sepcsAckHead+1)%4;sepcsAckCount--;interrupts();
    }
}
void onEspNowDataRecv(uint8_t* macAddr, uint8_t* incomingData, uint8_t len) {
    if (!macAddr || !incomingData) return;
    if(len==sizeof(SepcsEspNowCmd) && !memcmp(incomingData,SEPCS_ESPNOW_MAGIC,4) && incomingData[4]==SEPCS_ESPNOW_VER && incomingData[5]==0x04){
        if(!espNowLocked || memcmp(macAddr,esp32PeerMac,6) || sepcsAckCount>=4)return;
        if(incomingData[len-1]!=calcSepcsEspNowChecksum(incomingData,len-1))return;
        SepcsEspNowCmd ack;memcpy(&ack,incomingData,sizeof(ack));if(!ack.jsonLen||ack.jsonLen>200)return;
        memcpy(sepcsAckQueue[sepcsAckTail],ack.jsonBody,ack.jsonLen);sepcsAckQueue[sepcsAckTail][ack.jsonLen]=0;
        sepcsAckTail=(sepcsAckTail+1)%4;sepcsAckCount++;return;
    }

    if (len != sizeof(SepcsEspNowStatus)) {
        rxBadCount++;
        return;
    }
    if (memcmp(incomingData, SEPCS_ESPNOW_MAGIC, 4) != 0) return;
    if (incomingData[4] != SEPCS_ESPNOW_VER || incomingData[5] != SEPCS_MSG_STATUS) return;

    uint8_t expectedCrc = calcSepcsEspNowChecksum(incomingData, sizeof(SepcsEspNowStatus) - 1);
    if (incomingData[sizeof(SepcsEspNowStatus) - 1] != expectedCrc) {
        rxBadCount++;
        return;
    }

    if(incomingData[offsetof(SepcsEspNowStatus,bootId)+32]!=0)return;
    memcpy(&rxStagingPkt, incomingData, sizeof(SepcsEspNowStatus));
    memcpy(rxStagingMac, macAddr, 6);
    rxPacketPending = true;
}

// ==================== 7. QUET & KHOI TAO MAN HINH I2C ====================
static void recoverI2cBus(uint8_t sda, uint8_t scl) {
    // Giai phong bus I2C neu OLED bi treo SDA=LOW sau khi reset ngang chung (9 xung SCL + STOP)
    // LUU Y QUAN TRONG TREN ESP8266 (core_esp8266_si2c.cpp):
    //   SDA_LOW/SCL_LOW chi ghi GPES (bat output open-drain) va mac dinh thanh ghi GPO == 0!
    //   pinMode(INPUT_PULLUP) KHONG xoa GPOC! Neu de digitalWrite(pin, HIGH) truoc Wire.begin(),
    //   GPO se bang 1 -> SDA_LOW/SCL_LOW KHONG BAO GIO keo xuong LOW -> I2C chet 100% (err=2)!
    pinMode(sda, INPUT_PULLUP);
    pinMode(scl, OUTPUT_OPEN_DRAIN);
    digitalWrite(scl, HIGH);
    delayMicroseconds(10);
    for (int i = 0; i < 9; i++) {
        digitalWrite(scl, LOW);
        delayMicroseconds(10);
        digitalWrite(scl, HIGH);
        delayMicroseconds(10);
    }
    pinMode(sda, OUTPUT_OPEN_DRAIN);
    digitalWrite(sda, LOW);
    delayMicroseconds(10);
    digitalWrite(scl, HIGH);
    delayMicroseconds(10);
    digitalWrite(sda, HIGH);
    delayMicroseconds(10);
    // BAT BUOC: dua ve INPUT_PULLUP (GPEC: tat output) ROI xoa GPO=0 (GPOC) de si2c hoat dong!
    pinMode(sda, INPUT_PULLUP);
    pinMode(scl, INPUT_PULLUP);
    digitalWrite(sda, LOW);
    digitalWrite(scl, LOW);
    delayMicroseconds(20);
}

static bool probeI2cAddr(uint8_t addr) {
    Wire.beginTransmission(addr);
    return (Wire.endTransmission() == 0);
}

static bool scanI2cPair(uint8_t sda, uint8_t scl, uint8_t& outAddr, uint8_t& outKind) {
    recoverI2cBus(sda, scl);
    const uint32_t clocks[2] = {50000UL, 100000UL};
    const uint8_t oledAddrs[2] = {0x3C, 0x3D};
    const uint8_t lcdAddrs[2]  = {0x27, 0x3F};

    for (int c = 0; c < 2; c++) {
        Wire.begin(sda, scl);
        Wire.setClock(clocks[c]);
        delay(12);
        for (int i = 0; i < 2; i++) {
            if (probeI2cAddr(oledAddrs[i])) {
                outAddr = oledAddrs[i];
                outKind = (uint8_t)(preferSsd1306 ? DISP_OLED_SSD1306 : DISP_OLED_SH1106);
                return true;
            }
        }
        for (int i = 0; i < 2; i++) {
            if (probeI2cAddr(lcdAddrs[i])) {
                outAddr = lcdAddrs[i];
                outKind = (uint8_t)DISP_LCD_1602;
                return true;
            }
        }
    }
    return false;
}

static int probePinExternalPullup(uint8_t gpio) {
    // Xa tu nhe xuong LOW roi tha troi INPUT: neu co tro keo len 4.7k-10k cua man hinh (dang co nguon) se bat len 1 ngay!
    pinMode(gpio, OUTPUT);
    digitalWrite(gpio, LOW);
    delayMicroseconds(60);
    pinMode(gpio, INPUT);
    delayMicroseconds(250);
    return digitalRead(gpio);
}

static void diagnoseEsp8266I2cBus() {
    Serial.println("================ [CHAN DOAN I2C ESP8266] ================");
    struct GpioProbe { uint8_t gpio; const char* name; };
    static const GpioProbe PINS[] = {
        { 14, "D5(GPIO14/SCL)" },
        { 12, "D6(GPIO12/SDA)" },
        { 5,  "D1(GPIO5)"      },
        { 4,  "D2(GPIO4)"      },
        { 13, "D7(GPIO13)"     }
    };
    int extScl = 0, extSda = 0, puScl = 0, puSda = 0;
    for (size_t i = 0; i < sizeof(PINS) / sizeof(PINS[0]); i++) {
        int extUp = probePinExternalPullup(PINS[i].gpio);
        pinMode(PINS[i].gpio, INPUT_PULLUP);
        delayMicroseconds(80);
        int intUp = digitalRead(PINS[i].gpio);
        if (PINS[i].gpio == PIN_I2C_SCL_DEFAULT) { extScl = extUp; puScl = intUp; }
        if (PINS[i].gpio == PIN_I2C_SDA_DEFAULT) { extSda = extUp; puSda = intUp; }
        Serial.printf("  %-15s: TroKeoNgoai=%d | PullUpNoi=%d %s\n",
                      PINS[i].name, extUp, intUp,
                      (extUp == 1) ? "[CO TRO KEO MAN HINH]" :
                      (intUp == 0 ? "[BI KEO XUONG GND!]" : "[DE TRONG / MAT NGUON]"));
    }

    struct PairScan { uint8_t sda; uint8_t scl; const char* label; };
    static const PairScan PAIRS[] = {
        { 12, 14, "D6(SDA)/D5(SCL)" },
        { 14, 12, "D5(SDA)/D6(SCL)" },
        { 4,  5,  "D2(SDA)/D1(SCL)" },
        { 5,  4,  "D1(SDA)/D2(SCL)" },
        { 13, 12, "D7(SDA)/D6(SCL)" },
        { 12, 13, "D6(SDA)/D7(SCL)" }
    };
    int totalFound = 0;
    for (size_t p = 0; p < sizeof(PAIRS) / sizeof(PAIRS[0]); p++) {
        recoverI2cBus(PAIRS[p].sda, PAIRS[p].scl);
        Wire.begin(PAIRS[p].sda, PAIRS[p].scl);
        Wire.setClock(50000);
        delay(10);
        int foundHere = 0;
        for (uint8_t a = 0x03; a <= 0x77; a++) {
            Wire.beginTransmission(a);
            uint8_t err = Wire.endTransmission();
            if (err == 0) {
                Serial.printf("  [TIM THAY I2C] %s @ 0x%02X (50kHz)\n", PAIRS[p].label, a);
                foundHere++;
                totalFound++;
            }
        }
        if (p == 0 && foundHere == 0) {
            Wire.beginTransmission(0x3C); uint8_t e3c = Wire.endTransmission();
            Wire.beginTransmission(0x27); uint8_t e27 = Wire.endTransmission();
            Serial.printf("  [D6/D5 RAW] err(0x3C)=%u | err(0x27)=%u (0=OK, 2=Khong phan hoi, 4=Loi bus)\n",
                          (unsigned)e3c, (unsigned)e27);
        }
    }
    if (totalFound == 0) {
        if (puScl == 0 || puSda == 0) {
            Serial.println("[KET LUAN I2C] Chan D5/D6 dang bi keo xuong GND (chap chan hoac cam nguoc VCC/GND)!");
        } else if (extScl == 0 && extSda == 0) {
            Serial.println("[KET LUAN I2C] KHONG CO tro keo len tren ca D5 & D6 -> Man hinh CHUA CO NGUON (VCC/GND) hoac LONG/DUT DAY D5/D6!");
        } else if (extScl == 0 || extSda == 0) {
            Serial.printf("[KET LUAN I2C] Chi co 1 chan tiep xuc (D5=%d, D6=%d) -> LONG/DUT 1 DAY tin hieu!\n", extScl, extSda);
        } else {
            Serial.println("[KET LUAN I2C] Ca D5 & D6 deu co tro keo 3.3V nhung chip man hinh khong ACK (kiem tra lai GND/VCC/chip)!");
        }
    }
    Serial.println("=========================================================");
}

bool initI2cDisplay(bool verbose) {
    uint8_t foundAddr = 0;
    uint8_t foundKindRaw = (uint8_t)DISP_NONE;
    uint8_t foundSda = PIN_I2C_SDA_DEFAULT;
    uint8_t foundScl = PIN_I2C_SCL_DEFAULT;

    struct PinPair { uint8_t sda; uint8_t scl; const char* label; };
    static const PinPair PAIRS[] = {
        { 12, 14, "D6(GPIO12)/D5(GPIO14) [CHINH]" },
        { 14, 12, "D5(GPIO14)/D6(GPIO12) [DAO]"   },
        { 4,  5,  "D2(GPIO4)/D1(GPIO5) [DU PHONG]"},
        { 5,  4,  "D1(GPIO5)/D2(GPIO4) [DAO]"     }
    };

    const char* matchedLabel = PAIRS[0].label;
    for (size_t p = 0; p < (sizeof(PAIRS) / sizeof(PAIRS[0])); p++) {
        if (scanI2cPair(PAIRS[p].sda, PAIRS[p].scl, foundAddr, foundKindRaw)) {
            foundSda = PAIRS[p].sda;
            foundScl = PAIRS[p].scl;
            matchedLabel = PAIRS[p].label;
            break;
        }
    }

    pinMode(PIN_STATUS_LED, OUTPUT);
    digitalWrite(PIN_STATUS_LED, HIGH);
    pinMode(PIN_BTN_MODE, INPUT_PULLUP);

    DisplayKind foundKind = static_cast<DisplayKind>(foundKindRaw);
    if (foundKind == DISP_NONE) {
        displayKind = DISP_NONE;
        displayAddr = 0x00;
        if (verbose) {
            Serial.println("[I2C] Chua thay man hinh (0x3C/0x3D OLED hoac 0x27/0x3F LCD). Kiem tra D5=SCL, D6=SDA.");
            diagnoseEsp8266I2cBus();
        }
        return false;
    }

    activeSdaPin = foundSda;
    activeSclPin = foundScl;
    displayAddr  = foundAddr;
    displayKind  = foundKind;

    pinMode(activeSdaPin, INPUT_PULLUP);
    pinMode(activeSclPin, INPUT_PULLUP);
    digitalWrite(activeSdaPin, LOW);
    digitalWrite(activeSclPin, LOW);
    Wire.begin(activeSdaPin, activeSclPin);
    Wire.setClock(100000);

    if (displayKind == DISP_OLED_SH1106 || displayKind == DISP_OLED_SSD1306) {
        activeOled = (displayKind == DISP_OLED_SSD1306)
                         ? static_cast<U8G2*>(&oledSsd1306)
                         : static_cast<U8G2*>(&oledSh1106);
        activeOled->getU8x8()->pins[U8X8_PIN_I2C_DATA]  = activeSdaPin;
        activeOled->getU8x8()->pins[U8X8_PIN_I2C_CLOCK] = activeSclPin;
        activeOled->setBusClock(100000);
        activeOled->setI2CAddress((uint8_t)(displayAddr << 1));
        activeOled->begin();
        activeOled->setDisplayRotation(oledFlipped180 ? U8G2_R2 : U8G2_R0);
        activeOled->setContrast(255);
        activeOled->setPowerSave(0);
        // Gui kem lenh bat bom dien ap noi de sang 100% cho ca SSD1306/SSD1315
        if (displayKind == DISP_OLED_SSD1306) {
            const uint8_t wakeSeq[] = {0x8D, 0x14, 0xA4, 0xA6, 0xAF};
            Wire.beginTransmission(displayAddr);
            Wire.write(0x00);
            Wire.write(wakeSeq, sizeof(wakeSeq));
            Wire.endTransmission();
        }
    } else if (displayKind == DISP_LCD_1602) {
        lcd1602.begin(displayAddr);
    }

    Serial.printf("[I2C] SAN SANG %s @ 0x%02X | %s | xoay=%s\n",
                  displayKind == DISP_OLED_SH1106 ? "OLED SH1106" :
                  (displayKind == DISP_OLED_SSD1306 ? "OLED SSD1306/1315" : "LCD 16x2"),
                  displayAddr, matchedLabel, oledFlipped180 ? "180" : "0");
    return true;
}

// ==================== 8. DIEU KHIEN KENH & GUI GOI ESP-NOW (PING + CMD) ====================
static uint8_t getEffectivePeerChannel(uint8_t ch) {
    // Tren ESP8266 WIFI_STA da ket noi router: peer channel = 0 de bam dung kenh STA hien tai (tranh roi goi!)
    if (WiFi.status() == WL_CONNECTED) return 0;
    return (ch >= 1 && ch <= 13) ? ch : 1;
}

static void syncEspNowPeerChannel(uint8_t ch) {
    if (ch < 1 || ch > 13) ch = 1;
    currentChannel = ch;
    if (!espNowReady) return;
    const uint8_t peerCh = getEffectivePeerChannel(ch);
    if (esp_now_is_peer_exist(ESPNOW_BROADCAST_MAC)) {
        esp_now_set_peer_channel(ESPNOW_BROADCAST_MAC, peerCh);
    } else {
        esp_now_add_peer(ESPNOW_BROADCAST_MAC, ESP_NOW_ROLE_COMBO, peerCh, NULL, 0);
    }
    if (espNowLocked && esp_now_is_peer_exist(esp32PeerMac)) {
        esp_now_set_peer_channel(esp32PeerMac, peerCh);
    }
}

static void setOfflineEspNowChannel(uint8_t ch) {
    if (ch < 1 || ch > 13) ch = 1;
    wifi_set_channel(ch);
    syncEspNowPeerChannel(ch);
}

static void sendEspNowPing(bool toSlaveOnly) {
    (void)toSlaveOnly;
    if (!espNowReady) return;
    SepcsEspNowPing ping = {};
    memcpy(ping.magic, SEPCS_ESPNOW_MAGIC, 4);
    ping.ver         = SEPCS_ESPNOW_VER;
    ping.msgType     = SEPCS_MSG_PING;
    ping.channel     = currentChannel;
    ping.displayType = (uint8_t)displayKind;
    ping.seq         = ++txPingCount;
    uint8_t mf       = 0;
    if (WiFi.status() == WL_CONNECTED) mf |= (1 << 0);
    if (mqtt.connected())              mf |= (1 << 1);
    ping.masterFlags = mf;
    ping.checksum    = calcSepcsEspNowChecksum(reinterpret_cast<const uint8_t*>(&ping), sizeof(SepcsEspNowPing) - 1);

    // Luon gui PING qua broadcast tren dung kenh STA de ESP32 Slave (ca khi vua reboot) nhan 100% khong roi!
    esp_now_send(ESPNOW_BROADCAST_MAC, reinterpret_cast<uint8_t*>(&ping), sizeof(ping));
}

static bool forwardControlCmdToSlave(const uint8_t* payload, unsigned int length) {
    if (!espNowReady || !payload || length == 0) return false;
    if (length > 200) { Serial.println("[MASTER] Control frame too large; refusing truncated JSON."); return false; }

    SepcsEspNowCmd cmd = {};
    memcpy(cmd.magic, SEPCS_ESPNOW_MAGIC, 4);
    cmd.ver     = SEPCS_ESPNOW_VER;
    cmd.msgType = SEPCS_MSG_CMD;
    cmd.seq     = ++txCmdCount;
    cmd.jsonLen = (uint8_t)length;
    memcpy(cmd.jsonBody, payload, length);
    cmd.checksum = calcSepcsEspNowChecksum(reinterpret_cast<const uint8_t*>(&cmd), sizeof(SepcsEspNowCmd) - 1);

    // Dung broadcast tren kenh STA (da chung minh 100% thong giua ESP8266 <-> ESP32, khong bi drop boi STA unicast ACK)
    int rc = esp_now_send(ESPNOW_BROADCAST_MAC, reinterpret_cast<uint8_t*>(&cmd), sizeof(cmd));
    Serial.printf("[MASTER -> SLAVE] Forward /control (%uB, seq=%lu) -> %s\n",
                  (unsigned)length, (unsigned long)cmd.seq, rc == 0 ? "OK" : "ERR");
    return (rc == 0);
}

// ==================== 9. DONG GOI & DAY TRANG THAI LEN EMQX CLOUD / WEB SEPCS ====================
static const char* fsmCodeToStr(uint8_t code) {
    switch (code) {
        case 1: return "WARNING";
        case 2: return "TRIPPED";
        case 3: return "FAULT";
        case 4: return "STOPPED";
        default: return "NORMAL";
    }
}

static const char* alignCodeToStr(uint8_t code) {
    switch (code) {
        case 1: return "ALIGNED";
        case 2: return "TILTED";
        case 3: return "MISALIGNED";
        default: return "NONE";
    }
}

static const char* cableCodeToStr(uint8_t code) {
    switch (code) {
        case 1: return "IN_SLOT_UNPLUGGED";
        case 2: return "CONNECTED";
        default: return "NONE";
    }
}

static const char* getDisplayKindShortName() {
    switch (displayKind) {
        case DISP_OLED_SSD1306: return "OLED_SSD1306";
        case DISP_OLED_SH1106:  return "OLED_SH1106";
        case DISP_LCD_1602:     return "LCD_1602";
        default:                return "NONE";
    }
}

static void formatDisplayInfo(char* out, size_t cap) {
    if (displayKind == DISP_NONE) {
        snprintf(out, cap, "NONE");
    } else {
        snprintf(out, cap, "%s@0x%02X", getDisplayKindShortName(), (unsigned)displayAddr);
    }
}

static const char* getActivePinsLabel() {
    if (activeSdaPin == 12 && activeSclPin == 14) return "D6/D5";
    if (activeSdaPin == 14 && activeSclPin == 12) return "D5/D6";
    if (activeSdaPin == 4  && activeSclPin == 5)  return "D2/D1";
    if (activeSdaPin == 5  && activeSclPin == 4)  return "D1/D2";
    return "I2C";
}

static uint32_t computeLiveStatusHash() {
    const SepcsEspNowStatus& st = liveStatus;
    uint32_t h = 2166136261u;
    auto mix = [&](uint8_t b) { h ^= b; h *= 16777619u; };
    mix(st.priorityNum);
    mix(st.fsmCode);
    mix(st.parkedCount);
    mix(st.systemFlags);
    mix(st.gasPct);
    mix(st.fanPct);
    for (int i = 0; i < 4; i++) {
        mix(st.slots[i].flags);
        mix(st.slots[i].flags2);
        mix(st.slots[i].confirmSec);
        mix(st.slots[i].chargePct);
    }
    return h;
}

static void publishMasterStatusToWeb(bool forceLog) {
    if (!mqtt.connected() || !hasValidData || !espNowLocked) return;

    const SepcsEspNowStatus& st = liveStatus;
    const bool isEmerg     = (st.systemFlags & (1 << 0)) != 0;
    const bool safeReset   = (st.systemFlags & (1 << 1)) != 0;
    const bool relayOn     = (st.systemFlags & (1 << 2)) != 0;
    const bool barOpen     = (st.systemFlags & (1 << 3)) != 0;
    const bool buzzerOn    = (st.systemFlags & (1 << 4)) != 0;
    const bool camOn       = (st.systemFlags & (1 << 5)) != 0;
    const bool camOcc      = (st.systemFlags & (1 << 6)) != 0;
    const bool edgePaired  = (st.systemFlags & (1 << 7)) != 0;
    const bool gasOk       = (st.netFlags & (1 << 3)) != 0;

    // Tim nhiet do cao nhat (uu tien o dang sac, neu trong thi lay max 4 dau do song)
    bool hasTopT = (st.netFlags & (1 << 2)) != 0 && st.maxTempX10 > -500;
    float topT = hasTopT ? (st.maxTempX10 / 10.0f) : -50.0f;
    bool allTempOk = true;
    for (int i = 0; i < 4; i++) {
        const bool tOk = ((st.slots[i].flags & (1 << 4)) != 0) && ((st.slots[i].flags & (1 << 3)) == 0);
        if (!tOk) allTempOk = false;
        if (!hasTopT && tOk && st.slots[i].tempX10 > -500) {
            float ti = st.slots[i].tempX10 / 10.0f;
            if (ti > topT) topT = ti;
            hasTopT = true;
        }
    }

    char prioReason[64];
    if (isEmerg) {
        snprintf(prioReason, sizeof(prioReason), "CANH BAO PCCC — Ngat Relay, Mo Barie");
    } else if (st.priorityNum == 1) {
        snprintf(prioReason, sizeof(prioReason), "Loi cam bien / khoa bao ve");
    } else if (st.priorityNum == 2) {
        snprintf(prioReason, sizeof(prioReason), camOcc ? "Camera AI bi che (Fail-Safe)" : "Dang dong bo Camera AI / do lech");
    } else if (st.priorityNum == 3) {
        snprintf(prioReason, sizeof(prioReason), "Canh bao nhiet / khi gas cao");
    } else if (st.priorityNum == 4) {
        snprintf(prioReason, sizeof(prioReason), "Dieu khien thu cong");
    } else if (st.parkedCount == 0) {
        snprintf(prioReason, sizeof(prioReason), "Standby Zero-Power (0/4 xe)");
    } else {
        snprintf(prioReason, sizeof(prioReason), "An toan (%u/4 xe | %u/4 o trong)",
                 (unsigned)st.parkedCount, (unsigned)(4 - min<uint8_t>(4, st.parkedCount)));
    }

    char* buf = mqttPubBuf;
    const int bufCap = (int)sizeof(mqttPubBuf);
    int pos = 0;
    auto app = [&](const char* fmt, ...) {
        if (pos >= bufCap - 2) return;
        va_list ap;
        va_start(ap, fmt);
        int n = vsnprintf(buf + pos, (size_t)(bufCap - pos), fmt, ap);
        va_end(ap);
        if (n > 0) pos += min(n, bufCap - 1 - pos);
    };

    char slaveIp[20];
    snprintf(slaveIp, sizeof(slaveIp), "%u.%u.%u.%u",
             (unsigned)st.ipOctets[0], (unsigned)st.ipOctets[1],
             (unsigned)st.ipOctets[2], (unsigned)st.ipOctets[3]);

    const char* relayStr = isEmerg ? "TRIPPED" : (relayOn ? "ON" : "OFF");
    const char* gateStr  = isEmerg ? "OPEN" : (barOpen ? "OPEN" : "CLOSED");

    char dispInfo[24];
    formatDisplayInfo(dispInfo, sizeof(dispInfo));

    app("{\"board\":\"ESP32-SLAVE+ESP8266-MASTER\",\"profile\":\"ESP32_REAL_BOARD\",");
    app("\"protocolVersion\":3,\"deviceBootId\":\"%s\",\"deviceSeq\":%lu,\"lastCommandSeq\":%llu,",st.bootId,(unsigned long)st.seq,(unsigned long long)st.lastCommandSeq);
    app("\"uptime_ms\":%lu,\"localIp\":\"%s\",\"masterIp\":\"%s\",\"masterMac\":\"%s\",",
        (unsigned long)millis(), slaveIp, WiFi.localIP().toString().c_str(), WiFi.macAddress().c_str());
    app("\"masterChannel\":%u,\"masterDisplay\":\"%s\",\"masterPins\":\"%s\",",
        (unsigned)currentChannel, dispInfo, getActivePinsLabel());
    app("\"lanPort\":18892,\"syncSeq\":%lu,\"edgePaired\":%s,\"edgePeer\":\"camera_vision\",",
        (unsigned long)st.seq, edgePaired ? "true" : "false");
    app("\"espNowMaster\":true,\"espNowPaired\":true,\"adc_max\":3700,");
    if (hasTopT) app("\"temperature\":%.1f,", topT);
    else         app("\"temperature\":null,");
    app("\"temp_ok\":%s,\"gas_adc\":%u,\"gas_pct\":%u,\"gas_ok\":%s,",
        allTempOk ? "true" : "false", (unsigned)st.gasAdc, (unsigned)st.gasPct, gasOk ? "true" : "false");
    app("\"parked_count\":%u,\"camFusion\":%s,\"camOccluded\":%s,",
        (unsigned)st.parkedCount, camOn ? "true" : "false", camOcc ? "true" : "false");
    app("\"state\":\"%s\",\"priorityLevel\":\"P%u\",\"priorityReason\":\"%s\",",
        fsmCodeToStr(st.fsmCode), (unsigned)st.priorityNum, prioReason);
    app("\"latched\":%s,\"safe_for_reset\":%s,\"reset_wait_ms\":%u,",
        isEmerg ? "true" : "false", safeReset ? "true" : "false", (unsigned)st.resetWaitMs);
    app("\"actuators\":{\"relay\":\"%s\",\"fanLevel\":%u,\"buzzer\":\"%s\",\"gate\":\"%s\"},\"slots\":[",
        relayStr, (unsigned)st.fanPct, buzzerOn ? "ON" : "OFF", gateStr);

    for (int i = 0; i < 4; i++) {
        const SepcsSlotCompact& s = st.slots[i];
        const bool occ         = (s.flags & (1 << 0)) != 0;
        const bool chg         = (s.flags & (1 << 1)) != 0;
        const bool alignBlk    = (s.flags & (1 << 2)) != 0;
        const bool tempFault   = (s.flags & (1 << 3)) != 0;
        const bool tempOk      = ((s.flags & (1 << 4)) != 0) && !tempFault;
        const bool ultraOk     = (s.flags & (1 << 5)) != 0;
        const bool occBlk      = (s.flags & (1 << 6)) != 0;
        const bool tempActive  = (s.flags & (1 << 7)) != 0;
        const uint8_t alCode   = (s.flags2 & 0x03);
        const uint8_t cbCode   = ((s.flags2 >> 2) & 0x03);
        const bool ultraOor    = (s.flags2 & (1 << 4)) != 0;

        const char* stStr = !occ ? "EMPTY" : (chg ? "CHARGING" : "PARKED");
        if (i > 0) app(",");
        app("{\"id\":\"A0%d\",\"occupied\":%s,\"status\":\"%s\",\"alignment\":\"%s\",\"cable\":\"%s\",\"tempActive\":%s,",
            i + 1, occ ? "true" : "false", stStr, alignCodeToStr(alCode), cableCodeToStr(cbCode),
            tempActive ? "true" : "false");
        if (tempOk && s.tempX10 > -500) app("\"tempC\":%.1f,", s.tempX10 / 10.0f);
        else                            app("\"tempC\":null,");
        app("\"tempOk\":%s,\"ror\":%.2f,", tempOk ? "true" : "false", s.rorX100 / 100.0f);
        if (ultraOk && !ultraOor && s.distMm != 0xFFFF) app("\"distCm\":%.1f,", s.distMm / 10.0f);
        else if (ultraOk && ultraOor)                   app("\"distCm\":200.0,\"ultraOor\":true,");
        else                                            app("\"distCm\":null,");
        app("\"ultraOk\":%s,\"confirmSec\":%u,\"confirmTargetSec\":%u,\"alignBlocked\":%s,\"occludedBlocked\":%s,\"chargePower\":%u}",
            ultraOk ? "true" : "false", (unsigned)s.confirmSec,
            (unsigned)(s.confirmTargetSec > 0 ? s.confirmTargetSec : 30),
            alignBlk ? "true" : "false", occBlk ? "true" : "false", (unsigned)s.chargePct);
    }
    app("]}");
    lastPubBytes = pos;

    if (pos <= 2 || pos >= bufCap - 1 || buf[pos - 1] != '}') {
        mqttPubFailCount++;
        Serial.printf("[MASTER -> WEB] LOI JSON bi tran bo dem (%d/%dB) -> bo qua publish!\n", pos, bufCap);
        return;
    }

    String topic = String(MQTT_PREFIX) + "/status";
    if (mqtt.publish(topic.c_str(), buf, true)) {
        mqttPubCount++;
        lastMqttPubMs = millis();
        lastPubSigHash = computeLiveStatusHash();
        if (forceLog || mqttPubCount <= 2) {
            Serial.printf("[MASTER -> WEB] Published /status (%dB) | Xe=%u/4 | P%u | Heap=%uB\n",
                          pos, (unsigned)st.parkedCount, (unsigned)st.priorityNum, (unsigned)ESP.getFreeHeap());
        }
    } else {
        mqttPubFailCount++;
        if (forceLog) {
            Serial.printf("[MASTER -> WEB] Publish THAT BAI (%dB, state=%d, Heap=%uB)\n",
                          pos, mqtt.state(), (unsigned)ESP.getFreeHeap());
        }
    }
}

void onMqttMessage(char* topic, byte* payload, unsigned int length) {
    (void)topic;
    if (!payload || length == 0) return;
    // Khong forward lenh noi bo chi danh cho Hub (vd: capture_misaligned)
    if (length >= 18) {
        String preview;
        preview.reserve(min<unsigned int>(length, 64));
        for (unsigned int i = 0; i < min<unsigned int>(length, 64); i++) preview += (char)payload[i];
        if (preview.indexOf("capture_misaligned") >= 0) return;
    }
    forwardControlCmdToSlave(payload, length);
}

// ==================== 10. HIEN THI MAN HINH I2C (LOADING 0..100% -> KET NOI THANH CONG -> 0/4 XE) ====================
static void updateLoadingProgress() {
    uint8_t target = 15;
    if (espNowLocked) {
        target = 100;
    } else if (everConnected) {
        // Mat tin hieu: dao dong tu 15% den 85% trong luc cho ket noi lai ESP32
        const uint8_t osc = (uint8_t)((millis() / 90UL) % 70UL);
        target = (uint8_t)(15 + osc);
        loadingPctDisplay = target;
        return;
    } else if (WiFi.status() == WL_CONNECTED) {
        target = mqtt.connected() ? 88 : 74;
    } else if (wifiConnectingNow) {
        target = 52;
    } else {
        target = 25;
    }
    loadingPctTarget = target;
    if (loadingPctDisplay < loadingPctTarget) {
        uint8_t step = (target == 100) ? 8 : 3;
        loadingPctDisplay = (uint8_t)min<int>(loadingPctTarget, (int)loadingPctDisplay + (int)step);
    } else if (loadingPctDisplay > loadingPctTarget) {
        loadingPctDisplay = loadingPctTarget;
    }
}

static void renderOledPixelLoading(uint8_t pct, bool lostSignal) {
    U8G2& u = *activeOled;
    const uint8_t clampedPct = min<uint8_t>(100, pct);
    const char* topTxt = lostSignal ? "RECONNECT" : "LOADING";
    char pctTxt[8];
    snprintf(pctTxt, sizeof(pctTxt), "%u%%", (unsigned)clampedPct);

    // Khung thanh loading kieu pixel-art (vien day 2px, bo goc bac thang y het anh mau!)
    const int bx = 10, by = 24, bw = 108, bh = 16;
    const int innerMaxW = bw - 8; // 100 px -> 1% = dung 1 px!
    const int fillW = (innerMaxW * (int)clampedPct) / 100;

    u.firstPage();
    do {
        // 1. Chu LOADING lon dam o phia tren (can giua)
        u.setFont(u8g2_font_profont17_tr);
        int tw = u.getStrWidth(topTxt);
        u.drawStr(max(2, (128 - tw) / 2), 17, topTxt);

        // 2. Vien khung pixel-art 2px co goc cat bac thang (khong tron)
        u.drawBox(bx + 2, by,          bw - 4, 2);      // Canh tren 2px
        u.drawBox(bx + 2, by + bh - 2, bw - 4, 2);      // Canh duoi 2px
        u.drawBox(bx,     by + 2,      2,      bh - 4); // Canh trai 2px
        u.drawBox(bx + bw - 2, by + 2, 2,      bh - 4); // Canh phai 2px

        // Ruot thanh tien trinh ben trong (chua khoang trang 2px xung quanh)
        if (fillW > 0) {
            u.drawBox(bx + 4, by + 4, fillW, bh - 8);
        }

        // 3. Phan tram lon dam o phia duoi (0% .. 100%, can giua)
        u.setFont(u8g2_font_fub14_tr);
        int pw = u.getStrWidth(pctTxt);
        u.drawStr(max(2, (128 - pw) / 2), 60, pctTxt);
    } while (u.nextPage());
}

static void renderOledBootConnecting() {
    updateLoadingProgress();
    renderOledPixelLoading(loadingPctDisplay, everConnected);
}

static void renderOledConnectedSplash() {
    U8G2& u = *activeOled;
    char l2[30];
    snprintf(l2, sizeof(l2), "ESP32:OK | CH:%02u | %s",
             (unsigned)currentChannel, mqtt.connected() ? "WEB:OK" : "ESP-NOW");
    const char* okTxt = "KET NOI THANH CONG";

    u.firstPage();
    do {
        u.drawBox(0, 0, 128, 12);
        u.setDrawColor(0);
        u.setFont(u8g2_font_6x10_tr);
        u.drawStr(28, 9, "SEPCS MASTER");
        u.setDrawColor(1);

        u.drawRFrame(2, 15, 124, 47, 4);

        // Bieu tuong vong tron + dau tich thanh cong
        u.drawCircle(64, 28, 9, U8G2_DRAW_ALL);
        u.drawLine(59, 28, 62, 31);
        u.drawLine(62, 31, 69, 24);
        u.drawLine(59, 29, 62, 32);
        u.drawLine(62, 32, 69, 25);

        // Dong chu KET NOI THANH CONG
        u.setFont(u8g2_font_6x10_tr);
        int ow = u.getStrWidth(okTxt);
        u.drawStr(max(4, (128 - ow) / 2), 49, okTxt);

        // Trang thai kenh & Web
        u.setFont(u8g2_font_5x8_tr);
        int sw = u.getStrWidth(l2);
        u.drawStr(max(4, (128 - sw) / 2), 59, l2);
    } while (u.nextPage());
}

static void renderOledEmergency() {
    const SepcsEspNowStatus& st = liveStatus;
    U8G2& u = *activeOled;
    const bool blink = ((millis() / 450UL) % 2UL) == 0;
    char envLine[28];
    const bool anyTemp = (st.netFlags & (1 << 2)) != 0 && st.maxTempX10 > -500;
    if (anyTemp) {
        snprintf(envLine, sizeof(envLine), "T:%4.1fC G:%2u%% Q:%3u%%",
                 st.maxTempX10 / 10.0f, (unsigned)st.gasPct, (unsigned)st.fanPct);
    } else {
        snprintf(envLine, sizeof(envLine), "T:--.-C G:%2u%% Q:%3u%%",
                 (unsigned)st.gasPct, (unsigned)st.fanPct);
    }
    const bool safeReset = (st.systemFlags & (1 << 1)) != 0;

    u.firstPage();
    do {
        if (blink) {
            u.drawBox(0, 0, 128, 16);
            u.setDrawColor(0);
        } else {
            u.drawFrame(0, 0, 128, 16);
            u.setDrawColor(1);
        }
        u.setFont(u8g2_font_6x12_tf);
        u.drawStr(8, 12, "!! CANH BAO PCCC !!");
        u.setDrawColor(1);
        u.setFont(u8g2_font_6x10_tr);
        u.drawStr(2, 30, "NGAT RELAY - MO BARIE");
        u.drawStr(2, 44, envLine);
        u.drawHLine(0, 49, 128);
        u.drawStr(2, 61, safeReset ? "COI:ON | SAN SANG RST" : "COI:ON | CHO AN TOAN");
    } while (u.nextPage());
}

static void renderOledSimpleCount() {
    const SepcsEspNowStatus& st = liveStatus;
    U8G2& u = *activeOled;
    const uint8_t parked = min<uint8_t>(4, st.parkedCount);
    const uint8_t freeSlots = (uint8_t)(4 - parked);

    char hdr[28], bigTxt[16], subTxt[26], botTxt[30];
    snprintf(hdr, sizeof(hdr), "SEPCS MASTER  %s", mqtt.connected() ? "WEB:OK" : "WEB:--");
    snprintf(bigTxt, sizeof(bigTxt), "%u/4 XE", (unsigned)parked);
    if (freeSlots == 0) {
        snprintf(subTxt, sizeof(subTxt), "BAI DAY (0/4 TRONG)");
    } else {
        snprintf(subTxt, sizeof(subTxt), "O TRONG: %u/4", (unsigned)freeSlots);
    }
    const bool barOpen = (st.systemFlags & (1 << 3)) != 0;
    snprintf(botTxt, sizeof(botTxt), "ESP32:OK  P%u  BAR:%s",
             (unsigned)st.priorityNum, barOpen ? "MO" : "DG");

    u.firstPage();
    do {
        // 1. Header dao mau gon gang
        u.drawBox(0, 0, 128, 12);
        u.setDrawColor(0);
        u.setFont(u8g2_font_6x10_tr);
        u.drawStr(3, 9, hdr);
        u.setDrawColor(1);

        // 2. So xe lon o giua man hinh (0/4 XE, 1/4 XE, 2/4 XE...)
        u.setFont(u8g2_font_fub20_tr);
        int bigW = u.getStrWidth(bigTxt);
        u.drawStr(max(2, (128 - bigW) / 2), 37, bigTxt);

        // 3. So o trong ro rang ngay ben duoi
        u.setFont(u8g2_font_6x12_tf);
        int subW = u.getStrWidth(subTxt);
        u.drawStr(max(2, (128 - subW) / 2), 51, subTxt);

        // 4. Thanh trang thai ket noi day
        u.drawHLine(0, 54, 128);
        u.setFont(u8g2_font_5x8_tr);
        u.drawStr(4, 63, botTxt);
    } while (u.nextPage());
}

static void renderOledDetail() {
    const SepcsEspNowStatus& st = liveStatus;
    U8G2& u = *activeOled;
    char hdr[28];
    snprintf(hdr, sizeof(hdr), "CHI TIET 4 O  CH:%02u", (unsigned)currentChannel);
    char lines[4][30];
    for (int i = 0; i < 4; i++) {
        const SepcsSlotCompact& s = st.slots[i];
        const char* stLbl = (s.flags & (1 << 3)) ? "ERR" :
                            ((s.flags & (1 << 2)) ? "LCH" :
                            ((s.flags & (1 << 1)) ? "SAC" :
                            ((s.flags & (1 << 0)) ? "XE " : "---")));
        char tBuf[8];
        if ((s.flags & (1 << 4)) && s.tempX10 > -500) snprintf(tBuf, sizeof(tBuf), "%4.1fC", s.tempX10 / 10.0f);
        else                                          snprintf(tBuf, sizeof(tBuf), "--.-C");
        char dBuf[8];
        if (!(s.flags & (1 << 5)))         snprintf(dBuf, sizeof(dBuf), "LOI ");
        else if (s.distMm == 0xFFFF)       snprintf(dBuf, sizeof(dBuf), ">2m ");
        else                               snprintf(dBuf, sizeof(dBuf), "%3.0fcm", s.distMm / 10.0f);
        snprintf(lines[i], sizeof(lines[i]), "A%d:%s %s %s", i + 1, tBuf, dBuf, stLbl);
    }
    u.firstPage();
    do {
        u.drawBox(0, 0, 128, 12);
        u.setDrawColor(0);
        u.setFont(u8g2_font_6x10_tr);
        u.drawStr(3, 9, hdr);
        u.setDrawColor(1);
        for (int i = 0; i < 4; i++) u.drawStr(2, 24 + i * 12, lines[i]);
    } while (u.nextPage());
}

static void renderOledLinkDiag() {
    const SepcsEspNowStatus& st = liveStatus;
    U8G2& u = *activeOled;
    char l1[28], l2[28], l3[28], l4[28];
    snprintf(l1, sizeof(l1), "CH:%02u RX:%lu PUB:%lu",
             (unsigned)currentChannel, (unsigned long)rxCount, (unsigned long)mqttPubCount);
    snprintf(l2, sizeof(l2), "M:%s", WiFi.localIP().toString().c_str());
    snprintf(l3, sizeof(l3), "S:%u.%u.%u.%u",
             (unsigned)st.ipOctets[0], (unsigned)st.ipOctets[1],
             (unsigned)st.ipOctets[2], (unsigned)st.ipOctets[3]);
    snprintf(l4, sizeof(l4), "WEB:%s Heap:%uK",
             mqtt.connected() ? "OK" : "NO", (unsigned)(ESP.getFreeHeap() / 1024));
    u.firstPage();
    do {
        u.drawBox(0, 0, 128, 12);
        u.setDrawColor(0);
        u.setFont(u8g2_font_6x10_tr);
        u.drawStr(4, 9, "MASTER <-> SLAVE");
        u.setDrawColor(1);
        u.drawStr(2, 25, l1);
        u.drawStr(2, 37, l2);
        u.drawStr(2, 49, l3);
        u.drawStr(2, 61, l4);
    } while (u.nextPage());
}

static void renderLcd1602() {
    char l0[20], l1[20];
    if (!espNowLocked) {
        const unsigned int bar = (unsigned int)((millis() / 300UL) % 8UL);
        char prog[11];
        for (unsigned int i = 0; i < 8; i++) prog[i] = (i <= bar) ? '=' : ' ';
        prog[8] = '\0';
        snprintf(l0, sizeof(l0), everConnected ? "MAT TIN HIEU!" : "DANG KET NOI...");
        snprintf(l1, sizeof(l1), "[%s] CH%02u", prog, (unsigned)currentChannel);
        lcd1602.printLines(l0, l1);
        return;
    }
    if (millis() < connectedBannerUntilMs) {
        lcd1602.printLines("KET NOI THANH", "CONG! ESP32:OK");
        return;
    }
    if ((liveStatus.systemFlags & (1 << 0)) != 0) {
        snprintf(l0, sizeof(l0), "!! CANH BAO P0 !");
        snprintf(l1, sizeof(l1), "NGAT RELAY MO BR");
        lcd1602.printLines(l0, l1);
        return;
    }
    const uint8_t parked = min<uint8_t>(4, liveStatus.parkedCount);
    snprintf(l0, sizeof(l0), "SEPCS   %u/4 XE", (unsigned)parked);
    snprintf(l1, sizeof(l1), "O TRONG:%u/4 %s", (unsigned)(4 - parked), mqtt.connected() ? "OK" : "--");
    lcd1602.printLines(l0, l1);
}

void renderDisplay() {
    if (displayKind == DISP_NONE) return;
    if (displayKind == DISP_LCD_1602) {
        renderLcd1602();
        return;
    }
    if (!espNowLocked) {
        renderOledBootConnecting();
        return;
    }
    const unsigned long now = millis();
    if (now < loading100UntilMs) {
        loadingPctDisplay = 100;
        renderOledPixelLoading(100, false);
        return;
    }
    if (now < connectedBannerUntilMs) {
        renderOledConnectedSplash();
        return;
    }
    if ((liveStatus.systemFlags & (1 << 0)) != 0) {
        renderOledEmergency();
        return;
    }
    if (displayMode == 1)      renderOledDetail();
    else if (displayMode == 2) renderOledLinkDiag();
    else                       renderOledSimpleCount();
}

// ==================== 11. KET NOI WI-FI & EMQX CLOUD (MASTER) ====================
void connectWifiProfilesOnBoot() {
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    wifi_set_sleep_type(NONE_SLEEP_T);
    WiFi.disconnect();
    delay(60);

    loadingPctDisplay = 10;
    snprintf(bootStageText, sizeof(bootStageText), "Quet 2.4GHz...");
    renderDisplay();

    int nScan = WiFi.scanNetworks(false, false);
    bool seen[3] = {false, false, false};
    for (int i = 0; i < nScan; i++) {
        String s = WiFi.SSID(i);
        for (uint8_t k = 0; k < 3; k++) {
            const char* ps = nullptr; const char* pp = nullptr;
            if (getWifiProfile(k, ps, pp) && s == ps) seen[k] = true;
        }
    }
    WiFi.scanDelete();

    uint8_t order[3];
    uint8_t cnt = 0;
    for (uint8_t k = 0; k < 3; k++) {
        const char* ps = nullptr; const char* pp = nullptr;
        if (seen[k] && getWifiProfile(k, ps, pp)) order[cnt++] = k;
    }
    if (cnt == 0) {
        for (uint8_t k = 0; k < 3; k++) {
            const char* ps = nullptr; const char* pp = nullptr;
            if (getWifiProfile(k, ps, pp)) order[cnt++] = k;
        }
    }

    for (uint8_t i = 0; i < cnt && WiFi.status() != WL_CONNECTED; i++) {
        activeWifiSlot = order[i];
        const char* ssid = nullptr; const char* pass = nullptr;
        if (!getWifiProfile(activeWifiSlot, ssid, pass)) continue;
        wifiConnectingNow = true;
        snprintf(bootStageText, sizeof(bootStageText), "%s", ssid);
        renderDisplay();
        Serial.printf("[WIFI] Master dang ket noi '%s'...", ssid);
        if (strlen(pass) > 0) WiFi.begin(ssid, pass);
        else                  WiFi.begin(ssid);

        unsigned long t0 = millis();
        unsigned long lastAnim = 0;
        while (WiFi.status() != WL_CONNECTED && millis() - t0 < 12000UL) {
            if (millis() - lastAnim >= LOADING_REFRESH_MS) {
                lastAnim = millis();
                renderDisplay();
            }
            delay(35);
            yield();
        }
        Serial.println();
    }
    wifiConnectingNow = false;
    lastWifiTryMs = millis();

    if (WiFi.status() == WL_CONNECTED) {
        currentChannel = (uint8_t)WiFi.channel();
        loadingPctDisplay = max<uint8_t>(loadingPctDisplay, 65);
        snprintf(bootStageText, sizeof(bootStageText), "OK CH%02u", (unsigned)currentChannel);
        Serial.printf("[WIFI] Master DA KET NOI '%s' | IP=%s | CH=%u\n",
                      WiFi.SSID().c_str(), WiFi.localIP().toString().c_str(), (unsigned)currentChannel);
    } else {
        snprintf(bootStageText, sizeof(bootStageText), "Offline");
        Serial.println("[WIFI] Chua noi duoc Wi-Fi -> chay che do ESP-NOW offline & tu noi lai Wi-Fi.");
    }
}

void ensureMasterWifiAndMqtt() {
    const unsigned long now = millis();
    if (WiFi.status() != WL_CONNECTED) {
        if (wifiConnectingNow && (now - lastWifiTryMs) < WIFI_CONNECT_GUARD_MS) {
            return; // Dang cho WiFi.begin() hoan tat, KHONG ngat giua chung!
        }
        wifiConnectingNow = false;
        if (now - lastWifiTryMs >= WIFI_RETRY_MS) {
            lastWifiTryMs = now;
            // Uu tien quet nhanh xem mang nao dang phat de noi dung SSID (khong nhay sang SSID khong ton tai!)
            int nS = WiFi.scanNetworks(false, false);
            int pickSlot = -1;
            for (uint8_t k = 0; k < 3; k++) {
                const char* ps = nullptr; const char* pp = nullptr;
                if (!getWifiProfile(k, ps, pp)) continue;
                for (int i = 0; i < nS; i++) {
                    if (WiFi.SSID(i) == ps) { pickSlot = (int)k; break; }
                }
                if (pickSlot >= 0) break;
            }
            WiFi.scanDelete();
            activeWifiSlot = (pickSlot >= 0) ? (uint8_t)pickSlot : 0;
            const char* ssid = nullptr; const char* pass = nullptr;
            if (getWifiProfile(activeWifiSlot, ssid, pass) && ssid && strlen(ssid) > 0) {
                wifiConnectingNow = true;
                snprintf(bootStageText, sizeof(bootStageText), "%s", ssid);
                Serial.printf("[WIFI] Thu noi lai '%s'...\n", ssid);
                if (strlen(pass) > 0) WiFi.begin(ssid, pass);
                else                  WiFi.begin(ssid);
            }
        }
        return;
    }
    wifiConnectingNow = false;

    uint8_t wCh = (uint8_t)WiFi.channel();
    if (wCh >= 1 && wCh <= 13 && wCh != currentChannel) {
        syncEspNowPeerChannel(wCh);
    }

    if (mqtt.connected()) return;
    if (now - lastMqttTryMs < MQTT_RETRY_MS) return;
    lastMqttTryMs = now;

    String cid = "sepcs-master8266-" + String(ESP.getChipId(), HEX);
    String lwtTopic = String(MQTT_PREFIX) + "/lwt";
    String ctlTopic = String(MQTT_PREFIX) + "/control";

    Serial.printf("[EMQX] Master ket noi %s:%u (Heap=%uB)... ",
                  MQTT_HOST, MQTT_PORT, (unsigned)ESP.getFreeHeap());
    if (mqtt.connect(cid.c_str(), MQTT_USER, MQTT_PASS, lwtTopic.c_str(), 1, true, "offline")) {
        Serial.println("THANH CONG!");
        // Chi bao LWT "online" khi da ghep cap voi ESP32 Slave (tranh Web hien so lieu cu khi ESP32 dang tat!)
        mqtt.publish(lwtTopic.c_str(), espNowLocked ? "online" : "offline", true);
        mqtt.subscribe(ctlTopic.c_str(), 1);
        if (hasValidData && espNowLocked) {
            publishMasterStatusToWeb(true);
        }
        renderDisplay();
    } else {
        Serial.printf("THAT BAI (rc=%d, Heap=%uB)\n", mqtt.state(), (unsigned)ESP.getFreeHeap());
    }
}

// ==================== 12. SERIAL DIAGNOSTICS & NUT BAM ====================
void printDiagnosticSummary() {
    char dispInfo[24];
    formatDisplayInfo(dispInfo, sizeof(dispInfo));
    Serial.println("-----------------------------------------------------------");
    Serial.printf("[MASTER ESP8266] MAC=%s | WiFi=%s (IP=%s, CH=%u) | EMQX=%s | Heap=%uB\n",
                  WiFi.macAddress().c_str(),
                  WiFi.status() == WL_CONNECTED ? "OK" : "OFF",
                  WiFi.localIP().toString().c_str(), (unsigned)currentChannel,
                  mqtt.connected() ? "ONLINE" : "OFFLINE", (unsigned)ESP.getFreeHeap());
    Serial.printf("[MAN HINH I2C]   %s | Chan=%s (SDA=GPIO%u, SCL=GPIO%u) | Xoay=%s\n",
                  dispInfo, getActivePinsLabel(), (unsigned)activeSdaPin, (unsigned)activeSclPin,
                  oledFlipped180 ? "180" : "0");
    Serial.printf("[ESP-NOW]        Slave=%s | RX=%lu (bad=%lu) | PING=%lu (ok=%lu/err=%lu) | CMD=%lu | PUB=%lu (err=%lu, %dB)\n",
                  espNowLocked ? "DA KET NOI" : "DANG TIM",
                  (unsigned long)rxCount, (unsigned long)rxBadCount,
                  (unsigned long)txPingCount, (unsigned long)txOkCount, (unsigned long)txFailCount,
                  (unsigned long)txCmdCount, (unsigned long)mqttPubCount, (unsigned long)mqttPubFailCount, lastPubBytes);
    if (hasValidData) {
        Serial.printf("[SLAVE ESP32]    MAC=%02X:%02X:%02X:%02X:%02X:%02X | IP=%u.%u.%u.%u | Xe=%u/4 (Trong:%u/4) | P%u\n",
                      esp32PeerMac[0], esp32PeerMac[1], esp32PeerMac[2],
                      esp32PeerMac[3], esp32PeerMac[4], esp32PeerMac[5],
                      (unsigned)liveStatus.ipOctets[0], (unsigned)liveStatus.ipOctets[1],
                      (unsigned)liveStatus.ipOctets[2], (unsigned)liveStatus.ipOctets[3],
                      (unsigned)liveStatus.parkedCount, (unsigned)(4 - min<uint8_t>(4, liveStatus.parkedCount)),
                      (unsigned)liveStatus.priorityNum);
    }
    Serial.println("-----------------------------------------------------------");
}

void handleSerialCommands() {
    if (!Serial.available()) return;
    String cmd = Serial.readStringUntil('\n');
    cmd.trim();
    if (cmd.length() == 0) return;

    if (cmd.equalsIgnoreCase("INFO")) {
        printDiagnosticSummary();
    } else if (cmd.equalsIgnoreCase("I2C")) {
        diagnoseEsp8266I2cBus();
        if (initI2cDisplay(false)) renderDisplay();
    } else if (cmd.equalsIgnoreCase("SCAN")) {
        initI2cDisplay(true);
        renderDisplay();
    } else if (cmd.equalsIgnoreCase("RESYNC")) {
        espNowLocked = false;
        sendEspNowPing(false);
        renderDisplay();
    } else if (cmd.equalsIgnoreCase("PAGE")) {
        displayMode = (displayMode + 1) % 3;
        Serial.printf("[UI] Che do hien thi -> %u (0=Don gian 0/4 XE, 1=Chi tiet, 2=Ket noi)\n", (unsigned)displayMode);
        renderDisplay();
    } else if (cmd.equalsIgnoreCase("SH1106")) {
        preferSsd1306 = false;
        initI2cDisplay(true);
        renderDisplay();
    } else if (cmd.equalsIgnoreCase("SSD1306")) {
        preferSsd1306 = true;
        initI2cDisplay(true);
        renderDisplay();
    } else if (cmd.equalsIgnoreCase("FLIP")) {
        oledFlipped180 = !oledFlipped180;
        if (displayKind == DISP_OLED_SH1106 || displayKind == DISP_OLED_SSD1306) {
            activeOled->setDisplayRotation(oledFlipped180 ? U8G2_R2 : U8G2_R0);
            renderDisplay();
        }
        Serial.printf("[UI] Xoay man hinh -> %s do\n", oledFlipped180 ? "180" : "0");
    }
}

void handleModeButton() {
    const bool reading = digitalRead(PIN_BTN_MODE);
    const unsigned long now = millis();
    if (reading != lastBtnState && (now - lastBtnChangeMs > 60UL)) {
        lastBtnChangeMs = now;
        lastBtnState = reading;
        if (reading == LOW) {
            displayMode = (displayMode + 1) % 3;
            renderDisplay();
        }
    }
}

// ==================== 13. SETUP & LOOP ====================
void setup() {
    Serial.begin(115200);
    delay(250);
    Serial.println("\n=======================================================");
    Serial.println("  SEPCS [ESP8266 MASTER] — GATEWAY WEB + MAN HINH I2C");
    Serial.println("=======================================================");

    pinMode(PIN_STATUS_LED, OUTPUT);
    digitalWrite(PIN_STATUS_LED, HIGH);
    pinMode(PIN_BTN_MODE, INPUT_PULLUP);

    // 1. Khoi tao man hinh I2C ngay lap tuc de hien trang thai khoi dong
    initI2cDisplay(true);
    renderDisplay();

    // 2. Ket noi Wi-Fi truoc de khoa dung kenh Wi-Fi trung voi ESP32 Slave (COM3)
    connectWifiProfilesOnBoot();

    // 3. Khoi tao ESP-NOW (sau khi Wi-Fi da chon kenh!)
    if (esp_now_init() != 0) {
        Serial.println("[ESP-NOW] LOI esp_now_init()! Khoi dong lai sau 2s...");
        delay(2000);
        ESP.restart();
    }
    espNowReady = true;
    esp_now_set_self_role(ESP_NOW_ROLE_COMBO);
    esp_now_register_send_cb(onEspNowDataSent);
    esp_now_register_recv_cb(onEspNowDataRecv);

    if (WiFi.status() == WL_CONNECTED) {
        syncEspNowPeerChannel((uint8_t)WiFi.channel());
    } else {
        setOfflineEspNowChannel(1);
    }

    // 4. Cau hinh EMQX Cloud TLS (BearSSL buffer 2048/2048 + MQTT 2048B du cho goi /status day du 4 o!)
    mqttNet.setInsecure();
    mqttNet.setBufferSizes(2048, 2048);
    mqtt.setServer(MQTT_HOST, MQTT_PORT);
    mqtt.setBufferSize(3072);
    mqtt.setKeepAlive(30);
    mqtt.setSocketTimeout(5);
    mqtt.setCallback(onMqttMessage);

    // 5. Ban ngay goi PING tim ESP32 Slave
    sendEspNowPing(false);
    lastPingMs = millis();
    renderDisplay();

    Serial.printf("[MASTER] MAC=%s | CH=%u | San sang ghep cap ESP32 Slave & day Web!\n",
                  WiFi.macAddress().c_str(), (unsigned)currentChannel);
}

void loop() {
    const unsigned long now = millis();

    handleSerialCommands();
    handleModeButton();
    ensureMasterWifiAndMqtt();
    if (mqtt.connected()) {
        mqtt.loop();
        publishSepcsQueuedAck();
    }

    // 1. Xu ly goi ESP-NOW tu ESP32 Slave
    if (rxPacketPending) {
        noInterrupts();
        SepcsEspNowStatus pkt = rxStagingPkt;
        uint8_t srcMac[6];
        memcpy(srcMac, rxStagingMac, 6);
        rxPacketPending = false;
        interrupts();

        const bool firstLock  = !espNowLocked;
        const bool macChanged = (memcmp(esp32PeerMac, srcMac, 6) != 0);

        liveStatus      = pkt;
        hasValidData    = true;
        espNowLocked    = true;
        everConnected   = true;
        rxCount++;
        lastValidRxMs   = now;
        ledBlinkUntilMs = now + 40UL;

        if (firstLock || macChanged) {
            memcpy(esp32PeerMac, srcMac, 6);
            uint8_t targetCh = (WiFi.status() == WL_CONNECTED)
                                   ? (uint8_t)WiFi.channel()
                                   : ((pkt.wifiChannel >= 1 && pkt.wifiChannel <= 13) ? pkt.wifiChannel : currentChannel);
            if (WiFi.status() != WL_CONNECTED) setOfflineEspNowChannel(targetCh);
            else                               syncEspNowPeerChannel(targetCh);

            const uint8_t peerCh = getEffectivePeerChannel(targetCh);
            if (!esp_now_is_peer_exist(esp32PeerMac)) {
                esp_now_add_peer(esp32PeerMac, ESP_NOW_ROLE_COMBO, peerCh, NULL, 0);
            } else {
                esp_now_set_peer_channel(esp32PeerMac, peerCh);
            }
            loading100UntilMs      = now + LOADING_100_HOLD_MS;
            connectedBannerUntilMs = loading100UntilMs + CONNECTED_BANNER_MS;
            Serial.printf("\n[MASTER <-> SLAVE] DA KET NOI ESP32! MAC=%02X:%02X:%02X:%02X:%02X:%02X | CH=%u | Xe=%u/4\n",
                          esp32PeerMac[0], esp32PeerMac[1], esp32PeerMac[2],
                          esp32PeerMac[3], esp32PeerMac[4], esp32PeerMac[5],
                          (unsigned)targetCh, (unsigned)pkt.parkedCount);
            if (mqtt.connected()) {
                String lwtTopic = String(MQTT_PREFIX) + "/lwt";
                mqtt.publish(lwtTopic.c_str(), "online", true);
            }
            sendEspNowPing(true);
            lastPingMs = now;
        }

        // Day ngay len Web neu trang thai thay doi (0ms cho!)
        uint32_t curHash = computeLiveStatusHash();
        if (mqtt.connected() && (firstLock || curHash != lastPubSigHash)) {
            publishMasterStatusToWeb(firstLock);
        }

        renderDisplay();
        lastDisplayMs = now;
    }

    // 2. Kiem tra mat ket noi voi ESP32 Slave (> 6.5s) -> cap nhat LWT "offline" ngay de Web khong treo so cu!
    if (espNowLocked && (now - lastValidRxMs > LINK_TIMEOUT_MS)) {
        espNowLocked = false;
        Serial.println("[MASTER] Mat tin hieu ESP32 Slave (>6.5s) -> bao Web offline & tu dong ket noi lai...");
        if (mqtt.connected()) {
            String lwtTopic = String(MQTT_PREFIX) + "/lwt";
            mqtt.publish(lwtTopic.c_str(), "offline", true);
        }
        renderDisplay();
        lastDisplayMs = now;
    }

    // 3. Chu dong gui PING tim/giu ket noi voi ESP32 Slave
    if (!espNowLocked) {
        if (WiFi.status() == WL_CONNECTED) {
            if (now - lastPingMs >= PING_SEARCH_MS) {
                lastPingMs = now;
                syncEspNowPeerChannel((uint8_t)WiFi.channel());
                sendEspNowPing(false);
            }
        } else if (!wifiConnectingNow) {
            // Chi quet kenh ESP-NOW 1..13 khi KHONG trong cua so cho WiFi.begin() (tranh pha ngang Wi-Fi!)
            if (now - lastPingMs >= CHANNEL_HOP_MS) {
                lastPingMs = now;
                setOfflineEspNowChannel((uint8_t)((currentChannel % 13) + 1));
                sendEspNowPing(false);
            }
        }
    } else if (now - lastPingMs >= KEEPALIVE_PING_MS) {
        lastPingMs = now;
        sendEspNowPing(true);
    }

    // 4. Day heartbeat /status dinh ky len EMQX/Web (1.5s)
    if (mqtt.connected() && espNowLocked && hasValidData && (now - lastMqttPubMs >= MQTT_HEARTBEAT_MS)) {
        publishMasterStatusToWeb(false);
    }

    // 5. Cam nong man hinh I2C neu luc khoi dong chua thay
    if (displayKind == DISP_NONE && (now - lastI2cRetryMs >= I2C_HOTPLUG_MS)) {
        lastI2cRetryMs = now;
        if (initI2cDisplay(false)) renderDisplay();
    }

    // 6. Lam moi man hinh dinh ky (90ms luc dang loading/hieu ung -> 300ms khi on dinh)
    const uint32_t dispInterval = (!espNowLocked || now < connectedBannerUntilMs) ? LOADING_REFRESH_MS : DISPLAY_REFRESH_MS;
    if (now - lastDisplayMs >= dispInterval) {
        lastDisplayMs = now;
        renderDisplay();
    }

    // 7. LED bao trang thai tren NodeMCU
    const bool isEmerg = espNowLocked && ((liveStatus.systemFlags & (1 << 0)) != 0);
    if (isEmerg) {
        digitalWrite(PIN_STATUS_LED, ((now / 150UL) % 2UL == 0) ? LOW : HIGH);
    } else if (now < ledBlinkUntilMs) {
        digitalWrite(PIN_STATUS_LED, LOW);
    } else {
        digitalWrite(PIN_STATUS_LED, HIGH);
    }

    // 8. In bao cao gon moi 6 giay
    if (now - lastSerialLogMs >= 6000UL) {
        lastSerialLogMs = now;
        printDiagnosticSummary();
    }

    yield();
}
