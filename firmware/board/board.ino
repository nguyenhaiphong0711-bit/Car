/**
 * =========================================================================================
 * SEPCS — BAN NAP MACH ESP32 THUC TE (firmware/board/board.ino)
 * HE THONG BAI XE & TRAM SAC THONG MINH CHUAN PCCC EV (P0 -> P5) — EMQX CLOUD + SUPABASE
 * =========================================================================================
 * Thiet ke khop 100% voi so do ban giao sa ban thuc te (docs/BAN-GIAO-SO-DO-MACH-ESP32.html):
 *   - Wi-Fi  : Doi WIFI_SSID / WIFI_PASS o Muc 1 sang Wi-Fi thuc te cua phong/diem trinh chieu
 *   - HC-SR04: 4 cam bien co dinh, 4 chan TRIG rieng biet {D23, D19, D18, D17} ban luan phien xen ke (0 nhieu cheo!)
 *              ECHO qua bo chia ap 10k / (10k + 5.1k): D14 (A01), D27 (A02), D26 (A03), D25 (A04) + ngat cung IRAM_ATTR
 *   - DS18B20: 4 cam bien 3 chan gom chung D15 (VCC 3V3, GND chung, tro keo len 4.7k)
 *              Tu dong in ROM 8 byte cua 4 dau do len Serial luc khoi dong; ho tro gan co dinh bang SLOT_ROM_OVERRIDE
 *   - MQ-135 : AO qua bo chia ap 10k / (10k + 5.1k) -> D34 (5V * 0.6016 = 3.01V ~ 3700 ADC, lay trung binh 4 mau)
 *   - Relay  : IN -> D22 (Active-HIGH: HIGH dong COM-NO, LOW ngat).
 *              4 nhanh LED sac xanh la noi song song tu NO Relay -> 330 Ohm -> LED -> Cong tac gat -> GND
 *              (Khong dung PWM rieng tren D5/D18/D19/D21 -> giu trong D21 cho OLED SH1106)
 *   - Quat   : SIG -> D4 (MOS Module IRF520 dieu khien quat 5V + 2 LED xanh duong, co kick-start 150ms tu 0%->25%)
 *   - Barie  : Servo day vang -> D13, gan dao chieu tren sa ban (LEDC 50Hz 16-bit Kenh 0, khong dung ESP32Servo):
 *              1200 us = DONG (nam ngang), 950 us = GIUA, 680 us = MO an toan (xoay mem 25us/18ms + tu nha PWM sau 450ms!)
 *   - Coi    : Coi 3 chan VCC=3V3, I/O -> D33 (Active-LOW: LOW keu, HIGH tat)
 *   - OLED   : Man hinh OLED 1.3" 128x64 SH1106 I2C 100kHz (VCC=3V3, GND=GND, SCL=D32, SDA=D21) — DA BAT SAN (ENABLE_OLED_SH1106 = 1)
 *              Hien thi 4 o A1..A4, muc uu tien P0..P5, Nhiet/Gas/Quat, Relay/Barie, trang thai Camera/LAN & canh bao PCCC!
 *
 * Luu y: De chay mo phong tren Wokwi, su dung ban firmware/demo/demo.ino.
 *
 * Thu vien can cai trong Arduino IDE Library Manager (firmware/board/libraries.txt):
 *   - PubSubClient       (by Nick O'Leary)
 *   - OneWire
 *   - DallasTemperature
 *   - U8g2               (bat buoc cho man hinh OLED 1.3" SH1106 — cai trong Arduino Library Manager)
 */

#include <Arduino.h>
#include <esp_system.h>
#include <esp_random.h>
#include <stdlib.h>
#include "CommandProtocol.h"
#include <esp_timer.h>
#include "soc/gpio_reg.h"
#include <WiFi.h>
#include <WiFiUdp.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <PubSubClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>

SepcsCommandProtocol sepcsCommands;
uint32_t sepcsDeviceSeq = 0;
const char* sepcsHighestText() { static char text[24]; snprintf(text,sizeof(text),"%llu",(unsigned long long)sepcsCommands.highest); return text; }
void ensureSepcsIdentity() {
    if (sepcsCommands.boot[0]) return;
    snprintf(sepcsCommands.boot, sizeof(sepcsCommands.boot), "%08lx%08lx%08lx%08lx",
        (unsigned long)esp_random(), (unsigned long)esp_random(), (unsigned long)esp_random(), (unsigned long)esp_random());
}

// ==================== 1. CAU HINH WI-FI THUC TE (3 MANG TU DONG CHUYEN) ====================
// Uu tien #1: Wi-Fi 2.4GHz tai nha ("", cung LAN 192.168.1.x voi PC & Camera EZVIZ!)
// Uu tien #2: Hotspot 2.4GHz cua Nhom 5 ("")
// Uu tien #3: Wi-Fi tang 3 UET ("")
const char* WIFI_SSID         = "";
const char* WIFI_PASS         = "";
const char* WIFI_ALT_SSID     = "";
const char* WIFI_ALT_PASS     = "";
const char* WIFI_THIRD_SSID   = "";
const char* WIFI_THIRD_PASS   = "";
uint8_t     activeWifiSlot    = 0; // 0 = Nha 2.4GHz, 1 = , 2 = 

static bool getWifiProfile(uint8_t slot, const char*& outSsid, const char*& outPass) {
    if (slot == 0) { outSsid = WIFI_SSID;       outPass = WIFI_PASS;       }
    else if (slot == 1) { outSsid = WIFI_ALT_SSID;   outPass = WIFI_ALT_PASS;   }
    else if (slot == 2) { outSsid = WIFI_THIRD_SSID; outPass = WIFI_THIRD_PASS; }
    else { outSsid = ""; outPass = ""; return false; }
    return (outSsid != nullptr && strlen(outSsid) > 0 && strcmp(outSsid, "TEN_WIFI_CUA_BAN") != 0);
}

// ==================== 2. CAU HINH EMQX CLOUD (DA GIAO CHO ESP8266 MASTER COM4 DAM NHIEM!) ====================
#define ENABLE_EMQX_MQTT        0      // 0 = ESP32 la SLAVE, khong gui truc tiep Web -> ESP8266 Master (COM4) dam nhiem EMQX/Web!
const char*    MQTT_HOST      = "m116b616.ala.asia-southeast1.emqxsl.com";
const uint16_t MQTT_PORT      = 8883;
const char*    MQTT_USER      = "sepcs_device";
const char*    MQTT_PASS      = "";
const char*    MQTT_PREFIX    = "sepcs/v1/lot1";

// ==================== 2B. DONG BO TRUC TIEP LAN UDP (CAMERA_VISION <-> ESP32 SLAVE TAI BIEN) ====================
#define ENABLE_LAN_EDGE_SYNC    1      // 1 = Chu dong bat tay truc tiep Camera_Vision <-> ESP32 Slave qua Wi-Fi LAN (~3-15ms)
constexpr uint16_t LAN_UDP_PORT            = 18892; // Cong ESP32 lang nghe SEPCS_EDGE_HELLO / SEPCS_EDGE_SYNC
constexpr uint16_t CAM_DISCOVERY_PORT      = 18893; // Cong ESP32 phat beacon chu dong tim Camera_Vision trong cung Wi-Fi
constexpr uint32_t EDGE_BEACON_INTERVAL_MS = 3000UL;
constexpr uint32_t EDGE_PEER_TIMEOUT_MS    = 12000UL;

// ==================== 2C. DONG BO 2 CHIEU ESP-NOW VOI ESP8266 MASTER (COM4 -> WEB + MAN HINH I2C) ====================
#define ENABLE_ESPNOW_DISPLAY      1      // 1 = ESP32 Slave dong bo 2 chieu voi ESP8266 Master qua ESP-NOW v2
constexpr uint32_t ESPNOW_PUSH_INTERVAL_MS = 500UL;   // Phat dinh ky 2Hz + ban ngay lap tuc khi co thay doi su kien / PING / CMD
constexpr uint32_t ESPNOW_PEER_TIMEOUT_MS  = 15000UL; // Qua 15s khong thay PING -> van broadcast de Master tu ghep lai

// ==================== 3. CAU HINH SUPABASE DATABASE (24/7) ====================
#define ENABLE_SUPABASE_PUSH    0      // 0 = Cloud Hub (qua ESP8266 Master -> EMQX) luu Supabase tap trung
const char* SUPABASE_URL      = "https://sqadoiwublxjkuuubyku.supabase.co";
const char* SUPABASE_API_KEY  = "";

// ==================== 4. CAU HINH PHAN CUNG MACH BAN ESP32 THAT ====================
// So luong cam bien sieu am HC-SR04 co dinh tren mach ban: du 4 o — KHOP 100% sa ban that & BenchParking.ino (feat/ev-safety-lab):
//   A01 (Slot 1) = D14 | A02 (Slot 2) = D27 | A03 (Slot 3) = D26 | A04 (Slot 4) = D25
#define ACTIVE_ULTRASONIC_COUNT 4

// Man hinh OLED 1.3" 128x64 SH1106 I2C (VCC=3V3 [CAM 5V!], GND=GND, SCL=D32, SDA=D21):
// Da bat mac dinh (= 1). Neu thao man hinh, mach tu dong phat hien khong co I2C 0x3C/0x3D va bo qua an toan.
#define ENABLE_OLED_SH1106      1

// 4 chan TRIG rieng biet cho 4 HC-SR04 -> ban luan phien xen ke (A01->A03->A02->A04), TRIET TIEU 100% nhieu cheo am thanh!
// Noi thang GPIO ESP32 -> TRIG HC-SR04 (khong can chia ap); ECHO giu nguyen qua chia ap 10k / (10k + 5.1k).
const uint8_t PIN_TRIG[4]     = {23, 19, 18, 17}; // A01(D23), A02(D19), A03(D18), A04(D17/TX2)
const uint8_t PIN_ECHO[4]     = {14, 27, 26, 25}; // Khop 100% BenchParking.ino & Camera: A01(D14), A02(D27), A03(D26), A04(D25)

#define PIN_ONEWIRE_DATA        15     // Bus OneWire 4x DS18B20 (VCC=3V3, tro keo len 4.7k)
#define PIN_GAS_AOUT            34     // MQ-135 AO qua chia ap 10k / (10k + 5.1k)
#define PIN_SERVO_BARRIER       13     // Day tin hieu vang servo barie
#define PIN_FAN_PWM             4      // SIG toi MOS Module IRF520 (quat 5V + 2 LED xanh duong)
#define PIN_MASTER_RELAY        22     // IN cua Relay tong (HIGH dong COM-NO, LOW ngat)
#define PIN_BUZZER              33     // I/O coi 3 chan (VCC=3V3, Active-LOW: LOW keu, HIGH tat)

#define PIN_OLED_SDA            21     // I2C SDA cho OLED SH1106 (khong dung lam PWM sac!)
#define PIN_OLED_SCL            32     // I2C SCL cho OLED SH1106

const char* SLOT_IDS[4]       = {"A01", "A02", "A03", "A04"};

#define RELAY_CLOSED            HIGH   // Active-HIGH: HIGH dong COM-NO cap 3V3 cho nhanh LED sac
#define RELAY_TRIPPED           LOW    // Active-HIGH: LOW ngat Relay

#define BUZZER_ACTIVE_LEVEL     LOW    // Coi 3 chan mach that: LOW keu, HIGH tat
#define BUZZER_IDLE_LEVEL       HIGH

// Servo D13 gan dao chieu tren sa ban thuc te (dong bo chuan BenchParking.ino commit 91f9146):
//   1200 us = DONG (nam ngang), 950 us = GIUA, 680 us = MO an toan (tranh kich nguong nhua SG90!)
//   Xoay nhanh em 65 us / 10 ms (~80 ms cho hanh trinh 520 us — nhanh gap 4.7x!), giu 280 ms roi tu nha PWM chong re/ket!
constexpr uint16_t SERVO_CLOSED_US           = 1200;
constexpr uint16_t SERVO_MID_US              = 950;
constexpr uint16_t SERVO_OPEN_US             = 680;
constexpr uint16_t SERVO_PRESET_US[3]        = {SERVO_MID_US, SERVO_CLOSED_US, SERVO_OPEN_US};
constexpr uint16_t SERVO_MIN_SAFE_US         = 600;
constexpr uint16_t SERVO_MAX_SAFE_US         = 2400;
constexpr uint16_t SERVO_STEP_US             = 65;
constexpr uint32_t SERVO_STEP_INTERVAL_MS    = 10;
constexpr uint32_t SERVO_SETTLE_MS           = 280;
constexpr uint8_t  SERVO_LEDC_CHANNEL        = 0;     // Kenh 0 / Timer 0 (50 Hz, 16-bit) — tach biet hoan toan voi Quat!
constexpr uint8_t  FAN_LEDC_CHANNEL          = 4;     // Kenh 4 / Timer 2 (5000 Hz, 8-bit) — tranh xung dot timer voi Servo!

// Gan ROM co dinh cho 4 dau do DS18B20 thuc te (tuy chon):
// - De nguyen toan so 0x00 -> mach tu dong quet & gan 1-1 theo thu tu phat hien tren bus OneWire.
// - Muon khoa dung dau do vao tung o A01..A04: mo Serial Monitor 115200 luc khoi dong (hoac go "ROM"),
//   copy 8 byte ROM cua tung cam bien dan vao bang ben duoi.
const uint8_t SLOT_ROM_OVERRIDE[4][8] = {
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00}, // A01
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00}, // A02
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00}, // A03
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00}  // A04
};

#if ENABLE_OLED_SH1106
    #include <Wire.h>
    #include <U8g2lib.h>
    // Truyen ro PIN_OLED_SCL (D32) & PIN_OLED_SDA (D21) de U8g2 KHONG reset I2C ve mac dinh D22 (trung chan Relay!)
    // Ho tro ca 2 chip pho bien: SSD1306/SSD1315 0.96" (mac dinh — dung lenh 0x8D 0x14) & SH1106 1.3"
    U8G2_SSD1306_128X64_NONAME_F_HW_I2C oledSsd1306(U8G2_R0, U8X8_PIN_NONE, PIN_OLED_SCL, PIN_OLED_SDA);
    U8G2_SH1106_128X64_NONAME_F_HW_I2C  oledSh1106(U8G2_R0, U8X8_PIN_NONE, PIN_OLED_SCL, PIN_OLED_SDA);
    U8G2*   activeOled     = &oledSsd1306;
    bool    oledUseSh1106  = false; // Mac dinh SSD1306/SSD1315; go Serial "SH1106" / "SSD1306" de doi
    bool    oledFlipped180 = false; // Mac dinh 0 do (xuoi chieu tren sa ban); go "FLIP" de dao 180 do neu can
    bool    oledReady      = false;
    uint8_t oledI2cAddr    = 0x3C;
#endif

// ==================== 5. NGUONG AN TOAN PCCC, HIEU CHUAN MQ-135 & CHU KY ====================
#define DIST_PARKED_LIMIT       10.0f  // <= 10.0 cm on dinh -> xac nhan CO XE (3s dong thuan Camera AI, 30s doc lap)
#define DIST_EMPTY_LIMIT        12.0f  // >= 12.0 cm -> xac nhan TRONG (hysteresis 2cm, thap hon nen trong 13.5-14.0cm tren sa ban!)
#define TEMP_WARN_LIMIT         40.0f  // >= 40C: Canh bao P3, khoa san quat D4 >= 50% (mach that khong co PWM sac)
#define TEMP_HIGH_LIMIT         50.0f  // >= 50C: Quat toi thieu 75%
#define TEMP_DANGER_LIMIT       60.0f  // >= 60C: Ngat khan PCCC, quat 100%
#define ROR_LIMIT               0.5f   // >= 0.5 C/s: Ngat khan PCCC

// Hieu chuan MQ-135 tren mach that qua bo chia ap 10k / (10k + 5.1k) (ty le 15.1/25.1 = 0.6016):
//   AO max 5.0V -> V_D34 max ~3.01V (~3700 ADC tren ESP32 12-bit).
//   (Luu y: MQ-135 can khoang 30-60 giay lam nong dien tro dot khi moi cap dien; co the chinh lai 2 hang so nay theo thuc te.)
#define GAS_ADC_MAX             3700
#define GAS_WARN_PCT            40     // >= 40%: Quat toi thieu 50%
#define GAS_HIGH_PCT            70     // >= 70%: Quat toi thieu 75%
#define GAS_FIRE_LIMIT          3350   // >= 3350 ADC (~90% tran chia ap): Ngat khan PCCC
constexpr uint32_t GAS_HOLD_MS  = 1500UL; // Chong nhieu xung gia MQ-135: duy tri >= nguong lien tuc 1.5s moi kich P0

// Bo loc sieu am HC-SR04 4 tang — BAN LUAN PHIEN 4 CHAN TRIG RIENG + NGAT CUNG IRAM_ATTR + BU NHIET DO DS18B20:
//   Tang 1: Ban xen ke A01->A03->A02->A04 (3 mau/o, cach 28ms khu doi am, 0% nhieu cheo) -> Median-3 + trung binh inlier ±2.5cm
//   Tang 2: Innovation Gating (nhay > 6.0cm xac nhan 2 chu ky -> chot thang so thuc, chan xung gia 1 chu ky!)
//   Tang 3: Bo loc Kalman 1D vo huong (Q=0.15, R=0.65) bam muot va on dinh ±0.1cm
//   Tang 4: Deadband min 2 vung (0.20cm <= 16cm; 0.40cm > 16cm) + hien thi chuan 0.1cm + Miss Tolerance 3
constexpr uint32_t ECHO_WINDOW_US              = 18000UL; // 18ms (~310cm, du lon hon tam hop le 200cm va khong treo khi OOR)
constexpr size_t   ULTRASONIC_BURST_SAMPLES    = 3;
constexpr uint32_t ULTRASONIC_INTER_PING_MS    = 28UL;    // Nghi 28ms giua 2 xung xen ke (~112ms giua 2 lan ban cua cung 1 o)
constexpr float    ULTRASONIC_INLIER_TOL_CM    = 2.5f;
constexpr float    KF_ULTRA_Q                  = 0.15f;   // Nhieu qua trinh (on dinh khi dung yen, bam muot khi xe di chuyen)
constexpr float    KF_ULTRA_R                  = 0.65f;   // Phuong sai nhieu do thap nho ngat cung IRAM_ATTR + 0 nhieu cheo
constexpr float    KF_ULTRA_SPIKE_R            = 24.0f;   // Phuong sai cuc lon cho xung nhay dot ngot 1 chu ky -> triet tieu nhay gia!
constexpr float    KF_ULTRA_JUMP_GATE_CM       = 6.0f;    // Nguong phat hien nhay dot ngot (>6.0cm can xac minh 2 chu ky)
constexpr float    KF_ULTRA_STEP_AGREE_CM      = 3.0f;    // 2 chu ky lech nhau <= 3.0cm -> chot ngay gia tri moi!
constexpr float    KF_ULTRA_MAX_STEADY_STEP_CM = 3.5f;    // Chan buoc nhay toi da moi chu ky khi chua xac nhan doi trang thai
constexpr float    ULTRASONIC_NEAR_ZONE_CM     = 16.0f;   // Deadband min 0.20cm phu tron vung <= 16cm quanh moc 10.0cm!
constexpr float    ULTRASONIC_NEAR_DEADBAND_CM = 0.20f;
constexpr float    ULTRASONIC_FAR_DEADBAND_CM  = 0.40f;
constexpr uint8_t  ULTRASONIC_MISS_TOLERANCE   = 3;
constexpr uint32_t AUTO_BARRIER_MIN_OPEN_MS    = 900UL;  // Giu mo toi thieu 0.9s (Camera Kalman 1D da giu 1.25s) de khong chan lenh DONG hop le!

// Tan so PWM cho MOS Module IRF520 (5kHz khong nhay LED; neu quat 5V keu rit co the doi thanh 1000 hoac 25000)
#define FAN_PWM_FREQ_HZ         5000
#define FAN_KICKSTART_MS        150UL  // Kich 100% trong 150ms khi quat 5V khoi dong tu 0% len muc thap (25%)

constexpr int      DEFAULT_FAN_PCT           = 25;      // 5 muc quat: 0 / 25 / 50 / 75 / 100% (mac dinh 25%)
constexpr uint32_t PARK_CONFIRM_MS            = 30000UL; // Du phong 1 minh HC-SR04 (mat Camera): 30s chong nhieu
constexpr uint32_t PARK_FAST_DUAL_CONFIRM_MS  = 3000UL;  // Dong thuan kep (Camera AI + HC-SR04): xac nhan nhanh 3s!
constexpr uint32_t EMPTY_CONFIRM_MS           = 2500UL;  // Doc lap HC-SR04: duy tri >= 12.0cm lien tuc 2.5s xac nhan ROI O
constexpr uint32_t EMPTY_FAST_DUAL_CONFIRM_MS = 1000UL;  // Dong thuan kep (Camera bao TRONG + HC-SR04 > 10.0cm): 1.0s xac nhan ROI O!
constexpr uint32_t CYCLE_INTERVAL_MS         = 600UL;   // Chu ky quet 600ms (chua 5 xung sieu am loc 3 tang ~140ms; UDP/Servo van <10ms!)
constexpr uint32_t DS18B20_CONV_MS           = 780UL;   // Thoi gian chuyen doi 12-bit DS18B20 (non-blocking)
constexpr uint32_t MQTT_PUB_INTERVAL_MS      = 1000UL;  // Heartbeat EMQX 1s khi dung yen (doi trang thai ban tuc thi!)
constexpr uint32_t SUPABASE_INTERVAL_MS      = 15000UL; // Luu lich su Supabase moi 15s (tu nhuong Hub khi Hub online)
constexpr uint32_t MQTT_RETRY_MS             = 5000UL;  // Thu noi lai EMQX moi 5s neu rot mang

// ==================== 6. DOI TUONG & BIEN TRANG THAI ====================
OneWire oneWire(PIN_ONEWIRE_DATA);
DallasTemperature tempSensors(&oneWire);

