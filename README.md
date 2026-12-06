# Rota Mamute — Acompanhe o ônibus da UFLA em tempo real

Saiba onde está o **Mamute**, o ônibus interno gratuito da Universidade Federal de Lavras (UFLA), e acompanhe quanto tempo falta para ele chegar ao seu ponto de parada.

Feito por estudantes para estudantes!

**Trabalho Prático de Internet das Coisas**  
Departamento de Ciência da Computação — UFLA  
Professor: Hermes Pimenta de Moraes Júnior

**Desenvolvedores:** Bianca Feliciano Lima e Fernando Scarabeli.

---

## Conheça o Rota Mamute

O Rota Mamute permite acompanhar a localização do ônibus interno da UFLA por meio de um mapa interativo.

Com ele, você pode:

- Visualizar a localização do Mamute em tempo real.
- Acompanhar seu deslocamento pelo mapa.
- Consultar a distância até os pontos de parada.
- Verificar o tempo estimado de chegada.
- Receber informações sobre a situação do rastreamento.

## Como utilizar

### 1. Acesse o sistema

Abra o Rota Mamute pelo navegador do seu celular ou computador.

[**Acessar Rota Mamute**](https://rota-mamute.web.app)

Não é necessário instalar um aplicativo.

### 2. Visualize o mapa

Na tela inicial, você encontrará o mapa com a localização do Mamute e os pontos de parada disponíveis.

### 3. Acompanhe a localização

O marcador do ônibus indica sua posição mais recente registrada pelo sistema.

A localização é atualizada automaticamente conforme novas informações são recebidas.

### 4. Consulte a previsão de chegada

Selecione ou consulte um ponto de parada para visualizar:

- Distância aproximada entre o ônibus e o ponto.
- Tempo estimado para a chegada.

As estimativas dependem da localização e da velocidade registradas pelo GPS. Elas podem variar conforme as condições do trajeto.

## Como funciona?

O sistema utiliza um GPS para obter a localização do Mamute. Essas informações são enviadas para o Firebase e disponibilizadas no mapa para consulta.

Um painel físico também permite acompanhar informações sobre a distância e a previsão de chegada ao ponto.

## Informações importantes

- O serviço depende de conexão com a internet.
- A localização depende do funcionamento do GPS.
- Caso o ônibus esteja sem sinal, o mapa poderá apresentar a última posição recebida.
- O tempo de chegada é uma estimativa, não uma garantia.
- O sistema acompanha o trajeto monitorado entre a Portaria Principal e a Cantina Central.

## Tecnologias utilizadas

- ESP32 Heltec WiFi LoRa 32 V2
- GPS USB
- Python
- Firebase Realtime Database
- HTML, CSS e JavaScript
- Leaflet
