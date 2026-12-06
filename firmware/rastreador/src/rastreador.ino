#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <U8g2lib.h>
#include "secrets.h"

#define PIN_VEXT 21   
#define PIN_OLED_SDA 4
#define PIN_OLED_SCL 15
#define PIN_OLED_RST 16
#define PIN_LED 25   

U8G2_SSD1306_128X64_NONAME_F_SW_I2C oled(U8G2_R0, /*clock=*/PIN_OLED_SCL, /*data=*/PIN_OLED_SDA, /*reset=*/PIN_OLED_RST);

const unsigned long HISTORICO_MS = 5000; // intervalo do historico
const unsigned long COMANDOS_MS = 4000; // leitura de comandos
const unsigned long STATUS_MS = 15000; // sinal de vida
const unsigned long TOKEN_VALIDADE_MS = 50UL * 60UL * 1000UL; // renova o login a cada 50 min
const unsigned long PONTE_TIMEOUT_MS = 6000; // sem dados da ponte

WiFiClientSecure clienteTLS;
String idToken = "";
unsigned long tokenObtidoEm = 0;
unsigned long proximoLogin = 0;  

struct Leitura {
  bool novo = false;
  bool fix = false;
  double lat = 0, lng = 0;
  float vel = 0, rumo = 0;
  int sats = 0;
};
Leitura ultima;

String linhaSerial = "";
unsigned long intervaloMs = 2000; // alterado por comando
bool ledLigado = false; // alterado por comando
long long ultimoIdCmd = 0;
String ultimoCmdTexto = "nenhum";

unsigned long ultimoRecebido = 0;  
unsigned long ultimoEnvio = 0, ultimoHistorico = 0, ultimoComando = 0;
unsigned long ultimoStatus = 0, ultimoDesenho = 0, ultimaTentativaWifi = 0;
int enviosOk = 0, enviosErro = 0;
String estadoFirebase = "aguardando";

bool entrarNoFirebase() {
  if (millis() < proximoLogin) return false;
  proximoLogin = millis() + 20000;   // no maximo 1 tentativa a cada 20 s (evita bloqueio do Firebase)
  clienteTLS.stop();  // host diferente do banco: nao reaproveitar a conexao
  HTTPClient http;
  String url = String("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=") + FB_API_KEY;
  if (!http.begin(clienteTLS, url)) return false;
  http.setTimeout(10000);
  http.addHeader("Content-Type", "application/json");

  JsonDocument req;
  req["email"] = FB_EMAIL;
  req["password"] = FB_SENHA;
  req["returnSecureToken"] = true;
  String corpo;
  serializeJson(req, corpo);

  int codigo = http.POST(corpo);
  if (codigo != 200) {
    String erroLogin = http.getString();
    Serial.printf("# login no Firebase falhou: HTTP %d %s\n", codigo, erroLogin.c_str());
    http.end();
    clienteTLS.stop();
    return false;
  }
  JsonDocument resp;
  DeserializationError erro = deserializeJson(resp, http.getString());
  http.end();
  clienteTLS.stop();
  if (erro) return false;

  idToken = resp["idToken"].as<String>();
  tokenObtidoEm = millis();
  Serial.println("# login no Firebase ok");
  proximoLogin = 0;
  return idToken.length() > 0;
}

int dbRequest(const char* metodo, const String& caminho, const String& corpo, String* resposta) {
  if (WiFi.status() != WL_CONNECTED) return -1;
  if (idToken.length() == 0 || millis() - tokenObtidoEm > TOKEN_VALIDADE_MS) {
    if (!entrarNoFirebase()) return -2;
  }
  HTTPClient http;
  String url = String(FB_DB_URL) + caminho + ".json?auth=" + idToken;
  if (!http.begin(clienteTLS, url)) return -3;
  http.setReuse(true);
  http.setTimeout(8000);
  http.addHeader("Content-Type", "application/json");

  int codigo;
  if (strcmp(metodo, "GET") == 0) codigo = http.GET();
  else codigo = http.sendRequest(metodo, corpo);

  String corpoResp = (codigo > 0) ? http.getString() : String("");
  http.end();

  if (codigo < 200 || codigo >= 300) {
    Serial.printf("# %s %s -> HTTP %d %s\n", metodo, caminho.c_str(), codigo, corpoResp.c_str());
    clienteTLS.stop();  // descarta a conexao: a proxima requisicao comeca limpa
    // So pede novo login se o token realmente venceu ou esta invalido.
    if (codigo == 401 && (corpoResp.indexOf("expired") >= 0 || corpoResp.indexOf("parse") >= 0)) {
      idToken = "";
    }
  }
  if (resposta != nullptr) *resposta = corpoResp;
  return codigo;
}

void processarLinha(const String& linha) {
  if (!linha.startsWith("{")) return;
  JsonDocument doc;
  if (deserializeJson(doc, linha)) {
    Serial.println("# JSON invalido recebido da ponte");
    return;
  }
  ultima.fix = doc["fix"] | false;
  ultima.sats = doc["sats"] | 0;
  if (ultima.fix) {
    ultima.lat = doc["lat"] | 0.0;
    ultima.lng = doc["lng"] | 0.0;
    ultima.vel = doc["vel"] | 0.0f;
    ultima.rumo = doc["rumo"] | 0.0f;
  }
  ultima.novo = true;
  ultimoRecebido = millis();
}

void lerSerial() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n') {
      processarLinha(linhaSerial);
      linhaSerial = "";
    } else if (c != '\r') {
      if (linhaSerial.length() < 400) linhaSerial += c;
    }
  }
}