bool          servoReady               = false;
bool          servoInitialized         = false;
bool          servoActive              = false;
bool          servoManualPulseOverride = false;
uint16_t      servoCurrentUs           = SERVO_CLOSED_US;
uint16_t      servoTargetUs            = SERVO_CLOSED_US;
uint32_t      servoLastStepMs          = 0;
uint32_t      servoReachedMs           = 0;
uint32_t      servoLastActiveMs        = 0;

WiFiClientSecure mqttNet;
PubSubClient mqtt(mqttNet);
#if ENABLE_LAN_EDGE_SYNC
WiFiUDP       lanUdp;
bool          lanUdpStarted    = false;
IPAddress     camEdgeIp;
uint16_t      camEdgePort      = 0;
unsigned long lastCamEdgeRxMs  = 0;
IPAddress     lastHubLanIp;
uint16_t      lastHubLanPort   = 0;
unsigned long lastHubLanRxMs   = 0;
unsigned long lastEdgeBeaconMs = 0;
uint32_t      lastSyncSeq      = 0;
String        lastEdgePeerRole = "none";
#endif
String    lastEventSig   = "";

DeviceAddress slotAddresses[4];
int           slotToIndex[4]       = {0, 1, 2, 3};
bool          sensorMapped[4]      = {false, false, false, false};

float distances[4]                 = {200.0f, 200.0f, 200.0f, 200.0f};
bool  ultraHasState[4]             = {false, false, false, false};
float ultraKfX[4]                  = {200.0f, 200.0f, 200.0f, 200.0f};
float ultraKfP[4]                  = {1.0f, 1.0f, 1.0f, 1.0f};
float ultraJumpCandCm[4]           = {200.0f, 200.0f, 200.0f, 200.0f};
uint8_t ultraJumpStreak[4]         = {0, 0, 0, 0};
float ultraDisplayCm[4]            = {200.0f, 200.0f, 200.0f, 200.0f};
float ultraLastRawCm[4]            = {200.0f, 200.0f, 200.0f, 200.0f};
uint8_t ultraMissCount[4]          = {0, 0, 0, 0};
uint8_t ultraNoEchoStreak[4]       = {0, 0, 0, 0};
bool    slotUltraFault[4]          = {false, false, false, false};
bool    slotUltraOutOfRange[4]     = {false, false, false, false};
unsigned long parkHoldStartMs[4]   = {0, 0, 0, 0};
unsigned long parkDropStartMs[4]   = {0, 0, 0, 0};
unsigned long emptyHoldStartMs[4]  = {0, 0, 0, 0};
uint16_t parkConfirmSec[4]         = {0, 0, 0, 0};
bool  isOccupied[4]                = {false, false, false, false};
float temperatures[4]              = {25.0f, 25.0f, 25.0f, 25.0f};
float prevTemps[4]                 = {25.0f, 25.0f, 25.0f, 25.0f};
float tempRates[4]                 = {0.0f, 0.0f, 0.0f, 0.0f};
bool  tempProbeActive[4]           = {false, false, false, false};
bool  wasProbeActive[4]            = {false, false, false, false};
bool  slotTempFault[4]             = {false, false, false, false};
bool  slotLiveTempOk[4]            = {false, false, false, false};
float slotLiveTempC[4]             = {0.0f, 0.0f, 0.0f, 0.0f};
uint8_t tempBadStreak[4]           = {0, 0, 0, 0};
uint8_t tempGoodStreak[4]          = {0, 0, 0, 0};
uint8_t rorSpikeStreak[4]          = {0, 0, 0, 0};
unsigned long lastSlotTempMs[4]    = {0, 0, 0, 0};
int   chargingPower[4]             = {0, 0, 0, 0};
bool  slotChargeAllowed[4]         = {true, true, true, true};
bool  slotApprovedForCharge[4]     = {false, false, false, false};
bool  camLinkOnline                = false;
unsigned long lastCamSyncMs        = 0;
bool  hasCamOccupiedField          = false;
bool  camOccupied[4]               = {false, false, false, false};
bool  camCableConnected[4]         = {false, false, false, false};
bool  camAligned[4]                = {true, true, true, true};
uint8_t camAlignCode[4]            = {0, 0, 0, 0}; // 0=NONE, 1=ALIGNED, 2=TILTED, 3=MISALIGNED
uint8_t camCableCode[4]            = {0, 0, 0, 0}; // 0=NONE, 1=IN_SLOT_UNPLUGGED, 2=CONNECTED
bool  camOccluded                  = false;
bool  camPcccAlarm                 = false;

int   gasValue                     = 0;
int   gasPct                       = 0;
unsigned long gasHighSinceMs       = 0;
float maxTempC                     = 25.0f;
bool  anyTempProbeActive           = false;
int   parkedCount                  = 0;
int   faultedSlotCount             = 0;
bool  anyCarParked                 = false;
bool  warmOverheat                 = false;
bool  sensorEmergency              = false;
bool  p0SafetyLatched              = false;
unsigned long safeBelowSinceMs     = 0;
bool  safeForResetNow              = false;
unsigned long resetWaitRemainMs    = 0;
bool  manualEmergency              = false;
bool  systemStopped                = false;
bool  isEmergency                  = false;
bool  manualBarrierOpen            = false;
unsigned long lastAutoBarrierOpenMs = 0;
unsigned long manualGateOverrideStartMs = 0;
bool  manualGateOverrideActive     = false;
bool  manualBuzzerOn               = false;
int   manualFanLevel               = -1;
int   effectiveFanPct              = 0;
int   lastAppliedFanPct            = 0;
bool  fanKickActive                = false;
unsigned long fanKickEndMs         = 0;
bool  relayCurrentlyClosed         = false;
unsigned long relayTestUntilMs     = 0;
bool  buzzerCurrentlyOn            = false;

String currentFsmState             = "NORMAL";
String prevFsmState                = "NORMAL";
String activePriorityLevel         = "P5";
String activePriorityReason        = "Standby Zero-Power (0/4 xe - Ngat Relay D22)";

bool          tempConversionPending = false;
unsigned long tempConversionStartMs = 0;
unsigned long lastTempReadMs        = 0;
unsigned long lastCycleMs           = 0;
unsigned long lastMqttPubMs         = 0;
unsigned long lastMqttTryMs         = 0;
unsigned long lastSupabaseMs        = 0;
unsigned long lastWifiTryMs         = 0;
unsigned long lastSerialLogMs       = 0;
unsigned long lastOledDrawMs        = 0;

// ==================== 7. DIEU KHIEN CO CAU CHAP HANH MACH THAT ====================
void setBuzzerOutput(bool on) {
    buzzerCurrentlyOn = on;
    digitalWrite(PIN_BUZZER, on ? BUZZER_ACTIVE_LEVEL : BUZZER_IDLE_LEVEL);
}

// Dieu khien Servo Barie D13 bang LEDC goc (50Hz 16-bit Kenh 0) + xoay mem 25us/18ms + tu nha PWM sau 450ms
bool outputBarrierServoPulse(uint16_t pulseUs) {
    #if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
        if (!servoReady) {
            servoReady = ledcAttachChannel(PIN_SERVO_BARRIER, 50, 16, SERVO_LEDC_CHANNEL);
        }
        if (!servoReady) {
            Serial.println("[SERVO] LOI khoi tao LEDC PWM D13!");
            return false;
        }
        const uint32_t duty = (pulseUs == 0) ? 0UL : ((uint32_t)pulseUs * 65536UL / 20000UL);
        return ledcWrite(PIN_SERVO_BARRIER, duty);
    #else
        if (!servoReady) {
            ledcSetup(SERVO_LEDC_CHANNEL, 50, 16);
            ledcAttachPin(PIN_SERVO_BARRIER, SERVO_LEDC_CHANNEL);
            servoReady = true;
        }
        const uint32_t duty = (pulseUs == 0) ? 0UL : ((uint32_t)pulseUs * 65536UL / 20000UL);
        ledcWrite(SERVO_LEDC_CHANNEL, duty);
        return true;
    #endif
}

void commandBarrierServoUs(uint16_t pulseUs, bool forceReassert = false) {
    pulseUs = constrain(pulseUs, SERVO_MIN_SAFE_US, SERVO_MAX_SAFE_US);
    // Chi kich hoat lai PWM khi muc tieu thay doi (hoac ep re-assert), giu PWM = 0 khi dang dung yen de chong re/ket/nhieu OLED!
    if (servoInitialized && !forceReassert && pulseUs == servoTargetUs) {
        return;
    }
    const uint32_t now = millis();
    servoTargetUs = pulseUs;
    if (!servoInitialized) {
        servoCurrentUs = pulseUs;
        servoInitialized = true;
    }
    if (!outputBarrierServoPulse(servoCurrentUs)) return;
    servoActive = true;
    servoLastActiveMs = now;
    servoLastStepMs = now;
    servoReachedMs = (servoCurrentUs == servoTargetUs) ? now : 0;
    Serial.printf("[SERVO D13] Muc tieu: %u us (hien tai: %u us)\n", (unsigned)pulseUs, (unsigned)servoCurrentUs);
}

void serviceBarrierServo() {
    if (!servoActive || !servoReady) return;
    const uint32_t now = millis();
    servoLastActiveMs = now;
    if (servoCurrentUs != servoTargetUs) {
        if ((now - servoLastStepMs) < SERVO_STEP_INTERVAL_MS) return;
        servoLastStepMs = now;
        if (servoCurrentUs < servoTargetUs) {
            const uint16_t diff = servoTargetUs - servoCurrentUs;
            servoCurrentUs += (diff > SERVO_STEP_US) ? SERVO_STEP_US : diff;
        } else {
            const uint16_t diff = servoCurrentUs - servoTargetUs;
            servoCurrentUs -= (diff > SERVO_STEP_US) ? SERVO_STEP_US : diff;
        }
        outputBarrierServoPulse(servoCurrentUs);
        if (servoCurrentUs == servoTargetUs) {
            servoReachedMs = now;
        }
        return;
    }
    if (servoReachedMs == 0) {
        servoReachedMs = now;
        return;
    }
    if ((now - servoReachedMs) >= SERVO_SETTLE_MS) {
        // Tu dong nha xung PWM sau khi on dinh 450ms -> triet tieu re mo-to, sut ap 5V, ket cung SG90 & nhieu I2C OLED!
        outputBarrierServoPulse(0);
        servoActive = false;
        servoReachedMs = 0;
    }
}

// Mach ban thuc te: 4 nhanh LED xanh la chay song song sau NO Relay D22 + cong tac vat ly tung o.
// Ham nay cap nhat cong suat logic 0/100% (ON/OFF) de dong bo len Web SEPCS & Supabase, giu trong D21 cho OLED.
void setChargerPower(uint8_t slot, uint8_t powerPercent) {
    if (slot >= 4) return;
    chargingPower[slot] = powerPercent;
}

void writeRawFanDuty(int duty) {
    duty = constrain(duty, 0, 255);
    #if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
        ledcWrite(PIN_FAN_PWM, duty);
    #else
        ledcWrite(FAN_LEDC_CHANNEL, duty);
    #endif
}

void writeFanPwm(int pct) {
    pct = constrain(pct, 0, 100);
    const int prevPct = lastAppliedFanPct;
    effectiveFanPct   = pct;
    lastAppliedFanPct = pct;

    if (pct == 0) {
        fanKickActive = false;
        writeRawFanDuty(0);
        return;
    }

    // Kick-start 100% trong 150ms (khong block loop) de quat 5V thuc te thang ma sat tinh khi chay 25%
    if (prevPct == 0 && pct < 50) {
        fanKickActive = true;
        fanKickEndMs  = millis() + FAN_KICKSTART_MS;
        writeRawFanDuty(255);
        return;
    }

    if (!fanKickActive || pct >= 50) {
        fanKickActive = false;
        writeRawFanDuty((pct * 255) / 100);
    }
}

void serviceFanKickstart() {
    if (fanKickActive && (long)(millis() - fanKickEndMs) >= 0) {
        fanKickActive = false;
        writeRawFanDuty((effectiveFanPct * 255) / 100);
    }
}

int getSafetyMinFanPct() {
    if (isEmergency) return 100;
    if ((anyTempProbeActive && maxTempC >= TEMP_HIGH_LIMIT) || gasPct >= GAS_HIGH_PCT) return 75;
    if (warmOverheat || gasPct >= GAS_WARN_PCT) return 50;
    return 0;
}

int computeEffectiveFanPct() {
    const int safetyMin = getSafetyMinFanPct();
    const int target    = (manualFanLevel >= 0) ? manualFanLevel : DEFAULT_FAN_PCT;
    return max(safetyMin, target);
}

// ==================== P2: CONG DUYET TRUOC KHI SAC (SENSOR FUSION + FAIL-SAFE) ====================
void evaluateSlotApprovals() {
    for (int i = 0; i < 4; i++) {
        if (!isOccupied[i] || !slotChargeAllowed[i] || slotTempFault[i] || systemStopped || isEmergency) {
            slotApprovedForCharge[i] = false;
            continue;
        }
        if (camLinkOnline) {
            if (camOccluded) {
                continue; // Fail-Safe: giu xe dang sac, chan xe moi vao luc camera bi che
            }
            const bool camOccOk = hasCamOccupiedField ? camOccupied[i] : true;
            slotApprovedForCharge[i] = (camOccOk && camAligned[i] && camCableConnected[i]);
        } else {
            slotApprovedForCharge[i] = true;
        }
    }
}

bool isSlotAlignBlocked(int i) {
    if (i < 0 || i >= 4) return false;
    return camLinkOnline && !camOccluded && isOccupied[i] && !camAligned[i];
}

bool isSlotOccludedBlocked(int i) {
    if (i < 0 || i >= 4) return false;
    return camLinkOnline && camOccluded && isOccupied[i] && slotChargeAllowed[i] && !slotTempFault[i] && !slotApprovedForCharge[i];
}

bool isSlotWaitingCamera(int i) {
    if (i < 0 || i >= 4) return false;
    return camLinkOnline && !camOccluded && isOccupied[i] && slotChargeAllowed[i] && !slotTempFault[i]
           && !slotApprovedForCharge[i] && !isSlotAlignBlocked(i);
}

bool isSlotGunPlugged(int i) {
    if (i < 0 || i >= 4) return false;
    return slotApprovedForCharge[i];
}

// ==================== 8. BO PHAN XU UU TIEN P0 -> P5 & CO CAU CHAP HANH ====================
void applyOutputs() {
    isEmergency = sensorEmergency || p0SafetyLatched || manualEmergency;
    evaluateSlotApprovals();

    faultedSlotCount = 0;
    String faultedList = "";
    for (int i = 0; i < 4; i++) {
        if (slotTempFault[i]) {
            faultedSlotCount++;
            if (faultedList.length() > 0) faultedList += ",";
            faultedList += SLOT_IDS[i];
        }
    }

    // --- TANG P0 (CAO NHAT): PCCC KHAN CAP CUC BO ---
    if (isEmergency) {
        currentFsmState = "TRIPPED";
        activePriorityLevel = "P0";
        if (gasValue >= GAS_FIRE_LIMIT) {
            activePriorityReason = String("PCCC: Khi gas vuot nguong (") + String(gasValue) + "/" + String(GAS_ADC_MAX) + " ADC)";
        } else if (sensorEmergency || p0SafetyLatched) {
            activePriorityReason = "PCCC: Qua nhiet >= 60C / RoR >= 0.5C/s hoac Khi gas nguy hiem (Da chot khoa)";
        } else if (camPcccAlarm) {
            activePriorityReason = "PCCC: Canh bao chay/khoi tu Camera AI";
        } else {
            activePriorityReason = "PCCC: Ngat khan cap thu cong tu Web SEPCS";
        }

        relayCurrentlyClosed = false;
        digitalWrite(PIN_MASTER_RELAY, RELAY_TRIPPED); // Cat Relay tong D22
        for (int i = 0; i < 4; i++) {
            slotApprovedForCharge[i] = false;
            setChargerPower(i, 0);
        }

        servoManualPulseOverride = false;
        commandBarrierServoUs(SERVO_OPEN_US);          // Khoa cuong buc MO thoat hiem (680 us an toan)
        writeFanPwm(100);                              // Quat 100% + 2 LED xanh duong sang het co
        setBuzzerOutput(true);                         // Coi D33 = LOW (keu)
        return;
    }

    // --- TANG P1: KHOA AN TOAN (STOPPED) HOAC LOI CAM BIEN (FAULT) ---
    if (systemStopped) {
        currentFsmState = "STOPPED";
        activePriorityLevel = "P1";
        activePriorityReason = "Khoa an toan sau Reset - Cho lenh Kich hoat (Arm)";
        relayCurrentlyClosed = false;
        digitalWrite(PIN_MASTER_RELAY, RELAY_TRIPPED);
        for (int i = 0; i < 4; i++) {
            slotApprovedForCharge[i] = false;
            setChargerPower(i, 0);
        }
        if (!servoManualPulseOverride) {
            commandBarrierServoUs(manualBarrierOpen ? SERVO_OPEN_US : SERVO_CLOSED_US);
        }
        writeFanPwm(computeEffectiveFanPct());
        setBuzzerOutput(manualBuzzerOn);
        return;
    }

    if (faultedSlotCount >= 4) {
        currentFsmState = "FAULT";
        activePriorityLevel = "P1";
        activePriorityReason = "Loi cam bien nhiet 4/4 o - Ngat toan bai";
        relayCurrentlyClosed = false;
        digitalWrite(PIN_MASTER_RELAY, RELAY_TRIPPED);
        for (int i = 0; i < 4; i++) setChargerPower(i, 0);
        if (!servoManualPulseOverride) {
            commandBarrierServoUs(manualBarrierOpen ? SERVO_OPEN_US : SERVO_CLOSED_US);
        }
        writeFanPwm(computeEffectiveFanPct());
        setBuzzerOutput(manualBuzzerOn);
        return;
    }

    // --- TANG P2 -> P5: VAN HANH, CONG DUYET SAC, DIEU TIET NHIET/KHI, THU CONG ---
    if (faultedSlotCount > 0) {
        currentFsmState = "FAULT";
    } else if (warmOverheat || gasPct >= GAS_WARN_PCT) {
        currentFsmState = "WARNING";
    } else {
        currentFsmState = "NORMAL";
    }

    setBuzzerOutput(manualBuzzerOn);
    if (!servoManualPulseOverride) {
        commandBarrierServoUs(manualBarrierOpen ? SERVO_OPEN_US : SERVO_CLOSED_US);
    }
    writeFanPwm(computeEffectiveFanPct());

    String alignBlockedList = "";
    String occludedBlockedList = "";
    String waitingCamList = "";
    String confirming30sList = "";
    bool anySlotManualStop = false;
    bool anySlotCharging = false;

    for (int i = 0; i < 4; i++) {
        if (!slotChargeAllowed[i]) anySlotManualStop = true;
        if (isSlotAlignBlocked(i)) {
            if (alignBlockedList.length() > 0) alignBlockedList += ",";
            alignBlockedList += SLOT_IDS[i];
        }
        if (isSlotOccludedBlocked(i)) {
            if (occludedBlockedList.length() > 0) occludedBlockedList += ",";
            occludedBlockedList += SLOT_IDS[i];
        }
        if (isSlotWaitingCamera(i)) {
            if (waitingCamList.length() > 0) waitingCamList += ",";
            waitingCamList += SLOT_IDS[i];
        }
        if (!isOccupied[i] && parkHoldStartMs[i] > 0) {
            const uint32_t slotTargetSec = (camLinkOnline && !camOccluded && hasCamOccupiedField && camOccupied[i])
                ? (PARK_FAST_DUAL_CONFIRM_MS / 1000UL)
                : (PARK_CONFIRM_MS / 1000UL);
            if (confirming30sList.length() > 0) confirming30sList += ",";
            confirming30sList += String(SLOT_IDS[i]) + "(" + String(parkConfirmSec[i]) + "/" + String(slotTargetSec) + "s)";
        }

        if (isSlotGunPlugged(i)) {
            anySlotCharging = true;
            // Mach that dung Relay tong D22 + 4 nhanh LED bao sac ON/OFF (KHONG dieu khien PWM cong suat sac)
            setChargerPower(i, 100);
        } else {
            setChargerPower(i, 0);
        }
    }

    // Mach ban that dung 1 Relay tong D22 cho ca 4 nhanh LED sac -> chi dong Relay khi co it nhat 1 o duoc duyet sac
    // (hoac dang trong cua so RELAY_TEST thu cong qua Serial, van bi ngat tuc thi neu co P0 PCCC!)
    const bool relayTestActive = (relayTestUntilMs > 0 && (long)(relayTestUntilMs - millis()) > 0);
    if (relayTestUntilMs > 0 && !relayTestActive) {
        relayTestUntilMs = 0;
    }
    if (anySlotCharging || relayTestActive) {
        relayCurrentlyClosed = true;
        digitalWrite(PIN_MASTER_RELAY, RELAY_CLOSED);
    } else {
        relayCurrentlyClosed = false;
        digitalWrite(PIN_MASTER_RELAY, RELAY_TRIPPED);
    }

    if (faultedSlotCount > 0) {
        activePriorityLevel = "P1";
        activePriorityReason = "Loi cam bien nhiet tai " + faultedList + " (khoa rieng o loi)";
    } else if (alignBlockedList.length() > 0) {
        activePriorityLevel = "P2";
        activePriorityReason = "Tu choi cap sac " + alignBlockedList + " do do lech/cheo";
    } else if (occludedBlockedList.length() > 0) {
        activePriorityLevel = "P2";
        activePriorityReason = "Camera bi che (Fail-Safe) - Chan cap sac moi tai " + occludedBlockedList;
    } else if (waitingCamList.length() > 0) {
        activePriorityLevel = "P2";
        activePriorityReason = "Cho dong thuan Camera AI (xe/day) tai " + waitingCamList;
    } else if (confirming30sList.length() > 0) {
        activePriorityLevel = "P2";
        activePriorityReason = "Dang xac nhan do xe: " + confirming30sList;
    } else if (warmOverheat || gasPct >= GAS_WARN_PCT) {
        activePriorityLevel = "P3";
        activePriorityReason = String("Canh bao nhiet/khi: Khoa san quat D4 >= ") + String(getSafetyMinFanPct()) + "% (Den sac Relay D22 ON/OFF)";
    } else if (manualBarrierOpen || manualBuzzerOn || manualFanLevel >= 0 || anySlotManualStop) {
        activePriorityLevel = "P4";
        activePriorityReason = "Dang chay lenh dieu khien thu cong (Web SEPCS / Serial)";
    } else {
        activePriorityLevel = "P5";
        activePriorityReason = anyCarParked
            ? (String("Van hanh binh thuong (Den sac ON/OFF, Quat ") + String(effectiveFanPct) + "%)")
            : String("Standby Zero-Power (0/4 xe - Ngat Relay D22)");
    }
}

