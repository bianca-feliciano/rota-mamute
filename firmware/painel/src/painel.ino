#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <U8g2lib.h>
#include "secrets.h"

#define PIN_VEXT      21
#define PIN_OLED_SDA   4
#define PIN_OLED_SCL  15
#define PIN_OLED_RST  16
#define PIN_LED       25

U8G2_SSD1306_128X64_NONAME_F_SW_I2C oled(U8G2_R0, /*clock=*/PIN_OLED_SCL, /*data=*/PIN_OLED_SDA, /*reset=*/PIN_OLED_RST);

const unsigned long POSICAO_MS = 2000;
const unsigned long COMANDOS_MS = 4000;
const unsigned long PONTO_MS = 60000; // reconsulta as coordenadas do ponto
const unsigned long STATUS_MS = 15000;
const unsigned long TOKEN_VALIDADE_MS = 50UL * 60UL * 1000UL;
const unsigned long SEM_SINAL_MS = 15000; // posicao sem mudar = sem sinal
const unsigned long MENSAGEM_MS = 15000; // tempo da mensagem na tela
const float VEL_MINIMA_KMH = 12.0; // usada no ETA se o onibus esta parado/lento

WiFiClientSecure clienteTLS;
String idToken = "";
unsigned long tokenObtidoEm = 0;
unsigned long proximoLogin = 0; // limita as tentativas de login

// onibus
bool busTemDados = false, busFix = false;
double busLat = 0, busLng = 0;
float busVel = 0;
long long busTs = 0;
unsigned long busMudouEm = 0;

// ponto de parada
String pontoId = "cantina";
String pontoNome = "Cantina central";
double pontoLat = -21.2293, pontoLng = -44.9752;   // valores padrao (aproximados)
bool pontoCarregado = false;
int raioM = 150;

// comandos
long long ultimoIdCmd = 0;
bool primeiraLeituraCmd = true;
String mensagem = "";
unsigned long mensagemAte = 0;

unsigned long ultimaPosicao = 0, ultimoComando = 0, ultimoPonto = 0;
unsigned long ultimoStatus = 0, ultimoDesenho = 0, ultimaTentativaWifi = 0;
String estadoFirebase = "aguardando";

bool entrarNoFirebase() {
  if (millis() < proximoLogin) return false;
  proximoLogin = millis() + 20000;   // no maximo 1 tentativa a cada 20 s (evita bloqueio do Firebase)
  clienteTLS.stop();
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

double distanciaM(double lat1, double lon1, double lat2, double lon2) {
  const double R = 6371000.0;
  double p1 = lat1 * DEG_TO_RAD, p2 = lat2 * DEG_TO_RAD;
  double dphi = (lat2 - lat1) * DEG_TO_RAD, dlam = (lon2 - lon1) * DEG_TO_RAD;
  double a = sin(dphi / 2) * sin(dphi / 2) + cos(p1) * cos(p2) * sin(dlam / 2) * sin(dlam / 2);
  return 2 * R * atan2(sqrt(a), sqrt(1 - a));
}

bool idValido(const String& s) {  // so letras minusculas, numeros, '-' e '_' (vai na URL)
  if (s.length() == 0 || s.length() > 30) return false;
  for (unsigned int i = 0; i < s.length(); i++) {
    char c = s[i];
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) return false;
  }
  return true;
}

void lerPosicao() {
  ultimaPosicao = millis();
  String resp;
  int codigo = dbRequest("GET", "/mamute/posicao", "", &resp);
  if (codigo != 200) {
    estadoFirebase = String("erro ") + codigo;
    return;
  }
  estadoFirebase = "ok";
  if (resp == "null") {
    busTemDados = false;
    return;
  }
  JsonDocument doc;
  if (deserializeJson(doc, resp)) return;

  busFix = doc["fix"] | false;
  if (busFix) {
    busLat = doc["lat"] | 0.0;
    busLng = doc["lng"] | 0.0;
    busVel = doc["vel"] | 0.0f;
  }
  long long ts = doc["ts"].as<long long>();
  if (ts != busTs) {  // o servidor carimba cada atualizacao; mudou = chegou dado novo
    busTs = ts;
    busMudouEm = millis();
  }
  busTemDados = true;
}

void lerComandos() {
  ultimoComando = millis();
  String resp;
  int codigo = dbRequest("GET", "/mamute/comandos/painel", "", &resp);
  if (codigo != 200 || resp == "null") return;

  JsonDocument doc;
  if (deserializeJson(doc, resp)) return;

  const char* p = doc["ponto"] | "cantina";
  String novoPonto = String(p);
  if (idValido(novoPonto) && novoPonto != pontoId) {
    pontoId = novoPonto;
    pontoCarregado = false;  // forca nova leitura das coordenadas
  }
  raioM = constrain(doc["raio_m"] | 150, 20, 2000);

  long long id = doc["id_cmd"].as<long long>();
  if (id != 0 && id != ultimoIdCmd) {
    ultimoIdCmd = id;
    const char* m = doc["mensagem"] | "";
    // Na primeira leitura apos ligar, so registra o id (nao reexibe mensagem antiga).
    if (!primeiraLeituraCmd && strlen(m) > 0) {
      mensagem = String(m);
      mensagemAte = millis() + MENSAGEM_MS;
      Serial.printf("# mensagem recebida: %s\n", m);
    }
  }
  primeiraLeituraCmd = false;
}