void enviarPosicao() {
  JsonDocument doc;
  doc["fix"] = ultima.fix;
  doc["sats"] = ultima.sats;
  if (ultima.fix) {
    doc["lat"] = ultima.lat;
    doc["lng"] = ultima.lng;
    doc["vel"] = ultima.vel;
    doc["rumo"] = ultima.rumo;
  }
  doc["ts"][".sv"] = "timestamp";  
  String corpo;
  serializeJson(doc, corpo);

  int codigo = dbRequest("PATCH", "/mamute/posicao", corpo, nullptr);
  if (codigo == 200) {
    enviosOk++;
    estadoFirebase = "ok";
  } else {
    enviosErro++;
    estadoFirebase = String("erro ") + codigo;
    Serial.printf("# envio da posicao falhou: %d\n", codigo);
  }
  ultima.novo = false;
  ultimoEnvio = millis();

  if (ultima.fix && millis() - ultimoHistorico >= HISTORICO_MS) {
    JsonDocument h;
    h["lat"] = ultima.lat;
    h["lng"] = ultima.lng;
    h["vel"] = ultima.vel;
    h["ts"][".sv"] = "timestamp";
    String corpoH;
    serializeJson(h, corpoH);
    dbRequest("POST", "/mamute/historico", corpoH, nullptr);
    ultimoHistorico = millis();
  }
}

void enviarStatus() {
  JsonDocument doc;
  doc["online"] = true;
  doc["rssi"] = WiFi.RSSI();
  doc["ip"] = WiFi.localIP().toString();
  doc["uptime_s"] = (long)(millis() / 1000);
  doc["ts"][".sv"] = "timestamp";
  String corpo;
  serializeJson(doc, corpo);
  dbRequest("PUT", "/mamute/status/rastreador", corpo, nullptr);
  ultimoStatus = millis();
}

void lerComandos() {
  ultimoComando = millis();
  String resp;
  int codigo = dbRequest("GET", "/mamute/comandos/rastreador", "", &resp);
  if (codigo != 200 || resp == "null") return;

  JsonDocument doc;
  if (deserializeJson(doc, resp)) return;
  long long id = doc["id_cmd"].as<long long>();
  if (id == 0 || id == ultimoIdCmd) return;  
  ultimoIdCmd = id;

  if (doc["intervalo_s"].is<int>()) {
    int s = constrain(doc["intervalo_s"].as<int>(), 1, 60);
    intervaloMs = (unsigned long)s * 1000UL;
  }
  if (doc["led"].is<bool>()) {
    ledLigado = doc["led"].as<bool>();
    digitalWrite(PIN_LED, ledLigado ? HIGH : LOW);
  }
  ultimoCmdTexto = String("int ") + (intervaloMs / 1000) + "s led " + (ledLigado ? "on" : "off");
  Serial.printf("# comando aplicado: %s\n", ultimoCmdTexto.c_str());
}

void desenhar() {
  char b[32];
  oled.clearBuffer();
  oled.setFont(u8g2_font_6x10_tf);

  snprintf(b, sizeof(b), "Rastreador %s", WiFi.status() == WL_CONNECTED ? "Wi-Fi ok" : "sem Wi-Fi");
  oled.drawStr(0, 9, b);

  bool ponteOk = ultimoRecebido > 0 && (millis() - ultimoRecebido) < PONTE_TIMEOUT_MS;
  if (!ponteOk) {
    oled.drawStr(0, 21, "Ponte: sem dados");
  } else if (!ultima.fix) {
    snprintf(b, sizeof(b), "GPS sem fixacao (%d)", ultima.sats);
    oled.drawStr(0, 21, b);
  } else {
    snprintf(b, sizeof(b), "GPS fixo, %d sat", ultima.sats);
    oled.drawStr(0, 21, b);
    snprintf(b, sizeof(b), "lat %.6f", ultima.lat);
    oled.drawStr(0, 32, b);
    snprintf(b, sizeof(b), "lng %.6f", ultima.lng);
    oled.drawStr(0, 43, b);
  }
  snprintf(b, sizeof(b), "Firebase: %s", estadoFirebase.c_str());
  oled.drawStr(0, 54, b);
  snprintf(b, sizeof(b), "%lus ok%d er%d", intervaloMs / 1000, enviosOk, enviosErro);
  oled.drawStr(0, 64, b);
  oled.sendBuffer();
}

void setup() {
  pinMode(PIN_VEXT, OUTPUT);
  digitalWrite(PIN_VEXT, LOW);
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, LOW);

  Serial.setRxBufferSize(1024);
  Serial.begin(115200);
  delay(100);
  Serial.printf("\n# banco: %s | usuario: %s\n", FB_DB_URL, FB_EMAIL);

  oled.begin();
  oled.clearBuffer();
  oled.setFont(u8g2_font_6x10_tf);
  oled.drawStr(0, 12, "Rastreador Mamute");
  oled.drawStr(0, 26, "Conectando Wi-Fi...");
  oled.sendBuffer();

  clienteTLS.setInsecure();  
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  ultimaTentativaWifi = millis();
  Serial.println("# rastreador iniciado");
}

void loop() {
  lerSerial();

  if (WiFi.status() != WL_CONNECTED) {
    if (millis() - ultimaTentativaWifi > 15000) {
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASS);
      ultimaTentativaWifi = millis();
    }
  } else {
    unsigned long agora = millis();
    if (ultima.novo && agora - ultimoEnvio >= intervaloMs) enviarPosicao();
    if (agora - ultimoComando >= COMANDOS_MS) lerComandos();
    if (agora - ultimoStatus >= STATUS_MS) enviarStatus();
  }

  if (millis() - ultimoDesenho >= 500) {
    desenhar();
    ultimoDesenho = millis();
  }
}