// ==================== 8B. HIEN THI MAN HINH OLED 128x64 I2C (SSD1306/SSD1315/SH1106 — D21/D32) ====================
#if ENABLE_OLED_SH1106
bool oledSendRawCmdBlock(const uint8_t* bytes, size_t count);

bool initOledDisplay() {
    // Ha toc do I2C xuong 100kHz de chong treo bus tren day breadboard!
    Wire.end();
    delay(5);
    Wire.begin(PIN_OLED_SDA, PIN_OLED_SCL, 100000);
    Wire.setClock(100000);
    Wire.setTimeOut(50);

    // Tu dong do dia chi I2C pho bien cua OLED (0x3C hoac 0x3D) de chong treo bus khi thao man hinh
    const uint8_t addrs[2] = {0x3C, 0x3D};
    oledReady = false;
    for (int i = 0; i < 2; i++) {
        Wire.beginTransmission(addrs[i]);
        if (Wire.endTransmission() == 0) {
            oledI2cAddr = addrs[i];
            oledReady = true;
            break;
        }
    }
    if (!oledReady) {
        Serial.println("[OLED] CANH BAO: Khong thay man hinh OLED tai 0x3C/0x3D (kiem tra VCC=3V3, GND, SCL=D32, SDA=D21).");
        return false;
    }

    activeOled = oledUseSh1106 ? static_cast<U8G2*>(&oledSh1106) : static_cast<U8G2*>(&oledSsd1306);
    // Phai setBusClock(100000) & setI2CAddress TRUOC begin() de chuoi khoi tao chay dung 100kHz (tranh loi 400kHz)!
    Wire.end();
    delay(5);
    activeOled->setBusClock(100000);
    activeOled->setI2CAddress((uint8_t)(oledI2cAddr << 1));
    activeOled->begin();
    Wire.setClock(100000);
    Wire.setTimeOut(50);
    activeOled->setDisplayRotation(oledFlipped180 ? U8G2_R2 : U8G2_R0);
    activeOled->setPowerSave(0);
    activeOled->setContrast(255);

    // Kich hoat ro bom dien ap noi (0x8D 0x14) cho SSD1306/SSD1315 de dam bao sang 100% ngay khi bat nguon
    if (!oledUseSh1106) {
        const uint8_t wakeSeq[] = {0x8D, 0x14, 0xA4, 0xA6, 0xAF};
        oledSendRawCmdBlock(wakeSeq, sizeof(wakeSeq));
    }

    Serial.printf("[OLED] %s I2C 100kHz san sang @ 0x%02X (SDA=D%d, SCL=D%d, xoay=%s, VCC=3V3).\n",
        oledUseSh1106 ? "SH1106 1.3\"" : "SSD1306/1315 0.96\"",
        oledI2cAddr, PIN_OLED_SDA, PIN_OLED_SCL, oledFlipped180 ? "180" : "0");
    return true;
}

void diagnoseOledI2cBus() {
    Serial.println("\n================ [CHAN DOAN BUS I2C MAN HINH OLED] ================");
    Wire.end();
    delay(10);

    // 1. Do dien ap tinh voi tro keo xuong (INPUT_PULLDOWN ~45k):
    //    OLED 1.3" co tro keo len 4.7k-10k noi len VCC -> neu co nguon 3.3V & day thong se DOC = 1 (HIGH)!
    //    Neu DOC = 0 (LOW) -> dut day / long chan / mat nguon VCC 3.3V cua OLED!
    pinMode(PIN_OLED_SDA, INPUT_PULLDOWN);
    pinMode(PIN_OLED_SCL, INPUT_PULLDOWN);
    delay(5);
    int sdaPd = digitalRead(PIN_OLED_SDA);
    int sclPd = digitalRead(PIN_OLED_SCL);

    // 2. Do dien ap tinh voi tro keo len (INPUT_PULLUP ~45k):
    //    Neu DOC = 0 (LOW) -> chan dang bi chap GND hoac cam nguoc VCC/GND!
    pinMode(PIN_OLED_SDA, INPUT_PULLUP);
    pinMode(PIN_OLED_SCL, INPUT_PULLUP);
    delay(5);
    int sdaPu = digitalRead(PIN_OLED_SDA);
    int sclPu = digitalRead(PIN_OLED_SCL);

    Serial.printf("[I2C PIN] SDA(D%d): PullDown=%d PullUp=%d | SCL(D%d): PullDown=%d PullUp=%d\n",
                  PIN_OLED_SDA, sdaPd, sdaPu, PIN_OLED_SCL, sclPd, sclPu);

    if (sdaPu == 0 || sclPu == 0) {
        Serial.println("[I2C KET LUAN] BI KE0 THAP (CHAP GND / NGUOC NGUON VCC-GND) tren chan co PullUp=0!");
    } else if (sdaPd == 0 && sclPd == 0) {
        Serial.println("[I2C KET LUAN] KHONG CO TRO KEO LEN TU OLED -> Mat nguon 3.3V hoac long/dut day SDA+SCL!");
    } else if (sdaPd == 0 || sclPd == 0) {
        Serial.printf("[I2C KET LUAN] LONG/DUT 1 DAY: %s dang ho mach (PullDown=0)!\n",
                      sdaPd == 0 ? "SDA(D21)" : "SCL(D32)");
    } else {
        Serial.println("[I2C KET LUAN] Dien ap keo len 3.3V tren ca SDA(D21) & SCL(D32) DEU TOT (OLED da co nguon!).");
    }

    auto scanPair = [](uint8_t sdaPin, uint8_t sclPin, uint32_t freqHz, const char* label) -> int {
        Wire.end();
        delay(5);
        Wire.begin(sdaPin, sclPin, freqHz);
        Wire.setClock(freqHz);
        Wire.setTimeOut(40);
        int found = 0;
        Serial.printf("[I2C SCAN] %s (SDA=D%d, SCL=D%d @ %lukHz): ", label, sdaPin, sclPin, (unsigned long)(freqHz / 1000UL));
        for (uint8_t a = 0x08; a <= 0x77; a++) {
            Wire.beginTransmission(a);
            if (Wire.endTransmission() == 0) {
                Serial.printf("0x%02X ", a);
                found++;
            }
        }
        if (found == 0) Serial.println("KHONG THAY THIET BI");
        else            Serial.printf("(Tong %d thiet bi)\n", found);
        return found;
    };

    int nNormal = scanPair(PIN_OLED_SDA, PIN_OLED_SCL, 50000, "Chuan");
    int nSwapped = 0;
    if (nNormal == 0) {
        nSwapped = scanPair(PIN_OLED_SCL, PIN_OLED_SDA, 50000, "Thu DAO DAY SDA<->SCL");
        if (nSwapped > 0) {
            Serial.println("[I2C KET LUAN] PHAT HIEN DANG CAM NGUOC 2 DAY SDA <-> SCL! Doi lai D21=SDA, D32=SCL.");
        }
    }
    // Khoi phuc lai bus I2C chuan (SDA=D21, SCL=D32)
    if (nNormal > 0) {
        initOledDisplay();
        if (oledReady) renderOledStatus();
    } else {
        Wire.end();
        Wire.begin(PIN_OLED_SDA, PIN_OLED_SCL, 100000);
        Wire.setClock(100000);
        Wire.setTimeOut(50);
    }
    Serial.println("===================================================================\n");
}

bool oledSendRawCmdBlock(const uint8_t* bytes, size_t count) {
    if (!oledReady) return false;
    Wire.beginTransmission(oledI2cAddr);
    Wire.write(0x00);
    Wire.write(bytes, count);
    return Wire.endTransmission() == 0;
}

void runOledDiagnosticProfile(char profile) {
    if (!oledReady && !initOledDisplay()) {
        Serial.println("[OLED TEST] Chua tim thay man hinh I2C (0x3C/0x3D).");
        return;
    }
    bool ok = false;
    if (profile == 'a') {
        const uint8_t seq[] = {
            0xae, 0xd5, 0x80, 0xa8, 63, 0xd3, 0, 0x40,
            0xad, 0x8b, 0x32,
            0xa1, 0xc8, 0xda, 0x12, 0x81, 0xff, 0xd9, 0x1f, 0xdb, 0x40, 0xa5, 0xa6, 0xaf
        };
        ok = oledSendRawCmdBlock(seq, sizeof(seq));
        Serial.println(ok ? "[OLED TEST] SH1106 (a): OK - man phai sang trang 100%" : "[OLED TEST] SH1106 (a): LOI I2C");
    } else if (profile == 'b') {
        const uint8_t seq[] = {
            0xae, 0xd5, 0x80, 0xa8, 63, 0xd3, 0, 0x40,
            0x8d, 0x14, 0x20, 0x02,
            0xa1, 0xc8, 0xda, 0x12, 0x81, 0xff, 0xd9, 0xf1, 0xdb, 0x40, 0xa5, 0xa6, 0xaf
        };
        ok = oledSendRawCmdBlock(seq, sizeof(seq));
        Serial.println(ok ? "[OLED TEST] SSD1306 (b): OK - man phai sang trang 100%" : "[OLED TEST] SSD1306 (b): LOI I2C");
    } else if (profile == 'd') {
        const uint8_t seq[] = {
            0xae, 0xd5, 0x80, 0xa8, 63, 0xd3, 0, 0x40,
            0x8d, 0x14, 0xad, 0x30, 0x20, 0x02,
            0xa1, 0xc8, 0xda, 0x12, 0x81, 0xff, 0xd9, 0x22, 0xdb, 0x20, 0xa5, 0xa6, 0xaf
        };
        ok = oledSendRawCmdBlock(seq, sizeof(seq));
        Serial.println(ok ? "[OLED TEST] SSD1315 (d): OK - man phai sang trang 100%" : "[OLED TEST] SSD1315 (d): LOI I2C");
    } else if (profile == 'e') {
        const uint8_t resume[] = {0xa4, 0xa6, 0xaf};
        ok = oledSendRawCmdBlock(resume, sizeof(resume));
        Serial.println(ok ? "[OLED TEST] (e): Da quay ve hien thi SEPCS binh thuong" : "[OLED TEST] (e): LOI I2C");
    }
}

void showOledBootSplash(const char* sub1, const char* sub2) {
    if (!oledReady || !activeOled) return;
    U8G2& oled = *activeOled;
    oled.clearBuffer();
    oled.drawBox(0, 0, 128, 15);
    oled.setDrawColor(0);
    oled.setFont(u8g2_font_6x12_tf);
    oled.drawStr(14, 11, "SEPCS EV SAFETY");
    oled.setDrawColor(1);
    oled.setFont(u8g2_font_6x10_tr);
    oled.drawStr(4, 32, sub1 ? sub1 : "");
    oled.drawStr(4, 48, sub2 ? sub2 : "");
    oled.drawFrame(0, 0, 128, 64);
    oled.sendBuffer();
}

void renderOledStatus() {
    if (!oledReady || !activeOled) return;
    U8G2& oled = *activeOled;
    oled.clearBuffer();

    // --- MAN HINH CANH BAO KHAN CAP P0 (DAO MAU NHAP NHAY DE NHIN RO TU XA) ---
    if (isEmergency) {
        const bool blink = ((millis() / 500UL) % 2UL) == 0;
        if (blink) {
            oled.drawBox(0, 0, 128, 16);
            oled.setDrawColor(0);
        } else {
            oled.drawFrame(0, 0, 128, 16);
            oled.setDrawColor(1);
        }
        oled.setFont(u8g2_font_6x12_tf);
        oled.drawStr(8, 12, "!! CANH BAO PCCC !!");
        oled.setDrawColor(1);

        oled.setFont(u8g2_font_6x10_tr);
        oled.drawStr(1, 29, "NGAT RELAY - MO BARIE");

        char envLine[28];
        if (anyTempProbeActive) {
            snprintf(envLine, sizeof(envLine), "T:%.1fC G:%d%% Q:100%%", maxTempC, gasPct);
        } else {
            snprintf(envLine, sizeof(envLine), "T:--.-C G:%d%% Q:100%%", gasPct);
        }
        oled.drawStr(1, 43, envLine);
        oled.drawHLine(0, 48, 128);
        oled.drawStr(1, 60, safeForResetNow ? "COI:ON | SAN SANG RST" : "COI:ON | CHO AN TOAN");
        oled.sendBuffer();
        return;
    }

    // --- MAN HINH VAN HANH CHUAN (P1 -> P5): HEADER + 4 O DO TRUC QUAN + CAM BIEN + CO CAU ---
    // 1. Thanh tieu de dao mau (y = 0..11)
    oled.drawBox(0, 0, 128, 12);
    oled.setDrawColor(0);
    oled.setFont(u8g2_font_6x10_tr);

    #if ENABLE_LAN_EDGE_SYNC
    const bool edgeActive = (camEdgePort > 0 && (millis() - lastCamEdgeRxMs) <= EDGE_PEER_TIMEOUT_MS);
    #else
    const bool edgeActive = false;
    #endif
    #if ENABLE_EMQX_MQTT
    const char* netBadge = edgeActive ? "EDGE" : (mqtt.connected() ? "MQTT" : (WiFi.status() == WL_CONNECTED ? "WIFI" : "LOC "));
    #else
    extern bool espNowPeerPaired;
    const char* netBadge = edgeActive ? "EDGE" : (espNowPeerPaired ? "NOW " : (WiFi.status() == WL_CONNECTED ? "WIFI" : "LOC "));
    #endif

    char hdr[26];
    snprintf(hdr, sizeof(hdr), "SEPCS %s  %d/4 %s", activePriorityLevel.c_str(), parkedCount, netBadge);
    oled.drawStr(2, 9, hdr);
    oled.setDrawColor(1);

    // 2. 4 o do xe truc quan [A1] [A2] [A3] [A4] (y = 14..37)
    for (int i = 0; i < 4; i++) {
        const int bx = 1 + i * 32;
        const int by = 14;
        const int bw = 30;
        const int bh = 23;
        const bool isChg = (chargingPower[i] > 0);

        if (isChg) {
            oled.drawBox(bx, by, bw, bh);
            oled.setDrawColor(0);
        } else {
            oled.drawFrame(bx, by, bw, bh);
            oled.setDrawColor(1);
        }

        char idStr[4];
        snprintf(idStr, sizeof(idStr), "A%d", i + 1);
        oled.drawStr(bx + 9, by + 9, idStr);

        char stStr[6];
        if (slotTempFault[i]) {
            snprintf(stStr, sizeof(stStr), "ERR");
        } else if (isSlotAlignBlocked(i)) {
            snprintf(stStr, sizeof(stStr), "LCH");
        } else if (isChg) {
            snprintf(stStr, sizeof(stStr), "SAC");
        } else if (isOccupied[i]) {
            snprintf(stStr, sizeof(stStr), "XE");
        } else if (parkHoldStartMs[i] > 0) {
            snprintf(stStr, sizeof(stStr), "%us", (unsigned)parkConfirmSec[i]);
        } else {
            snprintf(stStr, sizeof(stStr), "---");
        }
        const int txtW = (int)strlen(stStr) * 6;
        oled.drawStr(bx + max(1, (bw - txtW) / 2), by + 20, stStr);
        oled.setDrawColor(1);
    }

    // 3. Thong so nhiet do DS18B20, khi gas MQ-135, quat D4 (y = 49)
    float dispMaxT = maxTempC;
    bool hasDispT = anyTempProbeActive;
    if (!hasDispT) {
        dispMaxT = -50.0f;
        for (int i = 0; i < 4; i++) {
            if (slotLiveTempOk[i]) {
                hasDispT = true;
                if (slotLiveTempC[i] > dispMaxT) dispMaxT = slotLiveTempC[i];
            }
        }
    }
    char envLine[28];
    if (hasDispT) {
        snprintf(envLine, sizeof(envLine), "T:%4.1fC G:%2d%% Q:%3d%%", dispMaxT, gasPct, effectiveFanPct);
    } else {
        snprintf(envLine, sizeof(envLine), "T:--.-C G:%2d%% Q:%3d%%", gasPct, effectiveFanPct);
    }
    oled.drawStr(2, 49, envLine);
    oled.drawHLine(0, 52, 128);

    // 4. Trang thai Relay D22, Barie D13, Camera AI (y = 63)
    const char* relTxt = relayCurrentlyClosed ? "ON " : "OFF";
    const char* barTxt = manualBarrierOpen ? "MO" : "DG";
    const char* camTxt = camLinkOnline ? (camOccluded ? "CHE" : (edgeActive ? "LAN" : "OK ")) : "OFF";
    char botLine[28];
    snprintf(botLine, sizeof(botLine), "R:%s B:%s CAM:%s", relTxt, barTxt, camTxt);
    oled.drawStr(2, 63, botLine);

    oled.sendBuffer();
}
#endif

// ==================== 9. BO DEM AN TOAN 5s & DONG GOI JSON TRANG THAI ====================
String jsonEscape(const String& s) {
    String out;
    out.reserve(s.length() + 8);
    for (unsigned int i = 0; i < s.length(); i++) {
        char c = s[i];
        if (c == '\\' || c == '"') {
            out += '\\';
            out += c;
        } else if (c == '\n') {
            out += "\\n";
        } else if (c == '\r') {
            out += "\\r";
        } else {
            out += c;
        }
    }
    return out;
}

void updateResetSafetyTimer() {
    const bool belowResetThresh = (!sensorEmergency && !camPcccAlarm && (!anyTempProbeActive || maxTempC < TEMP_WARN_LIMIT) && gasPct < GAS_WARN_PCT);
    if (belowResetThresh) {
        if (safeForResetNow) {
            resetWaitRemainMs = 0;
            return;
        }
        if (safeBelowSinceMs == 0) safeBelowSinceMs = millis();
        unsigned long elapsedSafe = millis() - safeBelowSinceMs;
        if (elapsedSafe >= 5000UL) {
            safeForResetNow = true;
            resetWaitRemainMs = 0;
        } else {
            safeForResetNow = false;
            resetWaitRemainMs = 5000UL - elapsedSafe;
        }
    } else {
        safeBelowSinceMs = 0;
        safeForResetNow = false;
        resetWaitRemainMs = 5000UL;
    }
}

#if ENABLE_ESPNOW_DISPLAY
extern bool          espNowPeerPaired;
extern unsigned long lastEspNowPeerRxMs;
extern bool          espNowMasterMqttOk;
extern uint8_t       espNowPeerDispType;
#endif