void lerPonto() {
  ultimoPonto = millis();
  String resp;
  int codigo = dbRequest("GET", String("/pontos/") + pontoId, "", &resp);
  if (codigo != 200 || resp == "null") return;  // mantem os valores padrao
  JsonDocument doc;
  if (deserializeJson(doc, resp)) return;
  pontoNome = String((const char*)(doc["nome"] | pontoId.c_str()));
  pontoLat = doc["lat"] | pontoLat;
  pontoLng = doc["lng"] | pontoLng;
  pontoCarregado = true;
  Serial.printf("# ponto: %s (%.5f, %.5f)\n", pontoNome.c_str(), pontoLat, pontoLng);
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
  dbRequest("PUT", "/mamute/status/painel", corpo, nullptr);
  ultimoStatus = millis();
}

void textoQuebrado(const String& t, int y0) {
  int y = y0;
  unsigned int inicio = 0;
  while (inicio < t.length() && y <= 64) {
    unsigned int fim = min((unsigned int)t.length(), inicio + 21);
    if (fim < t.length()) {
      int esp = t.lastIndexOf(' ', fim);
      if (esp > (int)inicio) fim = esp;
    }
    String parte = t.substring(inicio, fim);
    parte.trim();
    oled.drawStr(0, y, parte.c_str());
    y += 12;
    inicio = fim;
    while (inicio < t.length() && t[inicio] == ' ') inicio++;
  }
}

String formatarDistancia(double m) {
  char b[16];
  if (m < 1000) snprintf(b, sizeof(b), "%d m", (int)(round(m / 10.0) * 10));
  else snprintf(b, sizeof(b), "%.1f km", m / 1000.0);
  return String(b);
}

void desenhar() {
  oled.clearBuffer();
  bool semSinal = !busTemDados || (millis() - busMudouEm > SEM_SINAL_MS);

  if (millis() < mensagemAte) {
    oled.setFont(u8g2_font_6x10_tf);
    oled.drawStr(0, 9, "Aviso do administrador");
    textoQuebrado(mensagem, 26);
    oled.sendBuffer();
    return;
  }

  oled.setFont(u8g2_font_6x10_tf);
  String nome = pontoNome.substring(0, 21);
  oled.drawStr(0, 9, nome.c_str());

  if (WiFi.status() != WL_CONNECTED) {
    oled.drawStr(0, 34, "Sem Wi-Fi");
  } else if (semSinal) {
    oled.drawStr(0, 30, "Sem sinal do onibus");
    oled.drawStr(0, 44, "Aguardando dados...");
  } else if (!busFix) {
    oled.drawStr(0, 30, "Onibus sem GPS");
    oled.drawStr(0, 44, "(sem fixacao)");
  } else {
    double d = distanciaM(busLat, busLng, pontoLat, pontoLng);
    oled.setFont(u8g2_font_helvB14_tf);
    oled.drawStr(0, 36, formatarDistancia(d).c_str());
    oled.setFont(u8g2_font_6x10_tf);
    char b[32];
    if (d < 40) {
      snprintf(b, sizeof(b), "Onibus chegando!");
    } else {
      float v = busVel < VEL_MINIMA_KMH ? VEL_MINIMA_KMH : busVel;
      int minutos = (int)round((d / (v / 3.6)) / 60.0);
      if (minutos < 1) minutos = 1;
      snprintf(b, sizeof(b), "chega em ~%d min", minutos);
    }
    oled.drawStr(0, 52, b);
  }

  char r[32];
  snprintf(r, sizeof(r), "%s  %ddBm", estadoFirebase.c_str(), WiFi.RSSI());
  oled.drawStr(0, 64, r);
  oled.sendBuffer();
}

void atualizarLed() {
  bool semSinal = !busTemDados || (millis() - busMudouEm > SEM_SINAL_MS);
  if (millis() < mensagemAte) {
    digitalWrite(PIN_LED, (millis() / 120) % 2); // pisca rapido: mensagem
  } else if (!semSinal && busFix &&
             distanciaM(busLat, busLng, pontoLat, pontoLng) < raioM) {
    digitalWrite(PIN_LED, (millis() / 500) % 2); // pisca devagar: onibus perto
  } else {
    digitalWrite(PIN_LED, LOW);
  }
}

void setup() {
  pinMode(PIN_VEXT, OUTPUT);
  digitalWrite(PIN_VEXT, LOW);
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, LOW);

  Serial.begin(115200);
  delay(100);
  Serial.printf("\n# banco: %s | usuario: %s\n", FB_DB_URL, FB_EMAIL);

  oled.begin();
  oled.clearBuffer();
  oled.setFont(u8g2_font_6x10_tf);
  oled.drawStr(0, 12, "Painel do ponto");
  oled.drawStr(0, 26, "Conectando Wi-Fi...");
  oled.sendBuffer();

  clienteTLS.setInsecure();  // simplificacao academica: nao valida o certificado
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  ultimaTentativaWifi = millis();
  Serial.println("# painel iniciado");
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    if (millis() - ultimaTentativaWifi > 15000) {
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASS);
      ultimaTentativaWifi = millis();
    }
  } else {
    unsigned long agora = millis();
    if (agora - ultimaPosicao >= POSICAO_MS) lerPosicao();
    else if (agora - ultimoComando >= COMANDOS_MS) lerComandos();
    else if (!pontoCarregado || agora - ultimoPonto >= PONTO_MS) lerPonto();
    else if (agora - ultimoStatus >= STATUS_MS) enviarStatus();
  }

  atualizarLed();
  if (millis() - ultimoDesenho >= 400) {
    desenhar();
    ultimoDesenho = millis();
  }
}