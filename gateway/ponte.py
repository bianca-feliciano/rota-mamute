"""
MODOS DE USO:

- Listar portas COM: python ponte.py --listar
- GPS real: python ponte.py --gps COM* --esp COM*
- Gravar trajeto GPS em CSV: python ponte.py --gps COM* --gravar trajeto.csv
- Replay de CSV: python ponte.py --replay trajeto.csv --esp COM*
- Simulação: python ponte.py --simular --esp COM*  # CSV sintético gerado por IA
- Simulação com velocidade personalizada: python ponte.py --simular --esp COM* --kmh 30
"""

import argparse
import csv
import json
import math
import sys
import threading
import time

import serial
import serial.tools.list_ports
import pynmea2

NOS_PARA_KMH = 1.852

PORTARIA_PADRAO = (-21.2316426, -44.9946975)
CANTINA_PADRAO = (-21.22677, -44.97700)

class Emissor:

    def __init__(self, ser_esp=None, caminho_csv=None):

        self.ser_esp = ser_esp
        self.t0 = time.time()

        self.arquivo = None
        self.escritor = None

        if caminho_csv:

            self.arquivo = open(
                caminho_csv,
                "w",
                newline="",
                encoding="utf-8"
            )

            self.escritor = csv.writer(self.arquivo)

            self.escritor.writerow([
                "t",
                "lat",
                "lng",
                "vel",
                "rumo"
            ])

            print(f"[ponte] Gravando trajeto em {caminho_csv}")

    def enviar(self, dados):

        dados = dict(dados)

        dados["ts"] = int(time.time() * 1000)

        linha = json.dumps(
            dados,
            separators=(",", ":")
        )

        print(f"[ponte] {linha}")

        # Envio para o ESP32
        if self.ser_esp is not None:

            try:

                self.ser_esp.write(
                    (linha + "\n").encode("ascii")
                )

                self.ser_esp.flush()

            except (serial.SerialException, OSError) as erro:

                print(f"[ponte] Erro ao escrever no ESP: {erro}")

        # Grava posições válidas no CSV
        if (
            self.escritor is not None
            and dados.get("fix")
        ):

            self.escritor.writerow([
                round(time.time() - self.t0, 2),
                dados["lat"],
                dados["lng"],
                dados.get("vel", 0),
                dados.get("rumo", 0)
            ])

            self.arquivo.flush()

    def fechar(self):

        if self.arquivo is not None:

            self.arquivo.close()
            print("[ponte] Arquivo CSV fechado.")

def ler_esp(ser):

    """Lê e mostra as mensagens enviadas pelo ESP32."""

    while True:

        try:

            linha = ser.readline()

        except (serial.SerialException, OSError):

            return

        if linha:

            print(
                "[ESP] "
                + linha.decode(
                    "utf-8",
                    errors="replace"
                ).rstrip()
            )

def abrir_esp(porta, baud):

    """Abre a comunicação serial com o ESP32."""

    ser = serial.Serial()

    ser.port = porta
    ser.baudrate = baud
    ser.timeout = 1

    ser.dtr = False
    ser.rts = False

    try:

        ser.open()

    except serial.SerialException as erro:

        sys.exit(
            f"Nao foi possivel abrir {porta}: {erro}\n"
            "Feche o Monitor Serial do PlatformIO "
            "e confira a porta com --listar."
        )

    threading.Thread(
        target=ler_esp,
        args=(ser,),
        daemon=True
    ).start()

    print(
        f"[ponte] ESP aberto em {porta} "
        f"({baud} baud)"
    )

    return ser

# Modo GPS
class EstadoGPS:

    def __init__(self):

        self.sats = 0
        self.ultimo_envio = 0.0


def interpretar_nmea(linha, estado):

    """
    Interpreta sentenças NMEA.

    GGA: atualiza quantidade de satélites.
    RMC: obtém posição, velocidade e rumo.
    """

    try:

        msg = pynmea2.parse(linha)

    except pynmea2.ParseError:

        return None

    tipo = getattr(msg, "sentence_type", "")

    # Atualiza quantidade de satélites
    if tipo == "GGA":

        try:

            estado.sats = int(msg.num_sats or 0)

        except (TypeError, ValueError):

            pass

        return None

    # Processa posição
    if tipo == "RMC":

        if getattr(msg, "status", "V") != "A":

            return {
                "fix": False,
                "sats": estado.sats
            }

        try:

            lat = float(msg.latitude)
            lng = float(msg.longitude)

            vel = (
                float(msg.spd_over_grnd or 0.0)
                * NOS_PARA_KMH
            )

            rumo = float(msg.true_course or 0.0)

        except (TypeError, ValueError, AttributeError):

            return None

        return {
            "fix": True,
            "lat": round(lat, 6),
            "lng": round(lng, 6),
            "vel": round(vel, 1),
            "rumo": round(rumo),
            "sats": estado.sats
        }

    return None