String buildStatusJson(bool compactForUdp = false) {
    updateResetSafetyTimer();
    const char* relayStr = isEmergency ? "TRIPPED" : (relayCurrentlyClosed ? "ON" : "OFF");
    const char* gateStr  = isEmergency ? "OPEN" : (manualBarrierOpen ? "OPEN" : "CLOSED");

    String prioReason = activePriorityReason;
    if (compactForUdp && prioReason.length() > 48) {
        prioReason = prioReason.substring(0, 45) + "...";
    }

    // Nhiet do tong quat: uu tien max o dang sac/do, neu trong thi dung max nhiet do song cua 4 dau do DS18B20
    bool anyLiveTemp = anyTempProbeActive;
    float topTempC = maxTempC;
    if (!anyLiveTemp) {
        topTempC = -50.0f;
        for (int i = 0; i < 4; i++) {
            if (slotLiveTempOk[i]) {
                anyLiveTemp = true;
                if (slotLiveTempC[i] > topTempC) topTempC = slotLiveTempC[i];
            }
        }
    }
    bool allTempSensorsOk = (faultedSlotCount == 0);
    for (int i = 0; i < 4; i++) {
        if (!slotLiveTempOk[i]) allTempSensorsOk = false;
    }

    String j;
    j.reserve(compactForUdp ? 1480 : 2200);
    j += "{\"board\":\"ESP32\",";
    ensureSepcsIdentity();
    j += "\"protocolVersion\":3,\"deviceBootId\":\"" + String(sepcsCommands.boot) + "\",\"deviceSeq\":" + String(++sepcsDeviceSeq) + ",\"lastCommandSeq\":" + String(sepcsHighestText()) + ",";
    if (!compactForUdp) {
        j += "\"profile\":\"ESP32_REAL_BOARD\",";
        j += "\"uptime_ms\":" + String(millis()) + ",";
    }
    if (WiFi.status() == WL_CONNECTED) {
        j += "\"localIp\":\"" + WiFi.localIP().toString() + "\",";
    }
    #if ENABLE_LAN_EDGE_SYNC
    const bool camEdgePaired = (camEdgePort > 0 && (millis() - lastCamEdgeRxMs) <= EDGE_PEER_TIMEOUT_MS);
    j += "\"lanPort\":" + String(LAN_UDP_PORT) + ",";
    j += "\"syncSeq\":" + String(lastSyncSeq) + ",";
    j += "\"edgePaired\":" + String(camEdgePaired ? "true" : "false") + ",";
    if (!compactForUdp) {
        j += "\"edgePeer\":\"" + jsonEscape(camEdgePaired ? String("camera_vision") : lastEdgePeerRole) + "\",";
    }
    #endif
    #if ENABLE_ESPNOW_DISPLAY
    const bool masterLinkNow = espNowPeerPaired && ((millis() - lastEspNowPeerRxMs) <= ESPNOW_PEER_TIMEOUT_MS);
    j += "\"espNowMasterPaired\":" + String(masterLinkNow ? "true" : "false") + ",";
    j += "\"espNowMasterWebOk\":" + String((masterLinkNow && espNowMasterMqttOk) ? "true" : "false") + ",";
    j += "\"espNowDispType\":" + String((unsigned)espNowPeerDispType) + ",";
    #endif
    if (!compactForUdp) {
        j += "\"adc_max\":" + String(GAS_ADC_MAX) + ",";
    }
    j += "\"temperature\":" + (anyLiveTemp ? String(topTempC, 1) : String("null")) + ",";
    j += "\"temp_ok\":" + String(allTempSensorsOk ? "true" : "false") + ",";
    if (!compactForUdp) {
        j += "\"gas_adc\":" + String(gasValue) + ",";
    }
    j += "\"gas_pct\":" + String(gasPct) + ",";
    j += "\"gas_ok\":true,";
    j += "\"parked_count\":" + String(parkedCount) + ",";
    j += "\"camFusion\":" + String(camLinkOnline ? "true" : "false") + ",";
    j += "\"camOccluded\":" + String(camOccluded ? "true" : "false") + ",";
    j += "\"state\":\"" + currentFsmState + "\",";
    j += "\"priorityLevel\":\"" + activePriorityLevel + "\",";
    if (!compactForUdp || prioReason.length() > 0) {
        j += "\"priorityReason\":\"" + jsonEscape(prioReason) + "\",";
    }
    j += "\"latched\":" + String(isEmergency ? "true" : "false") + ",";
    if (!compactForUdp) {
        j += "\"safe_for_reset\":" + String(safeForResetNow ? "true" : "false") + ",";
        j += "\"reset_wait_ms\":" + String(resetWaitRemainMs) + ",";
    }
    j += "\"actuators\":{";
    j += "\"relay\":\"" + String(relayStr) + "\",";
    j += "\"fanLevel\":" + String(effectiveFanPct) + ",";
    j += "\"buzzer\":\"" + String(buzzerCurrentlyOn ? "ON" : "OFF") + "\",";
    j += "\"gate\":\"" + String(gateStr) + "\"},";
    j += "\"slots\":[";
    for (int i = 0; i < 4; i++) {
        if (i > 0) j += ",";
        const char* st = !isOccupied[i] ? "EMPTY" : (chargingPower[i] > 0 ? "CHARGING" : "PARKED");
        const char* cb = "NONE";
        if (isOccupied[i] && chargingPower[i] > 0) {
            cb = "CONNECTED";
        } else if (camLinkOnline && !camOccluded) {
            if (camCableCode[i] == 2 || camCableConnected[i]) cb = "CONNECTED";
            else if (camCableCode[i] == 1) cb = "IN_SLOT_UNPLUGGED";
        }
        const char* al = "NONE";
        if (isOccupied[i] || (camLinkOnline && !camOccluded && hasCamOccupiedField && camOccupied[i])) {
            if (camLinkOnline && !camOccluded) {
                if (camAlignCode[i] == 2) al = "TILTED";
                else if (camAlignCode[i] == 3 || !camAligned[i]) al = "MISALIGNED";
                else al = "ALIGNED";
            } else {
                al = "ALIGNED";
            }
        }
        const bool hasUltra = (i < ACTIVE_ULTRASONIC_COUNT);
        const bool ultraOkNow = hasUltra && !slotUltraFault[i];
        const bool tempOkNow  = slotLiveTempOk[i] && !slotTempFault[i];
        const float dispTemp  = tempProbeActive[i] ? temperatures[i] : slotLiveTempC[i];
        const uint32_t slotConfirmTargetMs =
            (camLinkOnline && !camOccluded && hasCamOccupiedField && camOccupied[i])
                ? PARK_FAST_DUAL_CONFIRM_MS
                : PARK_CONFIRM_MS;
        j += "{\"id\":\"" + String(SLOT_IDS[i]) + "\",";
        j += "\"occupied\":" + String(isOccupied[i] ? "true" : "false") + ",";
        j += "\"status\":\"" + String(st) + "\",";
        j += "\"alignment\":\"" + String(al) + "\",";
        j += "\"cable\":\"" + String(cb) + "\",";
        j += "\"tempActive\":" + String(tempProbeActive[i] ? "true" : "false") + ",";
        if (tempOkNow) {
            j += "\"tempC\":" + String(dispTemp, 1) + ",";
        } else {
            j += "\"tempC\":null,";
        }
        j += "\"tempOk\":" + String(tempOkNow ? "true" : "false") + ",";
        if (!compactForUdp) {
            j += "\"ror\":" + String(tempProbeActive[i] ? tempRates[i] : 0.0f, 2) + ",";
        }
        if (ultraOkNow) {
            j += "\"distCm\":" + String(distances[i], 1) + ",";
        } else {
            j += "\"distCm\":null,";
        }
        j += "\"ultraOk\":" + String(ultraOkNow ? "true" : "false") + ",";
        if (slotUltraOutOfRange[i] && ultraOkNow) {
            j += "\"ultraOor\":true,";
        }
        if (!compactForUdp || parkConfirmSec[i] > 0) {
            j += "\"confirmSec\":" + String(parkConfirmSec[i]) + ",";
        }
        if (!compactForUdp) {
            j += "\"confirmTargetSec\":" + String(slotConfirmTargetMs / 1000UL) + ",";
            j += "\"alignBlocked\":" + String(isSlotAlignBlocked(i) ? "true" : "false") + ",";
            j += "\"occludedBlocked\":" + String(isSlotOccludedBlocked(i) ? "true" : "false") + ",";
        }
        j += "\"chargePower\":" + String(chargingPower[i]) + "}";
    }
    j += "]}";
    return j;
}

// ==================== 10. SUPABASE REST API (LUU LICH SU 24/7) ====================
#if ENABLE_SUPABASE_PUSH
bool hasValidSupabaseConfig() {
    return (WiFi.status() == WL_CONNECTED &&
            strlen(SUPABASE_URL) >= 12 &&
            strlen(SUPABASE_API_KEY) >= 20 &&
            strncmp(SUPABASE_API_KEY, "YOUR_", 5) != 0);
}

void supabasePost(const char* table, const String& jsonBody) {
    if (!hasValidSupabaseConfig()) return;
    if (ESP.getFreeHeap() < 42000) {
        Serial.println("[SUPABASE] Bo qua dot ghi vi RAM dang thap.");
        return;
    }

    WiFiClientSecure sbNet;
    sbNet.setInsecure();
    HTTPClient http;
    String endpoint = String(SUPABASE_URL) + "/rest/v1/" + table;
    if (!http.begin(sbNet, endpoint)) return;

    http.setTimeout(3500);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("apikey", SUPABASE_API_KEY);
    if (strncmp(SUPABASE_API_KEY, "eyJ", 3) == 0) {
        http.addHeader("Authorization", String("Bearer ") + SUPABASE_API_KEY);
    }
    http.addHeader("Prefer", "return=minimal");

    int code = http.POST(jsonBody);
    if (code >= 200 && code < 300) {
        Serial.printf("[SUPABASE] Ghi %s OK (HTTP %d)\n", table, code);
    } else {
        Serial.printf("[SUPABASE] Loi ghi %s (HTTP %d)\n", table, code);
    }
    http.end();
}

void pushTelemetryToSupabase() {
    String rows;
    rows.reserve(900);
    rows += "[";
    for (int i = 0; i < 4; i++) {
        if (i > 0) rows += ",";
        const char* st = !isOccupied[i] ? "EMPTY" : (chargingPower[i] > 0 ? "CHARGING" : "PARKED");
        const char* cb = (isOccupied[i] && chargingPower[i] > 0) ? "CONNECTED" : "NONE";
        rows += "{\"lot_id\":\"lot1\",\"board\":\"ESP32\",";
        rows += "\"slot_id\":\"" + String(SLOT_IDS[i]) + "\",";
        rows += "\"occupancy\":\"" + String(st) + "\",";
        rows += "\"cable_state\":\"" + String(cb) + "\",";
        rows += "\"temp_c\":" + (tempProbeActive[i] ? String(temperatures[i], 1) : String("null")) + ",";
        rows += "\"gas_pct\":" + String(gasPct) + ",";
        rows += "\"dist_cm\":" + String(distances[i], 1) + ",";
        rows += "\"fan_pct\":" + String(effectiveFanPct) + ",";
        rows += "\"fsm_state\":\"" + currentFsmState + "\",";
        rows += "\"source\":\"ESP32_BOARD\"}";
    }
    rows += "]";
    supabasePost("telemetry_logs", rows);
}

void pushSafetyEventToSupabase(const String& fromState, const String& toState, const String& note) {
    const char* sev = (toState == "TRIPPED") ? "CRITICAL" : (toState == "WARNING" ? "WARN" : "INFO");
    String body = "[{\"lot_id\":\"lot1\",\"slot_id\":\"ALL\",\"severity\":\"" + String(sev) + "\",";
    body += "\"event_type\":\"" + toState + "\",";
    body += "\"temp_c\":" + (anyTempProbeActive ? String(maxTempC, 1) : String("null")) + ",";
    body += "\"gas_pct\":" + String(gasPct) + ",";
    body += "\"message\":\"[ESP32-BOARD] " + jsonEscape(fromState + " -> " + toState + " (" + note + ")") + "\"}]";
    supabasePost("safety_events", body);
}
#endif

// ==================== 11. EMQX CLOUD MQTT & LAN UDP EDGE HANDSHAKE ====================
String computeEventSignature() {
    String sig = currentFsmState + "|" + activePriorityLevel + "|" +
                 String(relayCurrentlyClosed ? 1 : 0) + "|" +
                 String(manualBarrierOpen ? 1 : 0) + "|" +
                 String(effectiveFanPct) + "|" + String(buzzerCurrentlyOn ? 1 : 0) + "|" +
                 String(camLinkOnline ? 1 : 0) + String(camOccluded ? 1 : 0) + "|";
    for (int i = 0; i < 4; i++) {
        sig += String(isOccupied[i] ? 1 : 0);
        sig += String(chargingPower[i] > 0 ? 1 : 0);
        sig += String(slotTempFault[i] ? 1 : 0);
        sig += String(camAlignCode[i]);
        sig += String(camCableCode[i]);
    }
    return sig;
}

#if ENABLE_LAN_EDGE_SYNC
void sendLanStatusTo(const IPAddress& dstIp, uint16_t dstPort, const String& payload) {
    if (!lanUdpStarted || dstPort == 0 || dstIp == IPAddress(0, 0, 0, 0)) return;
    lanUdp.beginPacket(dstIp, dstPort);
    lanUdp.write(reinterpret_cast<const uint8_t*>(payload.c_str()), payload.length());
    lanUdp.endPacket();
}

void pushLanEventToPeers(const String& payload) {
    if (!lanUdpStarted) return;
    const unsigned long now = millis();
    const bool camOk = (camEdgePort > 0 && (now - lastCamEdgeRxMs) <= EDGE_PEER_TIMEOUT_MS);
    const bool hubOk = (lastHubLanPort > 0 && (now - lastHubLanRxMs) <= EDGE_PEER_TIMEOUT_MS);
    if (camOk) {
        sendLanStatusTo(camEdgeIp, camEdgePort, payload);
    }
    if (hubOk && (!camOk || lastHubLanIp != camEdgeIp || lastHubLanPort != camEdgePort)) {
        sendLanStatusTo(lastHubLanIp, lastHubLanPort, payload);
    }
}
#endif

#if ENABLE_ESPNOW_DISPLAY
// ==================== 11B. ESP-NOW v2 BRIDGE (ESP32 SLAVE <-> ESP8266 MASTER COM4) ====================
void applyControlJson(const String& body, bool alsoPublishMqtt = true);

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
    int16_t  tempX10;          // Nhiet do x10 (-999 = khong hop le)
    int16_t  rorX100;          // Toc do tang nhiet RoR x100 C/s (vd 50 = +0.50 C/s)
    uint16_t distMm;           // Khoang cach mm (0xFFFF = khong hop le / ngoai tam)
    uint8_t  confirmSec;       // Giay xac nhan do xe (0..30)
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
    uint8_t  netFlags;     // bit0=wifiConnected, bit1=mqttConnected, bit2=anyTempActive, bit3=gasOk
    int16_t  maxTempX10;   // Nhiet do cao nhat x10 (-999 = N/A)
    uint16_t gasAdc;       // ADC 0..3700
    uint8_t  gasPct;       // 0..100
    uint8_t  fanPct;       // 0..100
    uint16_t resetWaitMs;  // 0..5000
    uint8_t  ipOctets[4];
    SepcsSlotCompact slots[4];
    uint8_t  checksum;
};

