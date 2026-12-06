# Mamute UFLA — Rastreamento em tempo real

Sistema de Internet das Coisas para acompanhamento do ônibus interno gratuito da UFLA, o Mamute, entre a portaria principal e a cantina central.

**Tecnologias:** ESP32 Heltec WiFi LoRa 32 V2, PlatformIO, VS Code, Python, GPS USB, Firebase Realtime Database, Firebase Hosting e Leaflet.

**Integrantes:** Bianca Feliciano Lima e Fernando Scarabeli

---

## 1. Visão geral e fluxo do sistema

O GPS USB é conectado ao notebook. Como o ESP32 utilizado não atua como host USB para esse receptor, o notebook executa uma ponte Python: lê as sentenças NMEA do GPS e envia uma linha JSON pela USB serial ao ESP32 rastreador. O rastreador publica a posição no Firebase. A página web e o ESP32 do ponto consultam os dados no banco.

```mermaid
flowchart TD
    GPS[GPS USB<br/>NMEA] -->|USB| PY[Notebook Windows<br/>ponte Python]
    SIM[Simulação ou replay CSV] --> PY
    PY -->|USB serial<br/>JSON| ESP1[ESP32 #1<br/>Rastreador]
    ESP1 -->|Wi-Fi / HTTPS| FB[(Firebase<br/>Realtime Database)]
    FB -->|Wi-Fi / HTTPS| ESP2[ESP32 #2<br/>Painel do ponto]
    FB <-->|Internet| WEB[Página web<br/>Leaflet + Firebase Hosting]
    ESP2 --> OLED[Display OLED<br/>distância, ETA e mensagens]
    ESP1 --> LED1[LED de status/comando]
    ESP2 --> LED2[LED de proximidade/mensagem]
    ADMIN[Administrador] -->|Comandos e pontos| WEB
    WEB -->|Grava comandos| FB
```

### Responsabilidade de cada componente

- **GPS USB:** fornece coordenadas por mensagens NMEA.
- **Notebook + `ponte.py`:** lê o GPS, reproduz um CSV; envia JSON pela serial USB ao ESP32 #1.
- **ESP32 #1 — Rastreador:** recebe a posição pela serial, conecta ao Wi-Fi, autentica no Firebase e atualiza posição, histórico e status. Também consulta comandos de intervalo e LED.
- **Firebase Realtime Database:** centraliza posição, histórico, comandos, status e coordenadas dos pontos.
- **ESP32 #2 — Painel:** consulta posição e ponto selecionado, calcula distância e estimativa de chegada, atualiza o OLED e controla o LED. Também exibe mensagens enviadas pela página.
- **Página web:** apresenta mapa, trilha, posição, velocidade, estimativa de chegada e status. O administrador autenticado pode enviar comandos e ajustar os pontos.

---

## 2. Estrutura do repositório

```text
rota-mamute/
├── gateway/
│   ├── ponte.py
│   ├── requirements.txt
│   └── trajeto_exemplo.csv
├── firmware/
│   ├── rastreador/
│   │   ├── platformio.ini
│   │   ├── src/main.cpp
│   │   └── include/secrets.example.h
│   └── painel/
│       ├── platformio.ini
│       ├── src/main.cpp
│       └── include/secrets.example.h
├── web/
│   ├── index.html
│   └── firebase-config.js
├── docs/
│   ├── diagrama_ligacao.png
│   └── diagrama_ligacao.svg
├── database.rules.json
├── firebase.json
└── .gitignore
```

Cada firmware é um projeto PlatformIO independente. O código-fonte principal fica em `src/main.cpp`, as configurações locais em `include/secrets.h` e as dependências em `platformio.ini`.

---

## 3. Programas necessários no Windows

Instale:

1. [Visual Studio Code](https://code.visualstudio.com/).
2. [Python 3.10 ou superior](https://www.python.org/downloads/). Durante a instalação, marque **Add Python to PATH**.
3. [Node.js LTS](https://nodejs.org/), necessário para o Firebase CLI.
4. A extensão **PlatformIO IDE** no VS Code.
5. Driver USB-serial CP210x da [Silicon Labs](https://www.silabs.com/developers/usb-to-uart-bridge-vcp-drivers), se a placa não aparecer como porta COM.
6. Driver PL2303 da [Prolific](https://www.prolific.com.tw/), se o GPS utilizar esse conversor e não aparecer como porta COM.

### 3.1. Instalar a extensão PlatformIO

1. Abra o VS Code.
2. Abra **Extensions** (`Ctrl + Shift + X`).
3. Pesquise `PlatformIO IDE`.
4. Instale a extensão publicada pela PlatformIO.
5. Aguarde a instalação e reinicie/recarregue o VS Code se solicitado.
6. Clique no ícone PlatformIO na barra lateral ou abra a paleta (`Ctrl + Shift + P`) e execute **PlatformIO: Home**.

Na primeira execução, o PlatformIO pode baixar ferramentas e a plataforma Espressif32. Aguarde terminar.

---

## 4. Configurar o Firebase

### 4.1. Criar projeto e banco

1. Acesse [Firebase Console](https://console.firebase.google.com/) e crie um projeto.
2. Em **Build → Realtime Database**, crie o banco. Para a primeira configuração, escolha o modo bloqueado.
3. Em **Build → Authentication → Sign-in method**, ative **E-mail/senha**.
4. Em Authentication → Users, crie dois usuários:
   - um usuário para os dois ESP32 (ex.: `dispositivos@seu-email.com`);
   - um usuário para o administrador da página (ex.: `admin@seu-email.com`).
5. Copie o UID de cada usuário.
6. Em **Configurações do projeto → Seus aplicativos**, registre um aplicativo Web (`</>`), copie os dados de `firebaseConfig` e anote a API Key e a URL do Realtime Database.

### 4.2. Configurar as regras

Abra `database.rules.json` e substitua:

- `COLE_AQUI_UID_DISPOSITIVOS` pelo UID do usuário usado pelos ESP32;
- `COLE_AQUI_UID_ADMIN` pelo UID do administrador.

Não troque os UIDs de lugar: o primeiro autoriza escrita de posição/histórico/status; o segundo autoriza escrita de comandos e pontos.

### 4.3. Configurar a página

Edite `web/firebase-config.js` com os valores reais fornecidos pelo Firebase. Não publique credenciais de usuário ou senha nesse arquivo. A configuração web contém identificadores do projeto; a autorização dos dados é feita pelas regras do banco.

---

## 5. Configurar os firmwares no PlatformIO

Faça esta configuração separadamente para `rastreador` e `painel`.

### 5.1. Criar os arquivos locais de segredo

Em cada pasta de firmware:

1. Copie `include/secrets.example.h`.
2. Renomeie a cópia para `secrets.h`, mantendo-a dentro de `include/`.
3. Preencha os valores:
   - `WIFI_SSID`: nome da rede Wi-Fi de 2,4 GHz;
   - `WIFI_PASS`: senha da rede;
   - `FB_API_KEY`: API Key do Firebase;
   - `FB_DB_URL`: URL do Realtime Database, sem barra no final;
   - `FB_EMAIL` e `FB_SENHA`: e-mail e senha do usuário `dispositivos`.

### 5.2. Abrir o projeto Rastreador

1. No VS Code, selecione **File → Open Folder**.
2. Abra a pasta `firmware/rastreador` (não abra apenas o arquivo `main.cpp`).
3. Aguarde o PlatformIO reconhecer o projeto e instalar a plataforma e as bibliotecas indicadas em `platformio.ini`.
4. Conecte a placa Heltec WiFi LoRa 32 V2 por USB.
5. Na barra inferior do VS Code, selecione a porta serial, se ela não for detectada automaticamente. Se necessário, configure `upload_port = COMx` no `platformio.ini`.
6. Clique em **PlatformIO: Build** (ícone de check) para compilar.
7. Se a compilação terminar sem erros, clique em **PlatformIO: Upload** (ícone de seta) para gravar.
8. Para acompanhar mensagens de depuração, abra **PlatformIO: Serial Monitor**. A velocidade configurada é 115200 baud.

Também é possível usar o terminal integrado do VS Code, dentro da pasta do projeto:

```powershell
pio run
pio run --target upload
pio device monitor
```

### 5.3. Abrir o projeto Painel

1. Pare o Monitor Serial do primeiro projeto.
2. No VS Code, use **File → Open Folder** e abra `firmware/painel`.
3. Conecte o segundo ESP32.
4. Se necessário, ajuste `upload_port` para a porta COM correspondente.
5. Execute **PlatformIO: Build**.
6. Execute **PlatformIO: Upload**.
7. Abra o Monitor Serial a 115200 baud para acompanhar a inicialização.

> Se o upload não iniciar, confira o cabo USB de dados e a porta COM. Em algumas placas pode ser necessário manter pressionado o botão PRG/BOOT durante o início do upload e soltá-lo quando a gravação começar.

### 5.4. Configuração PlatformIO utilizada

O `platformio.ini` de cada firmware configura a placa oficial `heltec_wifi_lora_32_V2`, o framework Arduino, o monitor serial e as bibliotecas ArduinoJson 7 e U8g2. Referência: [documentação oficial da placa no PlatformIO](https://docs.platformio.org/en/stable/boards/espressif32/heltec_wifi_lora_32_V2.html).

---

## 6. Instalar e executar a ponte Python

Abra um terminal PowerShell na pasta `ponte`:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Se o PowerShell bloquear a ativação do ambiente virtual, você pode executar `python -m pip install -r requirements.txt` sem ativá-lo.

Liste as portas seriais:

```powershell
python ponte.py --listar
```

Identifique a porta do GPS e a porta do ESP32 #1. Exemplo: GPS `COM3` e rastreador `COM5` (os números variam de computador para computador).

### 6.1. Testar a simulação sem hardware GPS

```powershell
python ponte.py --simular
```

O programa deve imprimir leituras JSON no terminal. Para enviar os dados simulados ao ESP32 #1:

```powershell
python ponte.py --simular --esp COM5
```

Troque `COM5` pela porta real do ESP32 rastreador. Feche o Monitor Serial do PlatformIO antes de executar a ponte, pois apenas um programa pode utilizar a porta serial por vez.

### 6.2. Usar GPS real

Conecte o GPS USB, leve-o para um local aberto e execute:

```powershell
python ponte.py --gps COM3 --esp COM5
```

Troque as portas conforme o resultado de `--listar`. O baud padrão do GPS é 4800. Se não houver leitura, tente:

```powershell
python ponte.py --gps COM3 --gps-baud 9600 --esp COM5
```

A primeira fixação pode demorar alguns minutos e depende de visão adequada do céu. Antes da fixação, o programa pode indicar `fix:false`.

### 6.3. Gravar e reproduzir um trajeto

Para gravar um trajeto real:

```powershell
python ponte.py --gps COM3 --gravar meu_trajeto.csv
```

Para reproduzi-lo enviando os dados ao ESP32:

```powershell
python ponte.py --replay meu_trajeto.csv --esp COM5 --loop
```

O arquivo `trajeto_exemplo.csv` é sintético e serve apenas para testar. Não o apresente como trajeto real.

---

## 7. Publicar a página web

Com Node.js instalado, abra um PowerShell na raiz do repositório:

```powershell
npm install -g firebase-tools
firebase login
firebase use --add
```

Selecione o projeto criado no Firebase. O arquivo `firebase.json` configura `web/` como pasta pública e `database.rules.json` como regras do banco.

Publique:

```powershell
firebase deploy
```

O terminal exibirá a URL de hospedagem, normalmente no formato `https://NOME-DO-PROJETO.web.app`.

Para publicar apenas as regras do banco:

```powershell
firebase deploy --only database
```

---

## 8. Ordem recomendada de testes

Execute na ordem abaixo para identificar em qual trecho ocorre uma falha:

1. **Ponte isolada:** `python ponte.py --simular`. Confirme que JSON aparece no terminal.
2. **ESP32 #1:** `python ponte.py --simular --esp COMx`. Confirme que o rastreador recebe as linhas e consegue autenticar/publicar no Firebase.
3. **Firebase:** no Realtime Database, verifique se `/rota-mamute/posicao` é criado e atualizado e se aparecem histórico e status.
4. **Página web:** abra a URL publicada, faça login como administrador e confirme se o mapa recebe a posição.
5. **ESP32 #2:** confirme conexão com Firebase e atualização do OLED com distância e estimativa de chegada.
6. **LEDs e comandos:** teste o LED do rastreador, o raio de proximidade do painel, a alteração de ponto e o envio de mensagem ao OLED.
7. **GPS real:** substitua a simulação por `--gps COMx` e valide a posição ao ar livre.

---

## 9. Estrutura esperada no Realtime Database

```text
/rota-mamute/posicao                    { lat, lng, vel, rumo, sats, fix, ts }
/rota-mamute/historico/{id}             { lat, lng, vel, ts }
/rota-mamute/comandos/rastreador        { intervalo_s, led, id_cmd }
/rota-mamute/comandos/painel            { ponto, raio_m, mensagem, id_cmd }
/rota-mamute/status/{rastreador|painel} { online, rssi, ip, uptime_s, ts }
/pontos/{portaria|cantina}              { nome, lat, lng }
```

Para exportar a base, abra **Realtime Database → menu de opções (⋮) → Exportar JSON**. Salve o arquivo exportado e capture uma imagem da estrutura para anexar à entrega.

---

## 10. Diagrama de ligação

O arquivo `docs/diagrama_ligacao.png` mostra as conexões físicas. A versão vetorial está em `docs/diagrama_ligacao.svg`.

![Diagrama de ligação dos componentes](docs/diagrama_ligacao.png)

---

## 11. Segurança e limitações conhecidas

- A leitura de posição e pontos é pública conforme as regras atuais; a escrita é restrita aos UIDs de dispositivos e administrador.
- A API Key presente na configuração web identifica o projeto Firebase e não substitui as regras de segurança.
- `secrets.h` contém dados privados e deve permanecer apenas no computador local.
- Os firmwares utilizam `setInsecure()` na conexão TLS, ou seja, não validam o certificado do servidor. É uma simplificação para o protótipo e deve ser mencionada como limitação de segurança.
- A distância usada no cálculo é em linha reta entre a posição do ônibus e o ponto, não a distância real por ruas/rota.
- As coordenadas iniciais dos pontos são aproximadas; ajuste-as pela página antes da demonstração.
- O funcionamento depende de Wi-Fi e, para o GPS real, de recepção adequada de satélites.
- Os firmwares devem ser compilados e testados nas placas reais; a existência do código não comprova por si só o funcionamento em hardware.

---

## 12. Solução de problemas

- **Projeto não reconhecido pelo PlatformIO:** abra a pasta que contém o `platformio.ini`, não apenas `src/main.cpp`.
- **Bibliotecas não encontradas:** execute `PlatformIO: Build` novamente com internet disponível para baixar as dependências.
- **Porta COM não aparece:** confira o driver CP210x, o cabo USB de dados e o Gerenciador de Dispositivos do Windows.
- **Porta COM ocupada:** feche o Serial Monitor do PlatformIO antes de iniciar `ponte.py` (e vice-versa).
- **Upload falha:** confira `upload_port`, cabo e driver; tente segurar PRG/BOOT no início do upload.
- **ESP não conecta ao Wi-Fi:** use rede de 2,4 GHz e confira SSID e senha em `include/secrets.h`.
- **Firebase retorna erro 401:** confira e-mail, senha, API Key e se E-mail/senha está ativado no Authentication.
- **Firebase retorna permissão negada:** confira os UIDs em `database.rules.json` e publique novamente as regras.
- **GPS sem dados/fix:** teste ao ar livre, confira a porta COM e tente baud 4800 ou 9600.
- **Página mostra configuração ausente:** confira `web/firebase-config.js` e publique novamente com `firebase deploy`.

---

## 13. Roteiro sugerido para apresentação

1. Apresentar o problema: dificuldade de saber quando o Mamute chegará ao ponto.
2. Mostrar o diagrama do fluxo e explicar por que o notebook faz a ponte entre o GPS USB e o ESP32.
3. Demonstrar a localização e o histórico no mapa web.
4. Mostrar distância e estimativa de chegada no OLED do ponto.
5. Enviar uma mensagem pela página e mostrá-la no OLED.
6. Exibir os dados no Firebase Realtime Database.
7. Explicar limitações e melhorias futuras, como uso de rota real, mais ônibus e validação TLS.