def modo_gps(args, emissor):

    """Lê as posições recebidas pelo GPS USB."""

    estado = EstadoGPS()

    while True:

        try:

            with serial.Serial(
                args.gps,
                args.gps_baud,
                timeout=2
            ) as gps:

                print(
                    f"[ponte] GPS aberto em {args.gps} "
                    f"({args.gps_baud} baud). "
                    "Aguardando dados NMEA..."
                )

                ultimo_dado = time.time()

                while True:

                    bruto = gps.readline()

                    if not bruto:

                        if time.time() - ultimo_dado > 10:

                            print(
                                "[ponte] Nenhum dado do GPS "
                                "ha 10 segundos. Confira a porta COM."
                            )

                            ultimo_dado = time.time()

                        continue

                    ultimo_dado = time.time()

                    linha = bruto.decode(
                        "ascii",
                        errors="ignore"
                    ).strip()

                    if not linha.startswith("$"):

                        continue

                    dados = interpretar_nmea(
                        linha,
                        estado
                    )

                    if dados is None:

                        continue

                    agora = time.time()

                    if (
                        agora - estado.ultimo_envio
                        >= args.intervalo
                    ):

                        estado.ultimo_envio = agora

                        emissor.enviar(dados)

        except serial.SerialException as erro:

            print(
                f"[ponte] Erro no GPS: {erro}. "
                "Tentando novamente em 3 segundos..."
            )

            time.sleep(3)

# Modo replay
def carregar_trajeto(caminho):

    """Carrega as posições armazenadas em um CSV."""

    pontos = []

    try:

        with open(
            caminho,
            newline="",
            encoding="utf-8"
        ) as arquivo:

            leitor = csv.DictReader(arquivo)

            colunas = {
                "t",
                "lat",
                "lng",
                "vel",
                "rumo"
            }

            if (
                not leitor.fieldnames
                or not colunas.issubset(leitor.fieldnames)
            ):

                sys.exit(
                    "CSV invalido. Colunas esperadas: "
                    "t, lat, lng, vel, rumo."
                )

            for numero, linha in enumerate(
                leitor,
                start=2
            ):

                try:

                    pontos.append((
                        float(linha["t"]),
                        float(linha["lat"]),
                        float(linha["lng"]),
                        float(linha.get("vel") or 0),
                        float(linha.get("rumo") or 0)
                    ))

                except (TypeError, ValueError):

                    sys.exit(
                        f"Dados invalidos na linha {numero} do CSV."
                    )

    except FileNotFoundError:

        sys.exit(
            f"Arquivo CSV nao encontrado: {caminho}"
        )

    if len(pontos) < 2:

        sys.exit(
            "O arquivo CSV precisa ter pelo menos 2 pontos."
        )

    for i in range(1, len(pontos)):

        if pontos[i][0] < pontos[i - 1][0]:

            sys.exit(
                "Os tempos do CSV devem estar em ordem crescente."
            )

    return pontos


def modo_replay(args, emissor):

    """Reproduz um trajeto salvo em CSV."""

    pontos = carregar_trajeto(args.replay)

    print(
        f"[ponte] Replay de {len(pontos)} pontos "
        f"do arquivo {args.replay}"
    )

    while True:

        t_anterior = pontos[0][0]

        for t, lat, lng, vel, rumo in pontos:

            espera = (
                (t - t_anterior)
                / args.velocidade
            )

            if espera > 0:

                time.sleep(espera)

            t_anterior = t

            emissor.enviar({

                "fix": True,
                "lat": lat,
                "lng": lng,
                "vel": vel,
                "rumo": rumo,
                "sats": 8

            })

        if not args.loop:

            print("[ponte] Replay terminado.")
            return

        print(
            "[ponte] Replay terminado. "
            "Reiniciando trajeto..."
        )