static const uint8_t ESPNOW_BROADCAST_MAC[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
bool          espNowReady            = false;
uint32_t      espNowSeq              = 0;
uint32_t      espNowTxCount          = 0;
uint32_t      espNowTxOkCount        = 0;
uint32_t      espNowRxPingCount      = 0;
uint32_t      espNowRxCmdCount       = 0;
unsigned long lastEspNowPushMs       = 0;
unsigned long lastEspNowPeerRxMs     = 0;
bool          espNowPeerPaired       = false;
bool          espNowMasterMqttOk     = false;
uint8_t       espNowPeerMac[6]       = {0, 0, 0, 0, 0, 0};
uint8_t       espNowPeerDispType     = 0;
volatile bool espNowPingPending      = false;
uint8_t       espNowPendingMac[6]    = {0, 0, 0, 0, 0, 0};
volatile uint8_t espNowPendingDisp   = 0;
volatile uint8_t espNowPendingMFlags = 0;
volatile bool espNowCmdPending       = false;
uint8_t       espNowCmdSrcMac[6]     = {0, 0, 0, 0, 0, 0};
uint8_t       espNowCmdLen           = 0;
char          espNowCmdBuf[204]      = {0};

static uint8_t calcSepcsEspNowChecksum(const uint8_t* buf, size_t len) {
    uint8_t c = 0xA5;
    for (size_t i = 0; i < len; i++) {
        c ^= buf[i];
        c = (uint8_t)((c << 1) | (c >> 7));
    }
    return c;
}

#if defined(ESP_IDF_VERSION) && ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 5, 0)
static void onEspNowDataSent(const esp_now_send_info_t* txInfo, esp_now_send_status_t status) {
    (void)txInfo;
    if (status == ESP_NOW_SEND_SUCCESS) espNowTxOkCount++;
}
#else
static void onEspNowDataSent(const uint8_t* macAddr, esp_now_send_status_t status) {
    (void)macAddr;
    if (status == ESP_NOW_SEND_SUCCESS) espNowTxOkCount++;
}
#endif

static void onEspNowDataRecv(const esp_now_recv_info_t* recvInfo, const uint8_t* data, int dataLen) {
    if (!recvInfo || !recvInfo->src_addr || !data) return;
    if (dataLen < 6) return;
    if (memcmp(data, SEPCS_ESPNOW_MAGIC, 4) != 0) return;
    if (data[4] != SEPCS_ESPNOW_VER) return;

    const uint8_t mType = data[5];
    if (mType == SEPCS_MSG_PING && dataLen == (int)sizeof(SepcsEspNowPing)) {
        uint8_t expected = calcSepcsEspNowChecksum(data, sizeof(SepcsEspNowPing) - 1);
        if (data[sizeof(SepcsEspNowPing) - 1] != expected) return;
        const SepcsEspNowPing* p = reinterpret_cast<const SepcsEspNowPing*>(data);
        memcpy(espNowPendingMac, recvInfo->src_addr, 6);
        espNowPendingDisp   = p->displayType;
        espNowPendingMFlags = p->masterFlags;
        espNowPingPending   = true;
    } else if (mType == SEPCS_MSG_CMD && dataLen == (int)sizeof(SepcsEspNowCmd)) {
        uint8_t expected = calcSepcsEspNowChecksum(data, sizeof(SepcsEspNowCmd) - 1);
        if (data[sizeof(SepcsEspNowCmd) - 1] != expected) return;
        const SepcsEspNowCmd* c = reinterpret_cast<const SepcsEspNowCmd*>(data);
        uint8_t ln = min<uint8_t>(c->jsonLen, 200);
        if (ln > 0 && !espNowCmdPending) {
            memcpy(espNowCmdSrcMac, recvInfo->src_addr, 6);
            memcpy(espNowCmdBuf, c->jsonBody, ln);
            espNowCmdBuf[ln] = '\0';
            espNowCmdLen = ln;
            espNowCmdPending = true;
        }
    }
}

static bool ensureEspNowPeerRegistered(const uint8_t mac[6]) {
    if (!espNowReady) return false;
    if (esp_now_is_peer_exist(mac)) return true;
    esp_now_peer_info_t peerInfo = {};
    memcpy(peerInfo.peer_addr, mac, 6);
    peerInfo.channel = 0; // 0 = luon tu dong bam theo kenh Wi-Fi hien tai cua ESP32!
    peerInfo.ifidx   = WIFI_IF_STA;
    peerInfo.encrypt = false;
    return (esp_now_add_peer(&peerInfo) == ESP_OK);
}

bool initEspNowDisplayBridge() {
    if (espNowReady) return true;
    WiFi.setSleep(false);
    esp_err_t rc = esp_now_init();
    if (rc != ESP_OK) {
        Serial.printf("[ESP-NOW] Loi khoi tao esp_now_init (rc=%d)\n", (int)rc);
        return false;
    }
    espNowReady = true;
    esp_now_register_send_cb(onEspNowDataSent);
    esp_now_register_recv_cb(onEspNowDataRecv);
    ensureEspNowPeerRegistered(ESPNOW_BROADCAST_MAC);

    uint8_t curCh = 0;
    wifi_second_chan_t secCh = WIFI_SECOND_CHAN_NONE;
    esp_wifi_get_channel(&curCh, &secCh);
    Serial.printf("[ESP-NOW SLAVE] SAN SANG ket noi 2 chieu voi ESP8266 Master | ESP32 MAC: %s | CH=%u\n",
                  WiFi.macAddress().c_str(), (unsigned)curCh);
    return true;
}

void sendEspNowDisplayStatus(bool logVerbose) {
    if (!espNowReady) return;
    updateResetSafetyTimer();

    SepcsEspNowStatus pkt = {};
    memcpy(pkt.magic, SEPCS_ESPNOW_MAGIC, 4);
    pkt.ver     = SEPCS_ESPNOW_VER;
    pkt.msgType = SEPCS_MSG_STATUS;

    uint8_t curCh = (uint8_t)WiFi.channel();
    if (curCh == 0) {
        wifi_second_chan_t secCh = WIFI_SECOND_CHAN_NONE;
        esp_wifi_get_channel(&curCh, &secCh);
    }
    pkt.wifiChannel = curCh;
    ensureSepcsIdentity();
    pkt.seq = ++sepcsDeviceSeq;
    memcpy(pkt.bootId,sepcsCommands.boot,33);
    pkt.lastCommandSeq=sepcsCommands.highest;

    uint8_t pNum = 5;
    if (activePriorityLevel.length() >= 2 && activePriorityLevel[0] == 'P' && isDigit(activePriorityLevel[1])) {
        pNum = (uint8_t)(activePriorityLevel[1] - '0');
    }
    pkt.priorityNum = pNum;

    uint8_t fCode = 0;
    if (currentFsmState == "WARNING")      fCode = 1;
    else if (currentFsmState == "TRIPPED") fCode = 2;
    else if (currentFsmState == "FAULT")   fCode = 3;
    else if (currentFsmState == "STOPPED") fCode = 4;
    pkt.fsmCode     = fCode;
    pkt.parkedCount = (uint8_t)constrain(parkedCount, 0, 4);

    #if ENABLE_LAN_EDGE_SYNC
        const bool edgeActiveNow = (camEdgePort > 0 && (millis() - lastCamEdgeRxMs) <= EDGE_PEER_TIMEOUT_MS);
    #else
        const bool edgeActiveNow = false;
    #endif

    uint8_t sFlags = 0;
    if (isEmergency)          sFlags |= (1 << 0);
    if (safeForResetNow)      sFlags |= (1 << 1);
    if (relayCurrentlyClosed) sFlags |= (1 << 2);
    if (manualBarrierOpen)    sFlags |= (1 << 3);
    if (buzzerCurrentlyOn)    sFlags |= (1 << 4);
    if (camLinkOnline)        sFlags |= (1 << 5);
    if (camOccluded)          sFlags |= (1 << 6);
    if (edgeActiveNow)        sFlags |= (1 << 7);
    pkt.systemFlags = sFlags;

    uint8_t nFlags = 0;
    if (WiFi.status() == WL_CONNECTED) nFlags |= (1 << 0);
    #if ENABLE_EMQX_MQTT
        if (mqtt.connected())          nFlags |= (1 << 1);
    #else
        if (espNowMasterMqttOk)        nFlags |= (1 << 1);
    #endif
    if (anyTempProbeActive)            nFlags |= (1 << 2);
    nFlags |= (1 << 3); // gasOk
    pkt.netFlags = nFlags;

    pkt.maxTempX10  = anyTempProbeActive ? (int16_t)roundf(maxTempC * 10.0f) : (int16_t)-999;
    pkt.gasAdc      = (uint16_t)constrain(gasValue, 0, 4095);
    pkt.gasPct      = (uint8_t)constrain(gasPct, 0, 100);
    pkt.fanPct      = (uint8_t)constrain(effectiveFanPct, 0, 100);
    pkt.resetWaitMs = (uint16_t)min<unsigned long>(resetWaitRemainMs, 65535UL);

    IPAddress localIp = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP() : IPAddress(0, 0, 0, 0);
    pkt.ipOctets[0] = localIp[0];
    pkt.ipOctets[1] = localIp[1];
    pkt.ipOctets[2] = localIp[2];
    pkt.ipOctets[3] = localIp[3];

    for (int i = 0; i < 4; i++) {
        uint8_t f = 0;
        if (isOccupied[i])          f |= (1 << 0);
        if (chargingPower[i] > 0)   f |= (1 << 1);
        if (isSlotAlignBlocked(i))  f |= (1 << 2);
        if (slotTempFault[i])       f |= (1 << 3);
        if (slotLiveTempOk[i])      f |= (1 << 4);
        if (!slotUltraFault[i])     f |= (1 << 5);
        if (isSlotOccludedBlocked(i)) f |= (1 << 6);
        if (tempProbeActive[i])     f |= (1 << 7);

        uint8_t alCode = 0;
        if (isOccupied[i] || (camLinkOnline && !camOccluded && hasCamOccupiedField && camOccupied[i])) {
            if (camLinkOnline && !camOccluded) {
                if (camAlignCode[i] == 2) alCode = 2;
                else if (camAlignCode[i] == 3 || !camAligned[i]) alCode = 3;
                else alCode = 1;
            } else {
                alCode = 1;
            }
        }
        uint8_t cbCode = 0;
        if (isOccupied[i] && chargingPower[i] > 0) cbCode = 2;
        else if (camLinkOnline && !camOccluded) {
            if (camCableCode[i] == 2 || camCableConnected[i]) cbCode = 2;
            else if (camCableCode[i] == 1) cbCode = 1;
        }
        uint8_t f2 = (uint8_t)((alCode & 0x03) | ((cbCode & 0x03) << 2));
        if (slotUltraOutOfRange[i]) f2 |= (1 << 4);

        const uint32_t slotConfirmTargetMs =
            (camLinkOnline && !camOccluded && hasCamOccupiedField && camOccupied[i])
                ? PARK_FAST_DUAL_CONFIRM_MS
                : PARK_CONFIRM_MS;

        pkt.slots[i].flags            = f;
        pkt.slots[i].flags2           = f2;
        pkt.slots[i].tempX10          = slotLiveTempOk[i] ? (int16_t)roundf(slotLiveTempC[i] * 10.0f) : (int16_t)-999;
        pkt.slots[i].rorX100          = tempProbeActive[i]
                                            ? (int16_t)roundf(constrain(tempRates[i], -30.0f, 30.0f) * 100.0f)
                                            : (int16_t)0;
        if (!slotUltraFault[i] && !slotUltraOutOfRange[i] && ultraDisplayCm[i] > 0.0f && ultraDisplayCm[i] < 200.0f) {
            pkt.slots[i].distMm = (uint16_t)roundf(ultraDisplayCm[i] * 10.0f);
        } else {
            pkt.slots[i].distMm = 0xFFFF;
        }
        pkt.slots[i].confirmSec       = (uint8_t)min((unsigned)parkConfirmSec[i], 255u);
        pkt.slots[i].confirmTargetSec = (uint8_t)(slotConfirmTargetMs / 1000UL);
        pkt.slots[i].chargePct        = (uint8_t)constrain(chargingPower[i], 0, 100);
    }

    pkt.checksum = calcSepcsEspNowChecksum(reinterpret_cast<const uint8_t*>(&pkt), sizeof(SepcsEspNowStatus) - 1);

    // Gui unicast toi ESP8266 Master da ghep cap + broadcast cho Master moi bat nguon
    const unsigned long now = millis();
    if (espNowPeerPaired && (now - lastEspNowPeerRxMs <= ESPNOW_PEER_TIMEOUT_MS)) {
        ensureEspNowPeerRegistered(espNowPeerMac);
        esp_now_send(espNowPeerMac, reinterpret_cast<const uint8_t*>(&pkt), sizeof(pkt));
    }
    ensureEspNowPeerRegistered(ESPNOW_BROADCAST_MAC);
    esp_err_t rc = esp_now_send(ESPNOW_BROADCAST_MAC, reinterpret_cast<const uint8_t*>(&pkt), sizeof(pkt));
    if (rc == ESP_OK) espNowTxCount++;
    lastEspNowPushMs = now;

    if (logVerbose) {
        Serial.printf("[ESP-NOW SLAVE] TX seq=%lu CH=%u P%u parked=%u G=%u%% master=%s(Web:%s) tx=%lu ok=%lu ping=%lu cmd=%lu\n",
                      (unsigned long)pkt.seq, (unsigned)pkt.wifiChannel, (unsigned)pkt.priorityNum,
                      (unsigned)pkt.parkedCount, (unsigned)pkt.gasPct,
                      espNowPeerPaired ? "YES" : "NO", espNowMasterMqttOk ? "OK" : "OFF",
                      (unsigned long)espNowTxCount, (unsigned long)espNowTxOkCount,
                      (unsigned long)espNowRxPingCount, (unsigned long)espNowRxCmdCount);
    }
}

void serviceEspNowDisplayBridge() {
    if (!espNowReady) return;
    const unsigned long now = millis();

    // 1. Thuc thi ngay lenh dieu khien tu Web do ESP8266 Master chuyen xuong qua ESP-NOW!
    if (espNowCmdPending) {
        String cmdStr = String(espNowCmdBuf);
        uint8_t srcMac[6];
        memcpy(srcMac, espNowCmdSrcMac, 6);
        espNowCmdPending = false;
        espNowRxCmdCount++;
        memcpy(espNowPeerMac, srcMac, 6);
        espNowPeerPaired = true;
        lastEspNowPeerRxMs = now;
        ensureEspNowPeerRegistered(espNowPeerMac);

        Serial.printf("\n[SLAVE <- MASTER CMD] %s\n", cmdStr.c_str());
        applyControlJson(cmdStr, false);
        sendEspNowDisplayStatus(false);
        return;
    }

    // 2. Nhan PING tu ESP8266 Master -> ghep cap tu dong & phan hoi tuc thi!
    if (espNowPingPending) {
        espNowPingPending = false;
        uint8_t srcMac[6];
        memcpy(srcMac, espNowPendingMac, 6);
        uint8_t dispType = espNowPendingDisp;
        uint8_t mFlags   = espNowPendingMFlags;
        espNowRxPingCount++;

        const bool isNewPeer = (!espNowPeerPaired || memcmp(espNowPeerMac, srcMac, 6) != 0);
        memcpy(espNowPeerMac, srcMac, 6);
        espNowPeerPaired   = true;
        espNowPeerDispType = dispType;
        espNowMasterMqttOk = (mFlags & (1 << 1)) != 0;
        lastEspNowPeerRxMs = now;
        ensureEspNowPeerRegistered(espNowPeerMac);

        if (isNewPeer) {
            uint8_t curCh = (uint8_t)WiFi.channel();
            Serial.printf("\n[ESP-NOW SLAVE] DA GHEP CAP ESP8266 MASTER! MAC=%02X:%02X:%02X:%02X:%02X:%02X | CH=%u | Web=%s\n",
                          srcMac[0], srcMac[1], srcMac[2], srcMac[3], srcMac[4], srcMac[5],
                          (unsigned)curCh, espNowMasterMqttOk ? "OK" : "CHO");
        }
        sendEspNowDisplayStatus(false);
        return;
    }

    if (now - lastEspNowPushMs >= ESPNOW_PUSH_INTERVAL_MS) {
        sendEspNowDisplayStatus(false);
    }
}
#endif

void publishStatusNow() {
    String mqttPayload = buildStatusJson(false);
    #if ENABLE_LAN_EDGE_SYNC
    String udpPayload = buildStatusJson(true);
    pushLanEventToPeers(udpPayload);
    #endif
    #if ENABLE_ESPNOW_DISPLAY
    sendEspNowDisplayStatus(false);
    #endif
    #if ENABLE_EMQX_MQTT
    if (mqtt.connected()) {
        String topic = String(MQTT_PREFIX) + "/status";
        mqtt.publish(topic.c_str(), mqttPayload.c_str(), true);
    }
    #endif
    lastEventSig = computeEventSignature();
}

int findJsonValueStart(const String& body, const char* key) {
    String needle = String("\"") + key + "\"";
    int from = 0;
    const int nLen = (int)body.length();
    while (from < nLen) {
        int idx = body.indexOf(needle, from);
        if (idx < 0) return -1;
        int p = idx + (int)needle.length();
        while (p < nLen && (body[p] == ' ' || body[p] == '\t' || body[p] == '\r' || body[p] == '\n')) p++;
        if (p < nLen && body[p] == ':') {
            p++;
            while (p < nLen && (body[p] == ' ' || body[p] == '\t' || body[p] == '\r' || body[p] == '\n')) p++;
            return p;
        }
        from = idx + (int)needle.length();
    }
    return -1;
}

bool parseJsonStringField(const String& body, const char* key, String& outVal) {
    int p = findJsonValueStart(body, key);
    const int nLen = (int)body.length();
    if (p < 0 || p >= nLen || body[p] != '"') return false;
    p++;
    String res = "";
    while (p < nLen && body[p] != '"') {
        if (body[p] == '\\' && (p + 1) < nLen) p++;
        res += body[p++];
    }
    if (p >= nLen || body[p] != '"') return false;
    outVal = res;
    return true;
}

bool parseJsonIntField(const String& body, const char* key, int& outVal) {
    int p = findJsonValueStart(body, key);
    const int nLen = (int)body.length();
    if (p < 0 || p >= nLen) return false;
    bool neg = false;
    if (body[p] == '-') {
        neg = true;
        p++;
    }
    if (p >= nLen || !isDigit(body[p])) return false;
    long val = 0;
    while (p < nLen && isDigit(body[p])) {
        val = val * 10L + (body[p] - '0');
        p++;
    }
    outVal = (int)(neg ? -val : val);
    return true;
}

bool parseJsonBoolField(const String& body, const char* key, bool& outVal) {
    int p = findJsonValueStart(body, key);
    if (p < 0) return false;
    if (body.startsWith("true", p))  { outVal = true;  return true; }
    if (body.startsWith("false", p)) { outVal = false; return true; }
    return false;
}

bool parseBitArray4(const String& body, const char* key, bool out[4]) {
    int p = findJsonValueStart(body, key);
    const int nLen = (int)body.length();
    if (p < 0 || p >= nLen || body[p] != '[') return false;
    p++;
    int s = 0;
    while (p < nLen && body[p] != ']' && s < 4) {
        if (body[p] == '1') {
            out[s++] = true;
        } else if (body[p] == '0') {
            out[s++] = false;
        } else if (body.startsWith("true", p)) {
            out[s++] = true;
            p += 3;
        } else if (body.startsWith("false", p)) {
            out[s++] = false;
            p += 4;
        }
        p++;
    }
    return (s == 4);
}

bool parseUintArray4(const String& body, const char* key, uint8_t out[4]) {
    int p = findJsonValueStart(body, key);
    const int nLen = (int)body.length();
    if (p < 0 || p >= nLen || body[p] != '[') return false;
    p++;
    int s = 0;
    while (p < nLen && body[p] != ']' && s < 4) {
        while (p < nLen && !isDigit(body[p]) && body[p] != ']') p++;
        if (p >= nLen || body[p] == ']') break;
        unsigned int val = 0;
        while (p < nLen && isDigit(body[p])) {
            val = val * 10U + (unsigned int)(body[p] - '0');
            p++;
        }
        out[s++] = (uint8_t)min(val, 255U);
    }
    return (s == 4);
}

int parseSlotIndexFromJson(const String& body) {
    String sid = "";
    if (!parseJsonStringField(body, "slotId", sid)) {
        if (!parseJsonStringField(body, "slot", sid)) return -1;
    }
    sid.trim();
    sid.toUpperCase();
    if (sid == "A01" || sid == "S1") return 0;
    if (sid == "A02" || sid == "S2") return 1;
    if (sid == "A03" || sid == "S3") return 2;
    if (sid == "A04" || sid == "S4") return 3;
    return -1;
}

void sepcsPublishCommandAck(const String& id, uint64_t seq, const char* status) {
    ensureSepcsIdentity();
    char ack[201];
    snprintf(ack, sizeof(ack), "{\"protocolVersion\":3,\"commandId\":\"%s\",\"deviceBootId\":\"%s\",\"commandSeq\":%llu,\"status\":\"%s\"}", id.c_str(), sepcsCommands.boot, (unsigned long long)seq, status);
    #if ENABLE_EMQX_MQTT
    if (mqtt.connected()) mqtt.publish((String(MQTT_PREFIX) + "/ack").c_str(), ack, false);
    #endif
    #if ENABLE_ESPNOW_DISPLAY
    if (espNowReady && espNowPeerPaired) {
        SepcsEspNowCmd frame = {};
        memcpy(frame.magic, SEPCS_ESPNOW_MAGIC, 4); frame.ver=SEPCS_ESPNOW_VER; frame.msgType=0x04;
        frame.jsonLen=(uint8_t)strlen(ack); memcpy(frame.jsonBody, ack, frame.jsonLen);
        frame.checksum=calcSepcsEspNowChecksum(reinterpret_cast<const uint8_t*>(&frame), sizeof(frame)-1);
        esp_now_send(espNowPeerMac, reinterpret_cast<uint8_t*>(&frame), sizeof(frame));
        ensureEspNowPeerRegistered(ESPNOW_BROADCAST_MAC);
        esp_now_send(ESPNOW_BROADCAST_MAC, reinterpret_cast<uint8_t*>(&frame), sizeof(frame));
    }
    #endif
}
bool sepcsBeforeCommand(const String& body) {
    String id, target;
    const bool queryOnly=parseJsonStringField(body,"ackRequest",id);
    if (!queryOnly && !parseJsonStringField(body, "commandId", id)) return true;
    ensureSepcsIdentity(); parseJsonStringField(body, "targetBootId", target);
    int pos=findJsonValueStart(body, "commandSeq");
    uint64_t seq=pos>=0?strtoull(body.c_str()+pos, nullptr, 10):0;
    auto result=sepcsCommands.check(id.c_str(), target.c_str(), seq);
    if (result==SepcsCommandProtocol::NEW_COMMAND) return !queryOnly;
    if (result!=SepcsCommandProtocol::INVALID_COMMAND) sepcsPublishCommandAck(id,seq,
        result==SepcsCommandProtocol::DUPLICATE?"PROCESSED":result==SepcsCommandProtocol::BOOT_MISMATCH?"BOOT_MISMATCH":"STALE_COMMAND");
    return false;
}
void sepcsAfterCommand(const String& body) {
    String id; if (!parseJsonStringField(body, "commandId", id)) return;
    int pos=findJsonValueStart(body, "commandSeq"); uint64_t seq=pos>=0?strtoull(body.c_str()+pos,nullptr,10):0;
    sepcsCommands.remember(id.c_str(),seq); sepcsPublishCommandAck(id,seq,"PROCESSED");
}

void applyControlJson(const String& body, bool alsoPublishMqtt) {
    if (!sepcsBeforeCommand(body)) return;
    updateResetSafetyTimer();

    #if ENABLE_LAN_EDGE_SYNC
    int seqParsed = 0;
    if (parseJsonIntField(body, "syncSeq", seqParsed) && seqParsed > 0) {
        lastSyncSeq = (uint32_t)seqParsed;
    }
    #endif

    // 1. Lenh PCCC khan cap (P0) / Reset -> Arm (P1)
    String actionVal = "";
    if (parseJsonStringField(body, "action", actionVal)) {
        actionVal.trim();
        actionVal.toLowerCase();
        if (actionVal == "emergency") {
            manualEmergency = true;
            systemStopped = false;
            safeBelowSinceMs = 0;
            safeForResetNow = false;
            resetWaitRemainMs = 5000UL;
            Serial.println("\n>> [EMQX][P0]: Kich hoat NGAT KHAN PCCC tu xa!");
        } else if (actionVal == "reset") {
            if (safeForResetNow) {
                p0SafetyLatched = false;
                manualEmergency = false;
                camPcccAlarm = false;
                systemStopped = true;
                manualBuzzerOn = false;
                manualFanLevel = -1;
                for (int i = 0; i < 4; i++) {
                    slotTempFault[i] = false;
                    tempBadStreak[i] = 0;
                    tempGoodStreak[i] = 0;
                }
                Serial.println("\n>> [EMQX][P1]: Da RESET khoa khan cap -> Cho lenh Kich hoat (Arm).");
            } else {
                Serial.printf("\n[EMQX][P0]: TU CHOI RESET! Can an toan (<40C & <40%% khi) lien tuc du 5s (con %lu ms)!\n", resetWaitRemainMs);
            }
        } else if (actionVal == "arm") {
            if (!sensorEmergency && !p0SafetyLatched && !manualEmergency && !camPcccAlarm) {
                systemStopped = false;
                manualBuzzerOn = false;
                manualFanLevel = -1;
                Serial.println("\n>> [EMQX][P1->P5]: Da KICH HOAT LAI (ARM) he thong sac.");
            }
        }
    }

    // 6 (som). Doc camPccc & 5 co Camera truoc khi xu ly Barie/Coi de dong bo P0 trong cung 1 goi JSON
    const bool hasCamPacket = (
        findJsonValueStart(body, "camCable") >= 0 ||
        findJsonValueStart(body, "camOccupied") >= 0 ||
        findJsonValueStart(body, "camCableCode") >= 0 ||
        findJsonValueStart(body, "camAlignCode") >= 0 ||
        findJsonValueStart(body, "camOccluded") >= 0 ||
        findJsonValueStart(body, "camPccc") >= 0
    );
    if (hasCamPacket) {
        camLinkOnline = true;
        lastCamSyncMs = millis();

        bool parsedOccFlag = false;
        if (parseJsonBoolField(body, "camOccluded", parsedOccFlag)) {
            camOccluded = parsedOccFlag;
        } else if (findJsonValueStart(body, "camOccupied") >= 0 || findJsonValueStart(body, "camCable") >= 0) {
            camOccluded = false;
        }

        if (!camOccluded) {
            if (parseBitArray4(body, "camOccupied", camOccupied)) {
                hasCamOccupiedField = true;
            }
            if (parseBitArray4(body, "camCable", camCableConnected)) {
                for (int i = 0; i < 4; i++) {
                    camCableCode[i] = camCableConnected[i] ? 2 : 0;
                }
            }
            if (parseUintArray4(body, "camCableCode", camCableCode)) {
                for (int i = 0; i < 4; i++) {
                    camCableConnected[i] = (camCableCode[i] == 2);
                }
            }
            if (parseBitArray4(body, "camAligned", camAligned)) {
                for (int i = 0; i < 4; i++) {
                    camAlignCode[i] = camAligned[i] ? (camOccupied[i] ? 1 : 0) : 3;
                }
            }
            if (parseUintArray4(body, "camAlignCode", camAlignCode)) {
                for (int i = 0; i < 4; i++) {
                    camAligned[i] = (camAlignCode[i] != 2 && camAlignCode[i] != 3);
                }
            }
        }

        bool parsedPccc = false;
        if (parseJsonBoolField(body, "camPccc", parsedPccc)) {
            camPcccAlarm = parsedPccc;
        } else if (findJsonValueStart(body, "camOccupied") >= 0 || findJsonValueStart(body, "camCable") >= 0) {
            camPcccAlarm = false;
        }
        if (camPcccAlarm) {
            manualEmergency = true;
            safeBelowSinceMs = 0;
            safeForResetNow = false;
            resetWaitRemainMs = 5000UL;
        }
    }

    const bool emergencyNow = (sensorEmergency || p0SafetyLatched || manualEmergency || camPcccAlarm);

    // 2. Dieu khien Barie tu Web SEPCS hoac Auto-Barrier Camera_Vision (uu tien lenh tay Web 20s)
    String gateModeVal = "";
    if (parseJsonStringField(body, "gateMode", gateModeVal) && gateModeVal.equalsIgnoreCase("AUTO")) {
        manualGateOverrideActive = false;
    }
    String srcVal = "";
    parseJsonStringField(body, "source", srcVal);
    const bool isAutoBarrierCmd = srcVal.equalsIgnoreCase("camera-auto-barrier");

    if (manualGateOverrideActive && (millis() - manualGateOverrideStartMs) >= 20000UL) {
        manualGateOverrideActive = false;
    }

    String gateVal = "";
    if (parseJsonStringField(body, "gate", gateVal)) {
        gateVal.trim();
        gateVal.toUpperCase();
        if (isAutoBarrierCmd && manualGateOverrideActive) {
            Serial.println("\n[BARIE][P4]: Dang uu tien lenh tay Web (20s) -> bo qua auto-barrier.");
        } else if (gateVal == "OPEN") {
            if (emergencyNow) {
                Serial.println("\n[EMQX][P0]: Dang co chay! Barie bi KHOA CUONG BUC (Mo thoat hiem)!");
            } else {
                manualBarrierOpen = true;
                servoManualPulseOverride = false;
                if (isAutoBarrierCmd) {
                    lastAutoBarrierOpenMs = millis();
                } else {
                    manualGateOverrideStartMs = millis();
                    manualGateOverrideActive = true;
                }
                Serial.printf("\n>> [%s][P4]: Da MO Barie (%u us).\n", isAutoBarrierCmd ? "EDGE-CAM" : "EMQX", (unsigned)SERVO_OPEN_US);
            }
        } else if (gateVal == "CLOSED") {
            if (emergencyNow) {
                Serial.println("\n[EMQX][P0]: TU CHOI! Dang co chay, khong duoc dong Barie!");
            } else if (isAutoBarrierCmd && manualBarrierOpen && lastAutoBarrierOpenMs > 0 &&
                       (millis() - lastAutoBarrierOpenMs) < AUTO_BARRIER_MIN_OPEN_MS) {
                Serial.println("\n[BARIE][ANTI-CHATTER]: Giu MO an toan toi thieu 0.9s -> cho nhip tiep theo.");
            } else {
                manualBarrierOpen = false;
                servoManualPulseOverride = false;
                if (!isAutoBarrierCmd) {
                    manualGateOverrideStartMs = millis();
                    manualGateOverrideActive = true;
                }
                Serial.printf("\n>> [%s][P4]: Da DONG Barie (%u us).\n", isAutoBarrierCmd ? "EDGE-CAM" : "EMQX", (unsigned)SERVO_CLOSED_US);
            }
        }
    }

    // 3. Dieu khien Quat PWM 5 muc tu Web SEPCS
    int fanLvl = 0;
    if (parseJsonIntField(body, "fanLevel", fanLvl)) {
        if (fanLvl == -1 || fanLvl == 0 || fanLvl == 25 || fanLvl == 50 || fanLvl == 75 || fanLvl == 100) {
            manualFanLevel = fanLvl;
        }
    }
    String fanModeVal = "";
    if (parseJsonStringField(body, "fanMode", fanModeVal) && fanModeVal.equalsIgnoreCase("AUTO")) {
        manualFanLevel = -1;
    }

    // 4. Dieu khien Coi bao tu Web SEPCS
    String buzzerVal = "";
    if (parseJsonStringField(body, "buzzer", buzzerVal)) {
        buzzerVal.trim();
        buzzerVal.toUpperCase();
        if (buzzerVal == "ON") {
            manualBuzzerOn = true;
        } else if (buzzerVal == "OFF" && !emergencyNow) {
            manualBuzzerOn = false;
        }
    }

    // 5. Bat/tat trang thai cho phep sac rieng tung o A01..A04 (khong xoa loi phan cung P1 tu xa!)
    int slotIdx = parseSlotIndexFromJson(body);
    String pillarVal = "";
    if (slotIdx >= 0 && parseJsonStringField(body, "pillarState", pillarVal)) {
        pillarVal.trim();
        pillarVal.toUpperCase();
        if (pillarVal == "STOP") {
            slotChargeAllowed[slotIdx] = false;
            slotApprovedForCharge[slotIdx] = false;
            Serial.printf("\n>> [EMQX][P4]: Tam DUNG sac o %s.\n", SLOT_IDS[slotIdx]);
        } else if (pillarVal == "CHARGING") {
            slotChargeAllowed[slotIdx] = true;
            Serial.printf("\n>> [EMQX][P4]: Cho phep SAC o %s.\n", SLOT_IDS[slotIdx]);
        }
    }

    applyOutputs();
    if (alsoPublishMqtt) {
        publishStatusNow();
    } else {
        lastEventSig = computeEventSignature();
    }
    sepcsAfterCommand(body);
}

#if ENABLE_LAN_EDGE_SYNC
IPAddress getLanBroadcastIp() {
    uint32_t ip   = (uint32_t)WiFi.localIP();
    uint32_t mask = (uint32_t)WiFi.subnetMask();
    if (ip == 0 || mask == 0) return IPAddress(255, 255, 255, 255);
    return IPAddress(ip | ~mask);
}

void broadcastEspEdgeBeacon(bool force) {
    if (!lanUdpStarted || WiFi.status() != WL_CONNECTED) return;
    const unsigned long now = millis();
    const bool camEdgeFresh = (camEdgePort > 0 && (now - lastCamEdgeRxMs) <= EDGE_PEER_TIMEOUT_MS);
    if (!force && camEdgeFresh) return;
    if (!force && (now - lastEdgeBeaconMs) < EDGE_BEACON_INTERVAL_MS) return;
    lastEdgeBeaconMs = now;

    String beacon;
    beacon.reserve(220);
    beacon += "{\"type\":\"SEPCS_ESP_BEACON\",\"board\":\"ESP32\",\"profile\":\"ESP32_REAL_BOARD\",";
    beacon += "\"localIp\":\"" + WiFi.localIP().toString() + "\",";
    beacon += "\"lanPort\":" + String(LAN_UDP_PORT) + ",";
    beacon += "\"state\":\"" + currentFsmState + "\",";
    beacon += "\"priorityLevel\":\"" + activePriorityLevel + "\",";
    beacon += "\"camFusion\":" + String(camLinkOnline ? "true" : "false") + "}";

    IPAddress subBcast = getLanBroadcastIp();
    sendLanStatusTo(subBcast, CAM_DISCOVERY_PORT, beacon);
    IPAddress globalBcast(255, 255, 255, 255);
    if (subBcast != globalBcast) {
        sendLanStatusTo(globalBcast, CAM_DISCOVERY_PORT, beacon);
    }
}

void ensureLanUdpStarted() {
    if (WiFi.status() != WL_CONNECTED) {
        if (lanUdpStarted) {
            lanUdp.stop();
            lanUdpStarted = false;
            camEdgePort = 0;
            lastHubLanPort = 0;
        }
        return;
    }
    if (!lanUdpStarted) {
        WiFi.setSleep(false); // Tat che do ngu Wi-Fi de giam do tre UDP LAN tu ~150ms xuong ~3-8ms!
        if (lanUdp.begin(LAN_UDP_PORT)) {
            lanUdpStarted = true;
            Serial.printf("[LAN-EDGE] San sang bat tay truc tiep Camera_Vision <-> ESP32 tai UDP %s:%u\n",
                          WiFi.localIP().toString().c_str(), LAN_UDP_PORT);
            broadcastEspEdgeBeacon(true);
        }
    }
}

void handleLanUdpPackets() {
    if (!lanUdpStarted) return;
    int pktSize = lanUdp.parsePacket();
    while (pktSize > 0) {
        String msg;
        msg.reserve(pktSize + 1);
        while (lanUdp.available()) {
            msg += static_cast<char>(lanUdp.read());
        }
        IPAddress remoteIp = lanUdp.remoteIP();
        uint16_t remotePort = lanUdp.remotePort();
        const unsigned long rxNow = millis();

        String pktType = "";
        String pktFrom = "";
        parseJsonStringField(msg, "type", pktType);
        parseJsonStringField(msg, "from", pktFrom);
        pktType.toUpperCase();
        pktFrom.toLowerCase();

        const bool fromCameraEdge = (
            pktFrom == "camera_vision" ||
            pktType == "SEPCS_EDGE_HELLO" ||
            pktType == "SEPCS_EDGE_SYNC" ||
            pktType == "SEPCS_EDGE_PING"
        );
        if (remotePort > 0) {
            if (fromCameraEdge) {
                const bool peerChanged = (camEdgeIp != remoteIp || camEdgePort != remotePort);
                camEdgeIp = remoteIp;
                camEdgePort = remotePort;
                lastCamEdgeRxMs = rxNow;
                lastEdgePeerRole = "camera_vision";
                if (peerChanged) {
                    Serial.printf("\n[LAN-EDGE] Da ghep cap truc tiep Camera_Vision tai %s:%u!\n",
                                  remoteIp.toString().c_str(), remotePort);
                }
            } else {
                lastHubLanIp = remoteIp;
                lastHubLanPort = remotePort;
                lastHubLanRxMs = rxNow;
                if (camEdgePort == 0) lastEdgePeerRole = "cloud_hub";
            }
        }

        if (pktType == "SEPCS_EDGE_HELLO" || pktType == "SEPCS_EDGE_PING") {
            int seqParsed = 0;
            if (parseJsonIntField(msg, "syncSeq", seqParsed) && seqParsed > 0) {
                lastSyncSeq = (uint32_t)seqParsed;
            }
            sendLanStatusTo(remoteIp, remotePort, buildStatusJson(true));
        } else {
            // 1) Bat tay nhanh tai bien: cap nhat Camera/Barie -> applyOutputs() -> tra ngay ACK UDP (<10ms)!
            String prevSig = lastEventSig;
            applyControlJson(msg, false);
            String udpAckJson = buildStatusJson(true);
            sendLanStatusTo(remoteIp, remotePort, udpAckJson);

            #if ENABLE_ESPNOW_DISPLAY
            if (computeEventSignature() != prevSig) {
                sendEspNowDisplayStatus(false);
            }
            #endif

            // 2) ESP32 chu dong day ngay trang thai da hop nhat len EMQX -> Web neu co thay doi (0ms cho 1s!)
            #if ENABLE_EMQX_MQTT
            String curSig = computeEventSignature();
            if (mqtt.connected() && curSig != prevSig) {
                String topic = String(MQTT_PREFIX) + "/status";
                String mqttAckJson = buildStatusJson(false);
                mqtt.publish(topic.c_str(), mqttAckJson.c_str(), true);
                lastMqttPubMs = millis();
            }
            #endif
        }
        pktSize = lanUdp.parsePacket();
    }
}
#endif

void ensureWifiConnected() {
    const unsigned long now = millis();
    if (strcmp(WIFI_SSID, "TEN_WIFI_CUA_BAN") == 0) return;
    if (WiFi.status() == WL_CONNECTED) return;
    if (now - lastWifiTryMs < 10000UL) return;
    lastWifiTryMs = now;
    const char* trySsid = WIFI_SSID;
    const char* tryPass = WIFI_PASS;
    for (uint8_t step = 1; step <= 3; step++) {
        uint8_t cand = (uint8_t)((activeWifiSlot + step) % 3);
        if (getWifiProfile(cand, trySsid, tryPass)) {
            activeWifiSlot = cand;
            break;
        }
    }
    Serial.printf("[WIFI SLAVE] Dang ket noi lai %s...\n", trySsid);
    WiFi.disconnect(false, false);
    delay(60);
    if (strlen(tryPass) > 0) WiFi.begin(trySsid, tryPass);
    else                     WiFi.begin(trySsid);
}

#if ENABLE_EMQX_MQTT
void onMqttMessage(char* topic, byte* payload, unsigned int length) {
    String msg;
    msg.reserve(length + 1);
    for (unsigned int i = 0; i < length; i++) msg += static_cast<char>(payload[i]);
    Serial.printf("\n[EMQX RX] %s -> %s\n", topic, msg.c_str());
    applyControlJson(msg);
}

void ensureWifiAndMqtt() {
    ensureWifiConnected();
    if (WiFi.status() != WL_CONNECTED) return;

    const unsigned long now = millis();
    if (mqtt.connected()) return;
    if (strlen(MQTT_HOST) < 5 || strncmp(MQTT_PASS, "YOUR_", 5) == 0) return;
    if (now - lastMqttTryMs < MQTT_RETRY_MS) return;
    lastMqttTryMs = now;

    String cid      = "sepcs-board-" + String((uint32_t)(ESP.getEfuseMac() & 0xFFFFFF), HEX);
    String lwtTopic = String(MQTT_PREFIX) + "/lwt";
    String ctlTopic = String(MQTT_PREFIX) + "/control";

    Serial.printf("[EMQX] Ket noi %s:%u (%s)... ", MQTT_HOST, MQTT_PORT, cid.c_str());
    if (mqtt.connect(cid.c_str(), MQTT_USER, MQTT_PASS, lwtTopic.c_str(), 1, true, "offline")) {
        Serial.println("THANH CONG!");
        mqtt.publish(lwtTopic.c_str(), "online", true);
        mqtt.subscribe(ctlTopic.c_str(), 1);
        publishStatusNow();
    } else {
        Serial.printf("THAT BAI (rc=%d)\n", mqtt.state());
    }
}
#endif

// ==================== 12. QUET & IN ROM DS18B20 + LENH SERIAL MONITOR ====================
bool isZeroRom(const uint8_t rom[8]) {
    for (int b = 0; b < 8; b++) {
        if (rom[b] != 0x00) return false;
    }
    return true;
}

bool romEquals(const uint8_t a[8], const uint8_t b[8]) {
    for (int i = 0; i < 8; i++) {
        if (a[i] != b[i]) return false;
    }
    return true;
}

void printMappedDs18b20Roms() {
    Serial.println("[DS18B20] Bang anh xa ROM hien tai (copy vao SLOT_ROM_OVERRIDE neu can khoa o):");
    for (int i = 0; i < 4; i++) {
        if (sensorMapped[i]) {
            const DeviceAddress& a = slotAddresses[i];
            Serial.printf("  %s -> {0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X}\n",
                SLOT_IDS[i], a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]);
        } else {
            Serial.printf("  %s -> (CHUA PHAT HIEN CAM BIEN)\n", SLOT_IDS[i]);
        }
    }
}

