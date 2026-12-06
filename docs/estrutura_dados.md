# Estrutura da base de dados — Rota Mamute

Banco: **Firebase Realtime Database** (JSON). Todos os caminhos ficam em dois nós de topo: `mamute` (dados do ônibus e dos ESPs) e `pontos` (paradas).

```
/
├── mamute
│   ├── posicao                 última posição do ônibus (sobrescrita)
│   ├── historico/{id}          pontos recentes do trajeto (um por envio)
│   ├── status
│   │   ├── rastreador          saúde do ESP #1
│   │   └── painel              saúde do ESP #2
│   └── comandos
│       ├── rastreador          ordens do admin para o ESP #1
│       └── painel              ordens do admin para o ESP #2
└── pontos
    ├── portaria                posição da parada
    └── cantina
```

## `mamute/posicao`
Escrito pelo **ESP #1** a cada intervalo de envio (`PATCH`). Lido pelo site e pelo ESP #2.

| Campo | Tipo | Significado |
|---|---|---|
| `fix` | bool | `true` se o GPS tem posição válida |
| `sats` | int | satélites em uso |
| `lat`, `lng` | número | coordenadas (graus decimais); só existem com `fix = true` |
| `vel` | número | velocidade em km/h |
| `rumo` | número | direção em graus |
| `ts` | número | horário do servidor em ms (`{".sv": "timestamp"}`) |

```json
{ "fix": true, "sats": 9, "lat": -21.2284, "lng": -44.9771, "vel": 14.0, "rumo": 135, "ts": 1796570000000 }
```

## `mamute/historico/{id}`
Um registro novo (`POST`, id gerado pelo Firebase) a cada posição válida. O site desenha a trilha com os últimos 80.

| Campo | Tipo | Significado |
|---|---|---|
| `lat`, `lng` | número | coordenadas |
| `vel` | número | km/h |
| `ts` | número | horário do servidor em ms |

## `mamute/status/rastreador` e `mamute/status/painel`
Escritos por cada ESP (`PUT`). Um ESP é considerado **online** se `ts` tem menos de 40 s.

| Campo | Tipo | Significado |
|---|---|---|
| `online` | bool | sempre `true` ao escrever |
| `rssi` | int | intensidade do Wi-Fi (dBm) |
| `ip` | texto | IP na rede |
| `uptime_s` | int | segundos desde que ligou |
| `ts` | número | horário do servidor em ms |

## `mamute/comandos/rastreador`
Escrito pelo **admin** no site. O ESP #1 consulta e aplica quando `id_cmd` muda.

| Campo | Tipo | Significado |
|---|---|---|
| `intervalo_s` | int | segundos entre envios de posição (1 a 60; o site oferece 1, 2, 5, 10, 30) |
| `led` | bool | liga/desliga o LED da placa |
| `id_cmd` | número | `Date.now()` do envio; serve para o ESP saber que é uma ordem nova |

## `mamute/comandos/painel`
Escrito pelo **admin**. O ESP #2 consulta e aplica quando `id_cmd` muda.

| Campo | Tipo | Significado |
|---|---|---|
| `ponto` | texto | `portaria` ou `cantina`: parada mostrada no display |
| `raio_m` | int | distância (m) a partir da qual o painel avisa que o ônibus está perto (20 a 2000) |
| `mensagem` | texto | mensagem exibida no display (ASCII, até 80 caracteres) |
| `id_cmd` | número | `Date.now()` do envio |

## `pontos/{portaria|cantina}`
Escrito pelo **admin** (mapa "Posição dos pontos"). Se o nó não existir, o site usa as coordenadas padrão do código.

| Campo | Tipo | Significado |
|---|---|---|
| `nome` | texto | nome da parada (ex.: "Portaria principal") |
| `lat`, `lng` | número | coordenadas |

## Quem acessa o quê

| Quem | Como entra | Lê | Escreve |
|---|---|---|---|
| Visitante do site | Firebase Auth anônimo | tudo | nada |
| ESP #1 e ESP #2 | Auth e-mail/senha (conta "dispositivos") | `mamute/comandos`, `pontos`, `mamute/posicao` | `posicao`, `historico`, `status` (UID dos dispositivos) |
| Admin (página `/admin`) | Auth e-mail/senha | tudo | `mamute/comandos` e `pontos` (UID do admin) |

Regras de segurança: [`example-database.rules.json`](../example-database.rules.json). Leitura exige login (`auth != null`) e cada caminho de escrita é restrito ao UID de quem pode gravá-lo.

## Fluxo dos dados
1. O GPS USB alimenta o `gateway/ponte.py` no notebook, que manda uma linha JSON por serial ao ESP #1.
2. O ESP #1 grava em `mamute/posicao`, `mamute/historico` e `mamute/status/rastreador`.
3. O site e o ESP #2 leem `mamute/posicao`; o ESP #2 também grava `mamute/status/painel`.
4. O admin grava `mamute/comandos/*` e `pontos/*`; os ESPs consultam e aplicam.

Diagramas: [`fluxo_dados.png`](fluxo_dados.png) (lógico) e [`wiring_diagram.png`](wiring_diagram.png) (interconexão física).