# Modo simulação
def distancia_m(a, b):

    """Calcula distância entre dois pontos usando Haversine."""

    r = 6371000.0

    p1 = math.radians(a[0])
    p2 = math.radians(b[0])

    dphi = math.radians(b[0] - a[0])
    dlam = math.radians(b[1] - a[1])

    h = (
        math.sin(dphi / 2) ** 2
        + math.cos(p1)
        * math.cos(p2)
        * math.sin(dlam / 2) ** 2
    )

    return (
        2 * r
        * math.atan2(
            math.sqrt(h),
            math.sqrt(1 - h)
        )
    )


def rumo_graus(a, b):

    """Calcula o rumo entre dois pontos."""

    p1 = math.radians(a[0])
    p2 = math.radians(b[0])

    dlam = math.radians(b[1] - a[1])

    y = (
        math.sin(dlam)
        * math.cos(p2)
    )

    x = (
        math.cos(p1) * math.sin(p2)
        - math.sin(p1)
        * math.cos(p2)
        * math.cos(dlam)
    )

    return (
        math.degrees(math.atan2(y, x)) + 360
    ) % 360


def parse_par(texto):

    """Converte latitude,longitude em tupla."""

    try:

        lat, lng = texto.split(",")

        lat = float(lat)
        lng = float(lng)

        if not (-90 <= lat <= 90):

            raise ValueError

        if not (-180 <= lng <= 180):

            raise ValueError

        return lat, lng

    except ValueError:

        sys.exit(
            f"Coordenada invalida: {texto}. "
            "Use latitude,longitude."
        )


def modo_simular(args, emissor):

    """
    Simula o ônibus percorrendo um trajeto
    de ida e volta entre dois pontos.
    """

    inicio = parse_par(args.de)
    fim = parse_par(args.ate)

    distancia = distancia_m(
        inicio,
        fim
    )

    if distancia <= 0:

        sys.exit(
            "Os pontos inicial e final devem ser diferentes."
        )

    velocidade_ms = args.kmh / 3.6

    if velocidade_ms <= 0:

        sys.exit(
            "--kmh deve ser maior que zero."
        )

    duracao = distancia / velocidade_ms

    quantidade_pontos = max(
        2,
        int(duracao / args.intervalo) + 1
    )

    print("\n========== SIMULACAO ==========")

    print(
        f"[ponte] Distancia: {distancia:.1f} metros"
    )

    print(
        f"[ponte] Velocidade: {args.kmh} km/h"
    )

    print(
        f"[ponte] Intervalo: {args.intervalo} segundos"
    )

    print(
        "[ponte] Trajeto: Portaria <-> Cantina"
    )

    print(
        "[ponte] Pressione CTRL+C para encerrar."
    )

    print("================================\n")

    while True:

        # Ida e volta
        trajetos = [
            (inicio, fim),
            (fim, inicio)
        ]

        for origem, destino in trajetos:

            rumo = rumo_graus(
                origem,
                destino
            )

            for i in range(quantidade_pontos):

                proporcao = (
                    i / (quantidade_pontos - 1)
                )

                lat = (
                    origem[0]
                    + (destino[0] - origem[0])
                    * proporcao
                )

                lng = (
                    origem[1]
                    + (destino[1] - origem[1])
                    * proporcao
                )

                dados = {

                    "fix": True,
                    "lat": round(lat, 6),
                    "lng": round(lng, 6),
                    "vel": args.kmh,
                    "rumo": round(rumo),
                    "sats": 8

                }

                emissor.enviar(dados)

                time.sleep(args.intervalo)

            print(
                "[ponte] Chegou ao destino."
            )

            if args.parada > 0:

                print(
                    f"[ponte] Parado por {args.parada} segundos."
                )

                time.sleep(args.parada)

# Listar portas COM
def listar_portas():

    """Lista as portas seriais disponíveis."""

    portas = list(
        serial.tools.list_ports.comports()
    )

    if not portas:

        print(
            "Nenhuma porta serial encontrada."
        )

        return

    print("\nPortas seriais encontradas:\n")

    for porta in portas:

        print(
            f"{porta.device:8} "
            f"{porta.description}"
        )