void handleSerialInput() {
    if (Serial.available() > 0) {
        String input = Serial.readStringUntil('\n');
        input.trim();
        if (input.length() == 0) return;

        if (input.equalsIgnoreCase("O")) {
            if (isEmergency) {
                Serial.println("\n[CANH BAO][P0]: Dang co chay! Barie bi KHOA CUONG BUC!");
            } else {
                manualBarrierOpen = true;
                servoManualPulseOverride = false;
                applyOutputs();
                publishStatusNow();
                Serial.printf("\n>> [THU CONG][P4]: Da MO Barie (%u us, xoay mem + tu nha PWM).\n", (unsigned)SERVO_OPEN_US);
            }
        } else if (input.equalsIgnoreCase("C")) {
            if (isEmergency) {
                Serial.println("\n[TU CHOI NGUY HIEM][P0]: DANG CO CHAY! KHONG DUOC PHEP DONG BARIE!");
            } else {
                manualBarrierOpen = false;
                servoManualPulseOverride = false;
                applyOutputs();
                publishStatusNow();
                Serial.printf("\n>> [THU CONG][P4]: Da DONG Barie (%u us, xoay mem + tu nha PWM).\n", (unsigned)SERVO_CLOSED_US);
            }
        } else if (input.equalsIgnoreCase("ROM")) {
            printMappedDs18b20Roms();
        } else if (input.equalsIgnoreCase("RELAY_TEST") || input.equalsIgnoreCase("R")) {
            if (isEmergency) {
                Serial.println("\n[CANH BAO][P0]: Dang co chay! Khong duoc kich hoat Relay!");
            } else {
                relayTestUntilMs = millis() + 5000UL;
                applyOutputs();
                publishStatusNow();
                Serial.printf("\n>> [TEST RELAY D%d]: DA KICH HOAT RELAY (HIGH -> DONG COM-NO) trong 5 giay! (Kiem tra tieng tach & den LED sac)\n", PIN_MASTER_RELAY);
            }
        } else if (input.equalsIgnoreCase("RELAY_OFF")) {
            relayTestUntilMs = 0;
            applyOutputs();
            publishStatusNow();
            Serial.printf("\n>> [TEST RELAY D%d]: Da tat che do test -> tro ve tu dong.\n", PIN_MASTER_RELAY);
        #if ENABLE_ESPNOW_DISPLAY
        } else if (input.equalsIgnoreCase("NOW") || input.equalsIgnoreCase("ESPNOW")) {
            Serial.printf("[ESP-NOW] ESP32 MAC=%s | CH=%d | Paired=%s (%02X:%02X:%02X:%02X:%02X:%02X)\n",
                          WiFi.macAddress().c_str(), (int)WiFi.channel(),
                          espNowPeerPaired ? "YES" : "NO",
                          espNowPeerMac[0], espNowPeerMac[1], espNowPeerMac[2],
                          espNowPeerMac[3], espNowPeerMac[4], espNowPeerMac[5]);
            sendEspNowDisplayStatus(true);
        #endif
        #if ENABLE_OLED_SH1106
        } else if (input.equalsIgnoreCase("I2C")) {
            diagnoseOledI2cBus();
        } else if (input.equalsIgnoreCase("SSD1306")) {
            oledUseSh1106 = false;
            if (initOledDisplay()) renderOledStatus();
        } else if (input.equalsIgnoreCase("SH1106")) {
            oledUseSh1106 = true;
            if (initOledDisplay()) renderOledStatus();
        } else if (input.equalsIgnoreCase("FLIP")) {
            oledFlipped180 = !oledFlipped180;
            if (oledReady && activeOled) {
                activeOled->setDisplayRotation(oledFlipped180 ? U8G2_R2 : U8G2_R0);
                renderOledStatus();
            }
            Serial.printf("[OLED] Da xoay man hinh: %s do\n", oledFlipped180 ? "180" : "0");
        } else if (input.length() == 1 && (input.charAt(0) == 'a' || input.charAt(0) == 'b' || input.charAt(0) == 'd' || input.charAt(0) == 'e')) {
            runOledDiagnosticProfile(input.charAt(0));
            if (input.charAt(0) == 'e') renderOledStatus();
        #endif
        } else if (input.length() == 1 && input.charAt(0) >= '1' && input.charAt(0) <= '3') {
            if (isEmergency) {
                Serial.println("\n[CANH BAO][P0]: Dang co chay! Khong duoc test servo!");
            } else {
                const uint8_t idx = (uint8_t)(input.charAt(0) - '1');
                const uint16_t targetUs = SERVO_PRESET_US[idx];
                servoManualPulseOverride = (idx == 0);
                if (idx == 1) manualBarrierOpen = false;
                if (idx == 2) manualBarrierOpen = true;
                commandBarrierServoUs(targetUs, true);
                Serial.printf("\n>> [TEST SERVO][P4]: Preset %c -> %u us (1=950 giua, 2=1200 dong, 3=680 mo)\n",
                              input.charAt(0), (unsigned)targetUs);
            }
        } else if (isDigit(input.charAt(0))) {
            int val = input.toInt();
            if (!isEmergency) {
                if (val >= SERVO_MIN_SAFE_US && val <= SERVO_MAX_SAFE_US) {
                    servoManualPulseOverride = true;
                    commandBarrierServoUs((uint16_t)val, true);
                    Serial.printf("\n>> [TEST SERVO][P4]: Xoay mem den xung truc tiep %d us!\n", val);
                } else if (val >= 0 && val <= 180) {
                    // Quy doi an toan 0..90 -> 680..1200 us (chan vuot nguong nhua SG90!)
                    const int clampedDeg = constrain(val, 0, 90);
                    const uint16_t mappedUs = (uint16_t)map(clampedDeg, 0, 90, SERVO_OPEN_US, SERVO_CLOSED_US);
                    servoManualPulseOverride = true;
                    commandBarrierServoUs(mappedUs, true);
                    Serial.printf("\n>> [TEST SERVO][P4]: %d do -> quy doi an toan %u us (680=MO .. 1200=DONG)!\n",
                                  clampedDeg, (unsigned)mappedUs);
                }
            }
        }
    }
}

void waitWhileServicing(uint32_t waitMs) {
    const uint32_t start = millis();
    while ((uint32_t)(millis() - start) < waitMs) {
        handleSerialInput();
        serviceBarrierServo();
        serviceFanKickstart();
        #if ENABLE_LAN_EDGE_SYNC
            handleLanUdpPackets();
        #endif
        #if ENABLE_EMQX_MQTT
            if (mqtt.connected()) mqtt.loop();
        #endif
        delay(1);
    }
}

int readGasAdcAveraged() {
    long sum = 0;
    for (int k = 0; k < 4; k++) {
        sum += analogRead(PIN_GAS_AOUT);
        delayMicroseconds(150);
    }
    return (int)(sum / 4L);
}

enum UltraReadStatus : uint8_t {
    ULTRA_OK_DIST      = 0,  // Do duoc khoang cach hop le (1.0 .. 200 cm, da loc 3 tang)
    ULTRA_OUT_OF_RANGE = 1,  // ECHO co len HIGH (cam bien SONG 100%) nhung ngoai tam do (>200cm / khoang trong) -> KHONG PHAI LOI!
    ULTRA_HW_FAULT     = 2   // LOI PHAN CUNG THAT: ECHO khong len HIGH sau TRIG (dut day / mat 5V) hoac ket HIGH truoc TRIG!
};

// ==================== 12B. NGAT CUNG IRAM_ATTR & DOC SIEU AM HC-SR04 LUAN PHIEN 4 KENH ====================
portMUX_TYPE      ultraIsrMux       = portMUX_INITIALIZER_UNLOCKED;
volatile int8_t   ultraIsrActiveIdx = -1;
volatile bool     ultraIsrRose      = false;
volatile bool     ultraIsrFell      = false;
volatile int64_t  ultraIsrRiseUs    = 0;
volatile int64_t  ultraIsrFallUs    = 0;

static inline void IRAM_ATTR handleEchoEdgeISR(uint8_t idx) {
    if (ultraIsrActiveIdx != (int8_t)idx) return;
    const int64_t t = esp_timer_get_time();
    // Doc thanh ghi GPIO truc tiep trong IRAM (100% an toan cache flash; tat ca chan ECHO 14,27,26,25 < 32)
    const uint32_t lvl = (REG_READ(GPIO_IN_REG) >> PIN_ECHO[idx]) & 1U;
    if (lvl) {
        if (!ultraIsrRose) {
            ultraIsrRiseUs = t;
            ultraIsrRose = true;
        }
    } else {
        if (ultraIsrRose && !ultraIsrFell) {
            ultraIsrFallUs = t;
            ultraIsrFell = true;
        }
    }
}

void IRAM_ATTR isrEcho0() { handleEchoEdgeISR(0); }
void IRAM_ATTR isrEcho1() { handleEchoEdgeISR(1); }
void IRAM_ATTR isrEcho2() { handleEchoEdgeISR(2); }
void IRAM_ATTR isrEcho3() { handleEchoEdgeISR(3); }

void attachUltrasonicEchoInterrupts() {
    typedef void (*IsrFn)();
    const IsrFn fns[4] = {isrEcho0, isrEcho1, isrEcho2, isrEcho3};
    const int n = min(ACTIVE_ULTRASONIC_COUNT, 4);
    for (int i = 0; i < n; i++) {
        attachInterrupt(digitalPinToInterrupt(PIN_ECHO[i]), fns[i], CHANGE);
    }
}

void readSingleUltrasonicOnce(int idx, float tempC, uint8_t &outStatus, float &outCm) {
    outStatus = ULTRA_OUT_OF_RANGE;
    outCm = 200.0f;
    if (idx < 0 || idx >= min(ACTIVE_ULTRASONIC_COUNT, 4)) return;

    const uint8_t trigPin = PIN_TRIG[idx];
    const uint8_t echoPin = PIN_ECHO[idx];

    // 1. Cho toi da 45ms de rieng chan ECHO[idx] ha LOW (xong duoi xung timeout ~38ms tu luot truoc neu co)
    const int64_t waitLowStart = esp_timer_get_time();
    while ((esp_timer_get_time() - waitLowStart) < 45000LL) {
        if (((REG_READ(GPIO_IN_REG) >> echoPin) & 1U) == 0U) break;
        serviceBarrierServo();
        yield();
    }
    if (((REG_READ(GPIO_IN_REG) >> echoPin) & 1U) != 0U) {
        outStatus = ULTRA_HW_FAULT; // ECHO ket cung o HIGH > 45ms -> chap/hong chan ECHO nay
        return;
    }

    // 2. Kich hoat ngat cung IRAM_ATTR cho dung kenh idx, phat DUNG 1 xung TRIG 10us tren PIN_TRIG[idx]
    portENTER_CRITICAL(&ultraIsrMux);
    ultraIsrRose = false;
    ultraIsrFell = false;
    ultraIsrRiseUs = 0;
    ultraIsrFallUs = 0;
    ultraIsrActiveIdx = (int8_t)idx;
    portEXIT_CRITICAL(&ultraIsrMux);

    digitalWrite(trigPin, LOW);
    delayMicroseconds(2);
    digitalWrite(trigPin, HIGH);
    delayMicroseconds(10);
    digitalWrite(trigPin, LOW);

    // 3. Cho ngat cung bat canh len & canh xuong trong cua so ECHO_WINDOW_US (18ms):
    //    - Khong bi sai so do Wi-Fi/ESP-NOW/FreeRTOS vi moc thoi gian duoc chot bang IRAM_ATTR (< 1us!)
    //    - Khong len HIGH sau 3.5ms -> CHAC CHAN dut day / mat nguon 5V / sai chan TRIG (ULTRA_HW_FAULT)
    const int64_t scanStart = esp_timer_get_time();
    int64_t lastSvcUs = scanStart;
    while (true) {
        if (ultraIsrFell) break;
        const int64_t nowUs = esp_timer_get_time();
        const int64_t elapsed = nowUs - scanStart;
        if (!ultraIsrRose && elapsed >= 3500LL) break;
        if (elapsed >= (int64_t)ECHO_WINDOW_US) break;
        if ((nowUs - lastSvcUs) >= 2000LL) {
            serviceBarrierServo();
            lastSvcUs = nowUs;
        }
    }

    bool rose = false;
    bool fell = false;
    int64_t riseUs = 0;
    int64_t fallUs = 0;
    portENTER_CRITICAL(&ultraIsrMux);
    ultraIsrActiveIdx = -1;
    rose = ultraIsrRose;
    fell = ultraIsrFell;
    riseUs = ultraIsrRiseUs;
    fallUs = ultraIsrFallUs;
    portEXIT_CRITICAL(&ultraIsrMux);

    // 4. Quy doi thoi gian -> khoang cach co bu van toc am thanh theo nhiet do thuc DS18B20:
    //    v(T) = 331.3 + 0.606 * T (m/s) => d(cm) = dur(us) * v(T) * 0.0001 / 2.0
    if (!rose) {
        outStatus = ULTRA_HW_FAULT;
        outCm = 200.0f;
    } else if (!fell || fallUs <= riseUs) {
        outStatus = ULTRA_OUT_OF_RANGE;
        outCm = 200.0f;
    } else {
        const float tUse = (tempC >= 5.0f && tempC <= 60.0f) ? tempC : 25.0f;
        const float speedCmPerUs = (331.3f + 0.606f * tUse) * 0.0001f;
        const float d = (float)(fallUs - riseUs) * speedCmPerUs * 0.5f;
        if (d < 1.0f) {
            outStatus = ULTRA_HW_FAULT;
            outCm = 200.0f;
        } else if (d > 200.0f) {
            outStatus = ULTRA_OUT_OF_RANGE;
            outCm = 200.0f;
        } else {
            outStatus = ULTRA_OK_DIST;
            outCm = d;
        }
    }
}

// Bo loc 4 tang (3 xung xen ke A01->A03->A02->A04 bang ngat cung IRAM_ATTR + bu nhiet do DS18B20
// + Median-3/Inlier + Kalman 1D + chot nhanh 0.1cm + phan biet OOR vs HW_FAULT)!
void measureAllUltrasonicFiltered3Stage(uint8_t outStatus[4], float outCm[4]) {
    const int n = min(ACTIVE_ULTRASONIC_COUNT, 4);
    static const uint8_t kScanOrder[4] = {0, 2, 1, 3}; // Ban xen ke cach xa nhau (A01->A03->A02->A04) khu tuyet doi doi am!
    float samples[4][ULTRASONIC_BURST_SAMPLES] = {};
    size_t validCount[4] = {0, 0, 0, 0};
    bool sawAnyAlive[4] = {false, false, false, false};

    for (size_t s = 0; s < ULTRASONIC_BURST_SAMPLES; ++s) {
        for (int ord = 0; ord < 4; ++ord) {
            const int i = (int)kScanOrder[ord];
            if (i >= n) continue;

            const unsigned long pingStartMs = millis();
            const float slotTempC = slotLiveTempOk[i] ? slotLiveTempC[i] : 25.0f;
            uint8_t pingSt = ULTRA_OUT_OF_RANGE;
            float pingCm = 200.0f;
            readSingleUltrasonicOnce(i, slotTempC, pingSt, pingCm);

            if (pingSt == ULTRA_OK_DIST) {
                sawAnyAlive[i] = true;
                samples[i][validCount[i]++] = pingCm;
            } else if (pingSt == ULTRA_OUT_OF_RANGE) {
                sawAnyAlive[i] = true;
            }

            // Dam bao khoang lang am thanh >= ULTRASONIC_INTER_PING_MS (28ms) truoc khi ban cam bien ke tiep
            const unsigned long elapsedMs = millis() - pingStartMs;
            if (elapsedMs < ULTRASONIC_INTER_PING_MS) {
                waitWhileServicing(ULTRASONIC_INTER_PING_MS - elapsedMs);
            } else {
                serviceBarrierServo();
            }
        }
    }

    for (int i = 0; i < 4; i++) {
        if (i >= n) {
            outStatus[i] = ULTRA_OUT_OF_RANGE;
            outCm[i] = 200.0f;
            continue;
        }
        const size_t cnt = validCount[i];
        bool burstConsistent = false;
        float burstEstimateCm = 200.0f;
        if (cnt >= 2) {
            // Tang 1: Sap xep + Median-3 + loai ngoai lai (> 2.5cm quanh median) -> Trung binh inlier
            for (size_t a = 1; a < cnt; ++a) {
                const float key = samples[i][a];
                size_t b = a;
                while (b > 0 && samples[i][b - 1] > key) {
                    samples[i][b] = samples[i][b - 1];
                    --b;
                }
                samples[i][b] = key;
            }
            const float medianCm = (cnt % 2 == 1)
                ? samples[i][cnt / 2]
                : 0.5f * (samples[i][cnt / 2 - 1] + samples[i][cnt / 2]);

            float inlierSum = 0.0f;
            size_t inlierCnt = 0;
            for (size_t k = 0; k < cnt; ++k) {
                if (fabsf(samples[i][k] - medianCm) <= ULTRASONIC_INLIER_TOL_CM) {
                    inlierSum += samples[i][k];
                    ++inlierCnt;
                }
            }
            if (inlierCnt >= 2) {
                burstConsistent = true;
                burstEstimateCm = inlierSum / (float)inlierCnt;
                ultraLastRawCm[i] = burstEstimateCm;
            }
        }

        if (burstConsistent) {
            // Tang 2 & 3: Innovation Gating (chong nhay gia 1 chu ky, chot nhanh so thuc o chu ky 2) + Kalman 1D + 0.1cm!
            ultraMissCount[i] = 0;
            const bool inServoGrace = servoActive || (servoLastActiveMs > 0 && (millis() - servoLastActiveMs) < 900UL);
            if (!ultraHasState[i]) {
                ultraKfX[i] = burstEstimateCm;
                ultraKfP[i] = 0.65f;
                ultraJumpStreak[i] = 0;
                ultraDisplayCm[i] = roundf(burstEstimateCm * 10.0f) / 10.0f;
                ultraHasState[i] = true;
            } else if (!inServoGrace) {
                const float innov = burstEstimateCm - ultraKfX[i];
                const float absInnov = fabsf(innov);
                float measR = KF_ULTRA_R;
                bool confirmedStep = false;

                if (absInnov > KF_ULTRA_JUMP_GATE_CM) {
                    // Nhay dot ngot > 6.0cm: bo qua xung nhieu 1 chu ky; neu 2 chu ky lien tiep dong thuan <= 3.0cm -> CHOT THANG SO THUC!
                    if (ultraJumpStreak[i] > 0 && fabsf(burstEstimateCm - ultraJumpCandCm[i]) <= KF_ULTRA_STEP_AGREE_CM) {
                        if (ultraJumpStreak[i] < 10) ultraJumpStreak[i]++;
                    } else {
                        ultraJumpCandCm[i] = burstEstimateCm;
                        ultraJumpStreak[i] = 1;
                    }
                    if (ultraJumpStreak[i] >= 2) {
                        confirmedStep = true;
                    } else {
                        measR = KF_ULTRA_SPIKE_R;
                    }
                } else {
                    ultraJumpStreak[i] = 0;
                }

                if (confirmedStep) {
                    // Chot thang ve khoang cach thuc vua xac nhan (het bi bo cham 4-5 giay!)
                    ultraKfX[i] = constrain(burstEstimateCm, 1.0f, 200.0f);
                    ultraKfP[i] = 0.65f;
                    ultraJumpStreak[i] = 0;
                    ultraDisplayCm[i] = roundf(ultraKfX[i] * 10.0f) / 10.0f;
                } else {
                    // Du bao & Cap nhat Kalman 1D: P = P + Q; K = P / (P + R); x = x + K*(z - x); P = (1 - K)*P
                    ultraKfP[i] += KF_ULTRA_Q;
                    const float K = ultraKfP[i] / (ultraKfP[i] + measR);
                    const float deltaX = constrain(K * innov, -KF_ULTRA_MAX_STEADY_STEP_CM, KF_ULTRA_MAX_STEADY_STEP_CM);
                    ultraKfX[i] = constrain(ultraKfX[i] + deltaX, 1.0f, 200.0f);
                    ultraKfP[i] = max(0.05f, (1.0f - K) * ultraKfP[i]);

                    // Tang 4: Deadband min 2 vung (0.20cm <= 16cm; 0.40cm > 16cm) + hien thi chuan 0.1cm
                    const float activeDeadband = (ultraKfX[i] <= ULTRASONIC_NEAR_ZONE_CM)
                        ? ULTRASONIC_NEAR_DEADBAND_CM
                        : ULTRASONIC_FAR_DEADBAND_CM;
                    if (fabsf(ultraKfX[i] - ultraDisplayCm[i]) >= activeDeadband) {
                        ultraDisplayCm[i] = roundf(ultraKfX[i] * 10.0f) / 10.0f;
                    }
                }
            }
            outStatus[i] = ULTRA_OK_DIST;
            outCm[i] = ultraDisplayCm[i];
        } else if (sawAnyAlive[i]) {
            // Cam bien van phat ECHO binh thuong (SONG 100%) nhung dang nhin ra khoang trong >200cm
            if (ultraHasState[i] && ++ultraMissCount[i] < ULTRASONIC_MISS_TOLERANCE) {
                outStatus[i] = ULTRA_OK_DIST;
                outCm[i] = ultraDisplayCm[i];
            } else {
                ultraHasState[i] = false;
                ultraMissCount[i] = 0;
                ultraJumpStreak[i] = 0;
                ultraLastRawCm[i] = 200.0f;
                outStatus[i] = ULTRA_OUT_OF_RANGE;
                outCm[i] = 200.0f;
            }
        } else {
            // Khong thay canh len ECHO nao trong ca 3 xung -> dut day / mat nguon 5V / sai chan TRIG / ket HIGH!
            ultraHasState[i] = false;
            ultraMissCount[i] = 0;
            ultraJumpStreak[i] = 0;
            ultraLastRawCm[i] = 200.0f;
            outStatus[i] = ULTRA_HW_FAULT;
            outCm[i] = 200.0f;
        }
    }
}

// ==================== 13. CHU KY QUET HE THONG ====================
void runSystemCycle() {
    const unsigned long cycleNow = millis();

    // 1. DOC 4 SIEU AM HC-SR04 QUA BO LOC 3 TANG (5x BURST + MEDIAN-5 + ADAPTIVE EMA + DEADBAND 0.8cm)
    anyCarParked = false;
    parkedCount = 0;

    uint8_t ultraStatuses[4] = {ULTRA_OUT_OF_RANGE, ULTRA_OUT_OF_RANGE, ULTRA_OUT_OF_RANGE, ULTRA_OUT_OF_RANGE};
    float ultraFilteredCm[4] = {200.0f, 200.0f, 200.0f, 200.0f};
    measureAllUltrasonicFiltered3Stage(ultraStatuses, ultraFilteredCm);

    for (int i = 0; i < 4; i++) {
        if (i < ACTIVE_ULTRASONIC_COUNT) {
            float curCm = ultraFilteredCm[i];
            uint8_t uSt = ultraStatuses[i];
            if (uSt == ULTRA_OK_DIST) {
                ultraNoEchoStreak[i] = 0;
                slotUltraFault[i] = false;
                slotUltraOutOfRange[i] = false;
            } else if (uSt == ULTRA_OUT_OF_RANGE) {
                // Cam bien SONG 100% nhung khong co vat trong pham vi 200cm -> O TRONG, KHONG BAO LOI!
                ultraNoEchoStreak[i] = 0;
                slotUltraFault[i] = false;
                slotUltraOutOfRange[i] = true;
                curCm = 200.0f;
            } else {
                // ULTRA_HW_FAULT: ECHO khong len HIGH ca 5 xung trong burst (dut day/mat 5V) hoac ket HIGH
                // Bo qua sut ap 5V tuc thoi trong 1.2s luc Servo D13 dang keo dong de khong nhay bao gia LOI HW SA!
                const bool inServoPowerGrace = servoActive || (servoLastActiveMs > 0 && (cycleNow - servoLastActiveMs) < 1200UL);
                if (inServoPowerGrace) {
                    curCm = distances[i];
                } else {
                    slotUltraOutOfRange[i] = false;
                    if (ultraNoEchoStreak[i] < 255) ultraNoEchoStreak[i]++;
                    if (ultraNoEchoStreak[i] >= 3) slotUltraFault[i] = true;
                }
            }
            distances[i] = curCm;

            const bool dualCamAgree = (camLinkOnline && !camOccluded && hasCamOccupiedField && camOccupied[i]);
            const uint32_t activeConfirmMs = dualCamAgree ? PARK_FAST_DUAL_CONFIRM_MS : PARK_CONFIRM_MS;

            if (!isOccupied[i]) {
                if (distances[i] <= DIST_PARKED_LIMIT) {
                    parkDropStartMs[i] = 0;
                    if (parkHoldStartMs[i] == 0) parkHoldStartMs[i] = cycleNow;
                    unsigned long heldMs = cycleNow - parkHoldStartMs[i];
                    parkConfirmSec[i] = (uint16_t)min(activeConfirmMs / 1000UL, heldMs / 1000UL);
                    if (heldMs >= activeConfirmMs) {
                        isOccupied[i] = true;
                        emptyHoldStartMs[i] = 0;
                        parkConfirmSec[i] = (uint16_t)(activeConfirmMs / 1000UL);
                        Serial.printf("\n>> [%s]: O %s da dung <= %.1fcm du %lus -> XAC NHAN CO XE!\n",
                                      dualCamAgree ? "DUAL-CONFIRM" : "HC-SR04",
                                      SLOT_IDS[i],
                                      (double)DIST_PARKED_LIMIT,
                                      (unsigned long)(activeConfirmMs / 1000UL));
                    }
                } else if (parkHoldStartMs[i] > 0 && distances[i] < DIST_EMPTY_LIMIT) {
                    if (parkDropStartMs[i] == 0) parkDropStartMs[i] = cycleNow;
                    if ((cycleNow - parkDropStartMs[i]) >= 1800UL) {
                        parkHoldStartMs[i] = 0;
                        parkDropStartMs[i] = 0;
                        parkConfirmSec[i] = 0;
                    }
                } else {
                    parkHoldStartMs[i] = 0;
                    parkDropStartMs[i] = 0;
                    parkConfirmSec[i] = 0;
                }
            } else {
                parkConfirmSec[i] = (uint16_t)(activeConfirmMs / 1000UL);
                const bool dualCamEmpty = (camLinkOnline && !camOccluded && hasCamOccupiedField && !camOccupied[i]);
                // Xe roi o khi:
                //   (a) Sieu am doc >= DIST_EMPTY_LIMIT (12.0cm) hoac OOR (>200cm) — hoat dong doc lap khong can Camera, HOAC
                //   (b) Camera AI xac nhan o TRONG (!camOccupied) VA sieu am da vuot nguong do xe (> 10.0cm) — dong thuan kep!
                const bool emptyCandidate =
                    slotUltraOutOfRange[i] ||
                    (distances[i] >= DIST_EMPTY_LIMIT) ||
                    (dualCamEmpty && distances[i] > DIST_PARKED_LIMIT);
                const uint32_t activeEmptyConfirmMs = dualCamEmpty ? EMPTY_FAST_DUAL_CONFIRM_MS : EMPTY_CONFIRM_MS;
                if (emptyCandidate) {
                    if (emptyHoldStartMs[i] == 0) emptyHoldStartMs[i] = cycleNow;
                    if ((cycleNow - emptyHoldStartMs[i]) >= activeEmptyConfirmMs) {
                        isOccupied[i] = false;
                        parkHoldStartMs[i] = 0;
                        emptyHoldStartMs[i] = 0;
                        parkConfirmSec[i] = 0;
                        slotChargeAllowed[i] = true;
                        slotApprovedForCharge[i] = false;
                        slotTempFault[i] = false;
                        tempBadStreak[i] = 0;
                        Serial.printf("\n>> [%s]: O %s da roi o (%.1fcm) -> XAC NHAN TRONG!\n",
                                      dualCamEmpty ? "DUAL-EMPTY" : "HC-SR04",
                                      SLOT_IDS[i],
                                      (double)distances[i]);
                    }
                } else {
                    emptyHoldStartMs[i] = 0;
                }
            }

            #if ENABLE_LAN_EDGE_SYNC
                handleLanUdpPackets();
            #endif
            #if ENABLE_EMQX_MQTT
                if (mqtt.connected()) mqtt.loop();
            #endif
            serviceBarrierServo();
            serviceFanKickstart();
        } else {
            // O chua lap HC-SR04 vat ly (vd: A04 khi ACTIVE_ULTRASONIC_COUNT=3) -> dung Camera AI
            if (camLinkOnline && !camOccluded && hasCamOccupiedField) {
                bool prevOcc = isOccupied[i];
                isOccupied[i] = camOccupied[i];
                distances[i] = isOccupied[i] ? 3.0f : 200.0f;
                parkConfirmSec[i] = isOccupied[i] ? (uint16_t)(PARK_CONFIRM_MS / 1000UL) : 0;
                if (prevOcc && !isOccupied[i]) {
                    slotChargeAllowed[i] = true;
                    slotApprovedForCharge[i] = false;
                    slotTempFault[i] = false;
                    tempBadStreak[i] = 0;
                }
            } else if (!camLinkOnline) {
                distances[i] = 200.0f;
                isOccupied[i] = false;
                parkConfirmSec[i] = 0;
            }
        }

        if (isOccupied[i]) {
            anyCarParked = true;
            parkedCount++;
        }
    }

    // 2. DOC NHIET DO & RoR (DS18B20 NON-BLOCKING)
    unsigned long now = millis();

    if (camLinkOnline && (now - lastCamSyncMs > 12000UL)) {
        camLinkOnline = false;
        camOccluded = false;
        camPcccAlarm = false;
        hasCamOccupiedField = false;
        for (int i = 0; i < 4; i++) {
            camOccupied[i] = false;
            camCableConnected[i] = false;
            camAligned[i] = true;
            camAlignCode[i] = 0;
            camCableCode[i] = 0;
        }
    }
    #if ENABLE_LAN_EDGE_SYNC
    if (camEdgePort > 0 && (now - lastCamEdgeRxMs > EDGE_PEER_TIMEOUT_MS)) {
        camEdgePort = 0;
        if (lastHubLanPort == 0) lastEdgePeerRole = "none";
    }
    if (lastHubLanPort > 0 && (now - lastHubLanRxMs > EDGE_PEER_TIMEOUT_MS)) {
        lastHubLanPort = 0;
    }
    #endif

    evaluateSlotApprovals();

    // Quet lien tuc ca 4 cam bien DS18B20 (non-blocking) de luon xac thuc nhiet do & bao loi tuc thi cho Camera Vision/Web
    bool needSafetyPoll[4] = {false, false, false, false};
    for (int i = 0; i < 4; i++) {
        needSafetyPoll[i] = slotApprovedForCharge[i] || isOccupied[i] || isEmergency || p0SafetyLatched || slotTempFault[i];
        if (!needSafetyPoll[i]) {
            tempProbeActive[i] = false;
            tempRates[i] = 0.0f;
            wasProbeActive[i] = false;
            rorSpikeStreak[i] = 0;
        }
    }

    if (!tempConversionPending) {
        tempSensors.requestTemperatures();
        tempConversionStartMs = millis();
        tempConversionPending = true;
    } else if ((millis() - tempConversionStartMs) >= DS18B20_CONV_MS) {
        const int busDevCount = tempSensors.getDeviceCount();
        anyTempProbeActive = false;
        maxTempC = -50.0f;
        for (int i = 0; i < 4; i++) {
            float t = DEVICE_DISCONNECTED_C;
            if (sensorMapped[i]) {
                t = tempSensors.getTempC(slotAddresses[i]);
            } else if (slotToIndex[i] >= 0 && slotToIndex[i] < busDevCount) {
                bool indexClaimed = false;
                for (int j = 0; j < 4; j++) {
                    if (j != i && sensorMapped[j] && slotToIndex[j] == slotToIndex[i]) {
                        indexClaimed = true;
                        break;
                    }
                }
                if (!indexClaimed) {
                    t = tempSensors.getTempCByIndex(slotToIndex[i]);
                }
            }

            if (t >= 125.0f && t <= 128.0f) {
                t = 125.0f;
            }
            const bool is85PowerOnGlitch = (t == 85.0f && (!wasProbeActive[i] || prevTemps[i] < 60.0f));
            if (t > -50.0f && t <= 125.0f && !is85PowerOnGlitch) {
                tempBadStreak[i] = 0;
                slotLiveTempC[i] = t;
                slotLiveTempOk[i] = true;
                if (slotTempFault[i]) {
                    if (tempGoodStreak[i] < 255) tempGoodStreak[i]++;
                    if (tempGoodStreak[i] >= 2) {
                        slotTempFault[i] = false;
                        tempGoodStreak[i] = 0;
                    }
                }
                const bool activeNow = !slotTempFault[i] && (slotApprovedForCharge[i] || isOccupied[i] || isEmergency || p0SafetyLatched);
                tempProbeActive[i] = activeNow;
                if (activeNow) {
                    float dt = (lastSlotTempMs[i] > 0) ? ((float)(now - lastSlotTempMs[i]) / 1000.0f) : 1.0f;
                    if (dt < 0.5f) dt = 0.5f;
                    lastSlotTempMs[i] = now;
                    if (!wasProbeActive[i]) {
                        temperatures[i] = t;
                        prevTemps[i] = t;
                        tempRates[i] = 0.0f;
                        rorSpikeStreak[i] = 0;
                        wasProbeActive[i] = true;
                    } else {
                        prevTemps[i] = temperatures[i];
                        temperatures[i] = t;
                        tempRates[i] = (temperatures[i] - prevTemps[i]) / dt;
                        if (tempRates[i] >= ROR_LIMIT && temperatures[i] >= 35.0f) {
                            if (rorSpikeStreak[i] < 255) rorSpikeStreak[i]++;
                        } else {
                            rorSpikeStreak[i] = 0;
                        }
                    }
                    anyTempProbeActive = true;
                    if (temperatures[i] > maxTempC) maxTempC = temperatures[i];
                } else {
                    temperatures[i] = t;
                }
            } else {
                tempGoodStreak[i] = 0;
                if (tempBadStreak[i] < 255) tempBadStreak[i]++;
                if (tempBadStreak[i] >= 3) {
                    slotLiveTempOk[i] = false;
                    if (needSafetyPoll[i]) {
                        slotTempFault[i] = true;
                        slotApprovedForCharge[i] = false;
                    }
                    tempProbeActive[i] = false;
                    wasProbeActive[i] = false;
                    tempRates[i] = 0.0f;
                    rorSpikeStreak[i] = 0;
                } else if ((slotApprovedForCharge[i] || isOccupied[i] || isEmergency || p0SafetyLatched) && wasProbeActive[i]) {
                    tempProbeActive[i] = true;
                    anyTempProbeActive = true;
                    if (temperatures[i] > maxTempC) maxTempC = temperatures[i];
                } else {
                    tempProbeActive[i] = false;
                }
            }
        }

        tempSensors.requestTemperatures();
        tempConversionStartMs = millis();
        tempConversionPending = true;
    } else {
        anyTempProbeActive = false;
        maxTempC = -50.0f;
        for (int i = 0; i < 4; i++) {
            if ((slotApprovedForCharge[i] || isOccupied[i] || isEmergency || p0SafetyLatched) && wasProbeActive[i] && !slotTempFault[i]) {
                tempProbeActive[i] = true;
                anyTempProbeActive = true;
                if (temperatures[i] > maxTempC) maxTempC = temperatures[i];
            } else {
                tempProbeActive[i] = false;
            }
        }
    }

    // 3. DOC GAS MQ-135 (TRUNG BINH 4 MAU, QUA CHIA AP 10k / (10k + 5.1k) -> 0..GAS_ADC_MAX)
    gasValue = readGasAdcAveraged();
    gasPct   = constrain((gasValue * 100) / GAS_ADC_MAX, 0, 100);

    // 4. DANH GIA AN TOAN PCCC (them GAS_HOLD_MS=1.5s tu BenchParking.ino chong nhieu xung gia MQ-135)
    bool dangerOverheat = false;
    warmOverheat = false;

    for (int i = 0; i < 4; i++) {
        if (!tempProbeActive[i]) continue;
        if (temperatures[i] >= TEMP_DANGER_LIMIT || rorSpikeStreak[i] >= 2) {
            dangerOverheat = true;
        }
        if (temperatures[i] >= TEMP_WARN_LIMIT) {
            warmOverheat = true;
        }
    }
    bool gasDangerSustained = false;
    if (gasValue >= GAS_FIRE_LIMIT) {
        if (gasHighSinceMs == 0) gasHighSinceMs = now;
        if ((now - gasHighSinceMs) >= GAS_HOLD_MS) {
            gasDangerSustained = true;
        }
    } else {
        gasHighSinceMs = 0;
    }
    sensorEmergency = (gasDangerSustained || dangerOverheat);
    if (sensorEmergency) {
        p0SafetyLatched = true;
        safeBelowSinceMs = 0;
    }
    updateResetSafetyTimer();

    // 5. THUC THI BO PHAN XU UU TIEN P0 -> P5 & CAP NHAT OLED
    applyOutputs();
    #if ENABLE_OLED_SH1106
        if (now - lastOledDrawMs >= 500UL) {
            lastOledDrawMs = now;
            renderOledStatus();
        }
    #endif

    if (currentFsmState != prevFsmState) {
        const String prevCopy = prevFsmState;
        prevFsmState = currentFsmState;
        publishStatusNow();
        #if ENABLE_SUPABASE_PUSH
        String reason = "[" + activePriorityLevel + "] " + activePriorityReason;
        pushSafetyEventToSupabase(prevCopy, currentFsmState, reason);
        #endif
    }

    // 6. IN BANG GIAM SAT TAI SERIAL MONITOR (gioi han 1 giay/lan tranh spam 4Hz)
    if (now - lastSerialLogMs >= 1000UL) {
        lastSerialLogMs = now;
        Serial.println("\n----------------- [ESP32 BOARD] BANG GIAM SAT -----------------");
        for (int i = 0; i < 4; i++) {
            const uint32_t targetSec = (camLinkOnline && !camOccluded && hasCamOccupiedField && camOccupied[i])
                ? (PARK_FAST_DUAL_CONFIRM_MS / 1000UL)
                : (PARK_CONFIRM_MS / 1000UL);
            String occLabel = isOccupied[i]
                ? String("[CO XE]")
                : (parkHoldStartMs[i] > 0
                    ? (String("[CHO ") + String(parkConfirmSec[i]) + "/" + String(targetSec) + "s]")
                    : String("[TRONG]"));
            String tempInfo = (slotTempFault[i] || !slotLiveTempOk[i])
                ? String("[LOI CAM BIEN]")
                : (tempProbeActive[i]
                    ? (String(temperatures[i], 1) + "°C (RoR: " + String(tempRates[i], 2) + ")")
                    : (String(slotLiveTempC[i], 1) + "°C [CHO]"));
            String distInfo = slotUltraFault[i]
                ? String("LOI HW SA")
                : (slotUltraOutOfRange[i]
                    ? String(">200cm OOR")
                    : (String(distances[i], 1) + "cm" + ((i < ACTIVE_ULTRASONIC_COUNT) ? "" : " CAM")));
            Serial.printf("O %d (%s): %-11s (%-9s) | T: %-18s | Den: %-3s %s\n",
                i + 1,
                SLOT_IDS[i],
                occLabel.c_str(),
                distInfo.c_str(),
                tempInfo.c_str(),
                (chargingPower[i] > 0) ? "BAT" : "TAT",
                (slotTempFault[i])          ? "-> [P1: KHOA O - LOI CAM BIEN NHIET!]" :
                (isSlotAlignBlocked(i))     ? "-> [P2: TU CHOI SAC - DO LECH/CHEO!]" :
                (isSlotOccludedBlocked(i))  ? "-> [P2: CHAN SAC MOI - CAMERA BI CHE!]" :
                (isSlotWaitingCamera(i))    ? "-> [P2: CHO DONG THUAN CAMERA AI]" :
                (chargingPower[i] > 0)      ? "-> [DANG SAC - Den LED ON qua Relay D22]" : "-> [TAT DEN SAC]");
        }

        Serial.printf(">> UU TIEN: [%s] %s\n",
            activePriorityLevel.c_str(),
            activePriorityReason.c_str());

        Serial.printf(">> TONG XE DANG DO: %d/4 xe | RELAY D22: %s\n",
            parkedCount,
            isEmergency ? "!!! CAT KHAN CAP PCCC !!!" :
            (relayCurrentlyClosed ? "DONG COM-NO (CAP NGUON NHANH LED SAC)" : "NGAT (Standby Zero-Power)"));

        Serial.printf(">> MQ-135 (D34): %d/%d (%d%%) %s | QUAT MOS (D4): %d%%\n",
            gasValue, GAS_ADC_MAX, gasPct,
            (gasValue >= GAS_FIRE_LIMIT) ? "[BAO DONG CHAY!]" : "[Sach]",
            effectiveFanPct);

        #if ENABLE_LAN_EDGE_SYNC
        const char* edgeLabel = (camEdgePort > 0 && (millis() - lastCamEdgeRxMs) <= EDGE_PEER_TIMEOUT_MS)
            ? "DIRECT-CAM-UDP" : "SCANNING-LAN";
        #else
        const char* edgeLabel = "OFF";
        #endif
        #if ENABLE_EMQX_MQTT
        const char* webLinkLabel = mqtt.connected() ? "EMQX:ONLINE" : "EMQX:OFFLINE";
        #else
        const bool masterAliveNow = espNowPeerPaired && ((millis() - lastEspNowPeerRxMs) <= ESPNOW_PEER_TIMEOUT_MS);
        const char* webLinkLabel = masterAliveNow ? (espNowMasterMqttOk ? "MASTER8266:WEB-OK" : "MASTER8266:LINK-OK") : "MASTER8266:CHO";
        #endif
        Serial.printf(">> BARIE (D13): %s (%u us, %s) | %s | CAM: %s | EDGE: %s\n",
            isEmergency ? "[MO THOAT HIEM - KHOA AN TOAN CHAY]" :
            (manualBarrierOpen ? "[DANG MO]" : "[DANG DONG]"),
            (unsigned)servoCurrentUs,
            servoActive ? "PWM-ON" : "NHA-PWM",
            webLinkLabel,
            camLinkOnline ? (camOccluded ? "FUSION (BI CHE - FAIL-SAFE)" : "FUSION") : "DOC LAP 24/7",
            edgeLabel);
        Serial.println("---------------------------------------------------------------");
    }
}