# Main
def main():

    ap = argparse.ArgumentParser(

        description=(
            "Ponte GPS USB -> ESP32 Rastreador do Mamute"
        ),

        formatter_class=argparse.RawDescriptionHelpFormatter,

        epilog=__doc__

    )

    ap.add_argument(
        "--listar",
        action="store_true",
        help="Lista as portas COM."
    )

    origem = ap.add_mutually_exclusive_group()

    origem.add_argument(
        "--gps",
        metavar="COMx",
        help="Porta COM do GPS USB."
    )

    origem.add_argument(
        "--replay",
        metavar="ARQ.csv",
        help="Reproduz um trajeto salvo em CSV."
    )

    origem.add_argument(
        "--simular",
        action="store_true",
        help="Simula um trajeto de ida e volta."
    )

    ap.add_argument(
        "--gps-baud",
        type=int,
        default=4800,
        help="Baud rate do GPS. Padrao: 4800."
    )

    ap.add_argument(
        "--esp",
        metavar="COMx",
        help="Porta COM do ESP32 rastreador."
    )

    ap.add_argument(
        "--esp-baud",
        type=int,
        default=115200,
        help="Baud rate do ESP32. Padrao: 115200."
    )

    ap.add_argument(
        "--gravar",
        metavar="ARQ.csv",
        help="Grava as posicoes GPS em um arquivo CSV."
    )

    ap.add_argument(
        "--intervalo",
        type=float,
        default=1.0,
        help="Intervalo entre envios em segundos."
    )

    ap.add_argument(
        "--loop",
        action="store_true",
        help="Repete o replay continuamente."
    )

    ap.add_argument(
        "--velocidade",
        type=float,
        default=1.0,
        help="Fator de velocidade do replay."
    )

    ap.add_argument(
        "--de",
        default=(
            f"{PORTARIA_PADRAO[0]},"
            f"{PORTARIA_PADRAO[1]}"
        ),
        help="Coordenada inicial: latitude,longitude."
    )

    ap.add_argument(
        "--ate",
        default=(
            f"{CANTINA_PADRAO[0]},"
            f"{CANTINA_PADRAO[1]}"
        ),
        help="Coordenada final: latitude,longitude."
    )

    ap.add_argument(
        "--kmh",
        type=float,
        default=20.0,
        help="Velocidade da simulacao em km/h."
    )

    ap.add_argument(
        "--parada",
        type=float,
        default=8.0,
        help="Tempo parado em cada destino, em segundos."
    )

    args = ap.parse_args()

    if args.listar:

        listar_portas()
        return

    modos = [
        bool(args.gps),
        bool(args.replay),
        bool(args.simular)
    ]

    if sum(modos) != 1:

        ap.print_help()

        sys.exit(
            "\nEscolha um modo: "
            "--gps, --replay ou --simular."
        )

    if args.gravar and not args.gps:

        sys.exit(
            "--gravar so pode ser utilizado com --gps."
        )

    if args.loop and not args.replay:

        sys.exit(
            "--loop so pode ser utilizado com --replay."
        )

    if args.velocidade <= 0:

        sys.exit(
            "--velocidade deve ser maior que zero."
        )

    if args.intervalo <= 0:

        sys.exit(
            "--intervalo deve ser maior que zero."
        )

    if args.kmh <= 0:

        sys.exit(
            "--kmh deve ser maior que zero."
        )

    if args.parada < 0:

        sys.exit(
            "--parada nao pode ser negativa."
        )

    if args.gps_baud <= 0 or args.esp_baud <= 0:

        sys.exit(
            "Os baud rates devem ser maiores que zero."
        )

    ser_esp = None

    if args.esp:

        ser_esp = abrir_esp(
            args.esp,
            args.esp_baud
        )

    else:

        print(
            "[ponte] ESP32 nao informado. "
            "Os dados serao exibidos apenas no terminal."
        )

    emissor = Emissor(
        ser_esp=ser_esp,
        caminho_csv=args.gravar
    )

    try:

        if args.gps:

            modo_gps(
                args,
                emissor
            )

        elif args.replay:

            modo_replay(
                args,
                emissor
            )

        elif args.simular:

            modo_simular(
                args,
                emissor
            )

    except KeyboardInterrupt:

        print(
            "\n[ponte] Encerrado pelo usuario."
        )

    finally:

        emissor.fechar()

        if ser_esp is not None:

            ser_esp.close()

        print(
            "[ponte] Programa finalizado."
        )

if __name__ == "__main__":

    main()