// ==================== 14. SETUP & LOOP ====================
void setup() {
    Serial.begin(115200);
    delay(400);
    Serial.println("\n=======================================================");
    Serial.println("  SEPCS [ESP32 REAL BOARD] — EMQX + SUPABASE (P0->P5)");
    Serial.println("=======================================================");

    // Dat trang thai tat truoc pinMode de tranh coi (Active-LOW) keu thoang qua luc bat nguon
    digitalWrite(PIN_BUZZER, BUZZER_IDLE_LEVEL);
    pinMode(PIN_BUZZER, OUTPUT);
    setBuzzerOutput(false);

    digitalWrite(PIN_MASTER_RELAY, RELAY_TRIPPED);
    pinMode(PIN_MASTER_RELAY, OUTPUT);

    for (int i = 0; i < 4; i++) {
        pinMode(PIN_TRIG[i], OUTPUT);
        digitalWrite(PIN_TRIG[i], LOW);
        pinMode(PIN_ECHO[i], (i < ACTIVE_ULTRASONIC_COUNT) ? INPUT : INPUT_PULLDOWN);
    }
    attachUltrasonicEchoInterrupts();

    // Khoi tao Servo D13 (Kenh 0, 50Hz 16-bit) va Quat D4 (Kenh 4, 5kHz 8-bit) tren 2 timer LEDC doc lap
    pinMode(PIN_SERVO_BARRIER, OUTPUT);
    digitalWrite(PIN_SERVO_BARRIER, LOW);
    commandBarrierServoUs(SERVO_CLOSED_US, true);

    #if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
        ledcAttachChannel(PIN_FAN_PWM, FAN_PWM_FREQ_HZ, 8, FAN_LEDC_CHANNEL);
    #else
        ledcSetup(FAN_LEDC_CHANNEL, FAN_PWM_FREQ_HZ, 8);
        ledcAttachPin(PIN_FAN_PWM, FAN_LEDC_CHANNEL);
    #endif
    writeRawFanDuty(0);

    for (int i = 0; i < 4; i++) {
        setChargerPower(i, 0);
    }

    analogReadResolution(12);
    pinMode(PIN_GAS_AOUT, INPUT);

    #if ENABLE_OLED_SH1106
        if (initOledDisplay()) {
            showOledBootSplash("Dang khoi tao cam bien", "4xHC-SR04 + 4xDS18B20");
        }
    #endif

    Serial.printf("[HW] Profile: ESP32_REAL_BOARD (TRIG={D%d,D%d,D%d,D%d} SEQ+ISR, HC-SR04=%d/4, RELAY=D%d, BUZZER=D%d Active-LOW, MOS=D%d)\n",
        PIN_TRIG[0], PIN_TRIG[1], PIN_TRIG[2], PIN_TRIG[3],
        ACTIVE_ULTRASONIC_COUNT, PIN_MASTER_RELAY, PIN_BUZZER, PIN_FAN_PWM);

    // Quet & anh xa 4 cam bien DS18B20 thuc te (ho tro SLOT_ROM_OVERRIDE + tu dong gan 1-1 khong trung lap)
    tempSensors.begin();
    int devCount = tempSensors.getDeviceCount();
    Serial.printf("[DS18B20] Phat hien %d cam bien tren bus D%d.\n", devCount, PIN_ONEWIRE_DATA);
    DeviceAddress discoveredAddrs[8];
    int discoveredIdx[8];
    bool discoveredUsed[8] = {false, false, false, false, false, false, false, false};
    int validFound = 0;
    for (int idx = 0; idx < devCount && validFound < 8; idx++) {
        DeviceAddress addr;
        if (tempSensors.getAddress(addr, idx)) {
            memcpy(discoveredAddrs[validFound], addr, 8);
            discoveredIdx[validFound] = idx;
            Serial.printf("  #%d ROM={0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X, 0x%02X}\n",
                idx, addr[0], addr[1], addr[2], addr[3], addr[4], addr[5], addr[6], addr[7]);
            validFound++;
        }
    }

    // Buoc 1: Khop cac ROM da khai bao trong SLOT_ROM_OVERRIDE (neu nguoi dung da dien)
    for (int s = 0; s < 4; s++) {
        if (isZeroRom(SLOT_ROM_OVERRIDE[s])) continue;
        for (int k = 0; k < validFound; k++) {
            if (!discoveredUsed[k] && romEquals(discoveredAddrs[k], SLOT_ROM_OVERRIDE[s])) {
                memcpy(slotAddresses[s], discoveredAddrs[k], 8);
                slotToIndex[s] = discoveredIdx[k];
                sensorMapped[s] = true;
                discoveredUsed[k] = true;
                break;
            }
        }
    }
    // Buoc 2: Tu dong gan 1-1 cac cam bien con lai vao cac o chua map
    for (int k = 0; k < validFound; k++) {
        if (discoveredUsed[k]) continue;
        for (int s = 0; s < 4; s++) {
            if (!sensorMapped[s]) {
                memcpy(slotAddresses[s], discoveredAddrs[k], 8);
                slotToIndex[s] = discoveredIdx[k];
                sensorMapped[s] = true;
                discoveredUsed[k] = true;
                break;
            }
        }
    }
    printMappedDs18b20Roms();

    tempSensors.setWaitForConversion(true);
    tempSensors.requestTemperatures();
    for (int i = 0; i < 4; i++) {
        float t = DEVICE_DISCONNECTED_C;
        if (sensorMapped[i]) t = tempSensors.getTempC(slotAddresses[i]);
        if (t > -50.0f && t < 125.0f && t != 85.0f) {
            temperatures[i] = t;
            prevTemps[i] = t;
            slotLiveTempC[i] = t;
            slotLiveTempOk[i] = true;
        }
    }
    tempSensors.setWaitForConversion(false);

    // Ket noi Wi-Fi (timeout 10s; PCCC cuc bo luon chay doc lap du mat Wi-Fi)
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false); // Giu radio Wi-Fi thuc lien tuc de bat tay UDP LAN voi Camera_Vision < 10ms
    if (strcmp(WIFI_SSID, "TEN_WIFI_CUA_BAN") == 0) {
        Serial.println("[WIFI] LUU Y: Chua doi WIFI_SSID/WIFI_PASS trong board.ino -> dang chay PCCC cuc bo!");
        #if ENABLE_OLED_SH1106
            showOledBootSplash("Chua nhap Wi-Fi!", "Chay PCCC cuc bo");
        #endif
    } else {
        #if ENABLE_OLED_SH1106
            showOledBootSplash("Quet Wi-Fi 2.4GHz...", WIFI_SSID);
        #endif
        // Quet nhanh 2.4GHz de chon ngay mang dang phat (#1 Nha -> #2  -> #3 )
        int nPre = WiFi.scanNetworks(false, false, false, 150);
        bool hasSlot[3] = {false, false, false};
        for (int i = 0; i < nPre; i++) {
            String s = WiFi.SSID(i);
            for (uint8_t k = 0; k < 3; k++) {
                const char* ps = nullptr;
                const char* pp = nullptr;
                if (getWifiProfile(k, ps, pp) && s == ps) hasSlot[k] = true;
            }
        }
        WiFi.scanDelete();

        // Xep thu tu thu ket noi: cac mang quet thay truoc, sau do den cac mang du phong con lai
        uint8_t tryOrder[3];
        uint8_t tryCount = 0;
        for (uint8_t k = 0; k < 3; k++) {
            const char* ps = nullptr; const char* pp = nullptr;
            if (hasSlot[k] && getWifiProfile(k, ps, pp)) tryOrder[tryCount++] = k;
        }
        if (tryCount == 0) {
            for (uint8_t k = 0; k < 3; k++) {
                const char* ps = nullptr; const char* pp = nullptr;
                if (getWifiProfile(k, ps, pp)) tryOrder[tryCount++] = k;
            }
        }

        for (uint8_t idx = 0; idx < tryCount && WiFi.status() != WL_CONNECTED; idx++) {
            activeWifiSlot = tryOrder[idx];
            const char* curSsid = nullptr;
            const char* curPass = nullptr;
            if (!getWifiProfile(activeWifiSlot, curSsid, curPass)) continue;
            #if ENABLE_OLED_SH1106
                showOledBootSplash(idx == 0 ? "Dang ket noi Wi-Fi..." : "Thu Wi-Fi du phong...", curSsid);
            #endif
            if (idx > 0) {
                WiFi.disconnect(false, false);
                delay(80);
            }
            if (strlen(curPass) > 0) WiFi.begin(curSsid, curPass);
            else                     WiFi.begin(curSsid);
            Serial.printf("%s[WIFI] Dang ket noi %s", idx == 0 ? "" : "\n", curSsid);
            unsigned long t0 = millis();
            while (WiFi.status() != WL_CONNECTED && millis() - t0 < 8000UL) {
                serviceBarrierServo();
                delay(20);
                if (((millis() - t0) % 260UL) < 20UL) Serial.print(".");
            }
        }
        if (WiFi.status() == WL_CONNECTED) {
            WiFi.setSleep(false);
            String ipStr = WiFi.localIP().toString();
            Serial.printf("\n[WIFI] Da ket noi '%s'! IP: %s\n", WiFi.SSID().c_str(), ipStr.c_str());
            #if ENABLE_OLED_SH1106
                String ipLine = "IP: " + ipStr;
                showOledBootSplash(ipLine.c_str(), WiFi.SSID().c_str());
                delay(1200);
            #endif
        } else {
            Serial.println("\n[WIFI] Chua vao duoc Wi-Fi — PCCC cuc bo van chay & se tu thu lai.");
            #if ENABLE_OLED_SH1106
                showOledBootSplash("Chua co Wi-Fi 2.4G", "PCCC cuc bo SAN SANG");
                delay(1000);
            #endif
        }
    }

    #if ENABLE_ESPNOW_DISPLAY
        initEspNowDisplayBridge();
    #endif

    #if ENABLE_EMQX_MQTT
        mqttNet.setInsecure();
        mqtt.setServer(MQTT_HOST, MQTT_PORT);
        mqtt.setBufferSize(2560);
        mqtt.setKeepAlive(30);
        mqtt.setSocketTimeout(5);
        mqtt.setCallback(onMqttMessage);
    #endif

    lastTempReadMs = millis();
    writeFanPwm(DEFAULT_FAN_PCT);
    Serial.println(">> ESP32 REAL BOARD SAN SANG HOAT DONG!");
    Serial.println("   Lenh Serial: O=Mo(680us), C=Dong(1200us), 1=950us, 2=1200us, 3=680us, 600..2400=Xung us, ROM=DS18B20, a/b/d/e=Test OLED");
}

void loop() {
    const unsigned long now = millis();

    handleSerialInput();
    serviceBarrierServo();
    serviceFanKickstart();

    #if ENABLE_LAN_EDGE_SYNC
        ensureLanUdpStarted();
        broadcastEspEdgeBeacon(false);
        handleLanUdpPackets();
    #endif

    #if ENABLE_ESPNOW_DISPLAY
        serviceEspNowDisplayBridge();
    #endif

    #if ENABLE_EMQX_MQTT
        ensureWifiAndMqtt();
        if (mqtt.connected()) {
            mqtt.loop();
        }
    #else
        ensureWifiConnected();
    #endif

    #if ENABLE_OLED_SH1106
        // Tu dong phat hien cam nong & kiem tra suc khoe I2C OLED moi 5s (non-blocking < 2ms)
        static unsigned long lastOledRetryMs = 0;
        if (now - lastOledRetryMs >= 5000UL) {
            lastOledRetryMs = now;
            if (!oledReady) {
                const uint8_t probeAddrs[2] = {0x3C, 0x3D};
                for (int i = 0; i < 2; i++) {
                    Wire.beginTransmission(probeAddrs[i]);
                    if (Wire.endTransmission() == 0) {
                        if (initOledDisplay()) renderOledStatus();
                        break;
                    }
                }
            } else {
                // Neu bi long day hoac sut ap tam thoi -> danh dau de chu ky sau tu khoi tao lai
                Wire.beginTransmission(oledI2cAddr);
                if (Wire.endTransmission() != 0) {
                    oledReady = false;
                    Serial.println("[OLED] Mat ACK I2C tam thoi -> se tu khoi phuc sau 5s...");
                }
            }
        }
    #endif

    if (now - lastCycleMs >= CYCLE_INTERVAL_MS) {
        lastCycleMs = now;
        runSystemCycle();
        // Event-Driven: neu co thay doi o/Relay/Barie/PCCC -> ban len Hub/EMQX ngay lap tuc (0ms cho nhip!)
        String curSig = computeEventSignature();
        if (curSig != lastEventSig) {
            lastMqttPubMs = now;
            publishStatusNow();
        }
    }

    #if ENABLE_EMQX_MQTT
        const unsigned long nowPub = millis();
        if (mqtt.connected() && nowPub - lastMqttPubMs >= MQTT_PUB_INTERVAL_MS) {
            lastMqttPubMs = nowPub;
            publishStatusNow();
        }
    #endif

    #if ENABLE_SUPABASE_PUSH
        if (!camLinkOnline && now - lastSupabaseMs >= SUPABASE_INTERVAL_MS) {
            lastSupabaseMs = now;
            pushTelemetryToSupabase();
        }
    #endif
}
