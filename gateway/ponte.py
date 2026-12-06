"""
Modos de uso:
  GPS: python ponte.py --gps COM* --esp COM*
  Gravar rota: python ponte.py --gps COM* --gravar trajeto.csv
  Replay: python ponte.py --replay trajeto_exemplo.csv --esp COM* --loop  #csv sintético gerado por IA
  Listar portas COM: python ponte.py --listar
"""

import argparse
import csv
import json
import sys
import threading
import time

import serial
import serial.tools.list_ports
import pynmea2

NOS_PARA_KMH = 1.852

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

        linha = json.dumps(dados, separators=(",", ":"))

        print(f"[ponte] {linha}")

        # Envia os dados ao ESP32
        if self.ser_esp is not None:
            try:
                self.ser_esp.write((linha + "\n").encode("ascii"))
                self.ser_esp.flush()

            except (serial.SerialException, OSError) as erro:
                print(f"[ponte] Erro ao escrever no ESP: {erro}")

        # Grava somente posições com fixação GPS válida
        if self.escritor is not None and dados.get("fix"):
            self.escritor.writerow([
                round(time.time() - self.t0, 2),
                dados["lat"],
                dados["lng"],
                dados.get("vel", 0),
                dados.get("rumo", 0)
            ])

            self.arquivo.flush()

    def fechar(self):
        if self.arquivo:
            self.arquivo.close()

def ler_esp(ser):
    """Mostra no terminal as mensagens enviadas pelo ESP32."""

    while True:
        try:
            linha = ser.readline()

        except (serial.SerialException, OSError):
            return

        if linha:
            print(
                "[ESP] " +
                linha.decode("utf-8", errors="replace").rstrip()
            )

def abrir_esp(porta, baud):
    """Abre a porta serial do ESP32."""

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

    print(f"[ponte] ESP aberto em {porta} ({baud} baud)")

    return ser

# Modo GPS
class EstadoGPS:
    def __init__(self):
        self.sats = 0
        self.ultimo_envio = 0.0

def interpretar_nmea(linha, estado):
    """
    Interpreta sentenças NMEA.

    GGA: atualiza o número de satélites.
    RMC: retorna os dados da posição.
    Outras: são ignoradas.
    """

    try:
        msg = pynmea2.parse(linha)

    except pynmea2.ParseError:
        return None

    tipo = getattr(msg, "sentence_type", "")

    if tipo == "GGA":
        try:
            estado.sats = int(msg.num_sats or 0)

        except (TypeError, ValueError):
            pass

        return None

    if tipo == "RMC":

        # GPS ainda não possui posição válida
        if getattr(msg, "status", "V") != "A":
            return {
                "fix": False,
                "sats": estado.sats
            }

        try:
            vel = float(msg.spd_over_grnd or 0.0) * NOS_PARA_KMH
            rumo = float(msg.true_course or 0.0)

            lat = float(msg.latitude)
            lng = float(msg.longitude)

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
                    f"({args.gps_baud} baud). Aguardando NMEA..."
                )

                ultimo_dado = time.time()

                while True:
                    bruto = gps.readline()

                    if not bruto:
                        if time.time() - ultimo_dado > 10:
                            print(
                                "[ponte] Nenhum dado do GPS ha 10 s. "
                                "Confira a porta COM e o baud rate."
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

                    dados = interpretar_nmea(linha, estado)

                    if dados is None:
                        continue

                    agora = time.time()

                    if agora - estado.ultimo_envio >= args.intervalo:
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
    """Carrega as posições armazenadas em um arquivo CSV."""

    pontos = []

    try:
        with open(
            caminho,
            newline="",
            encoding="utf-8"
        ) as arquivo:

            leitor = csv.DictReader(arquivo)

            colunas = {"t", "lat", "lng", "vel", "rumo"}

            if not leitor.fieldnames or not colunas.issubset(leitor.fieldnames):
                sys.exit(
                    "CSV invalido. As colunas devem ser: "
                    "t, lat, lng, vel, rumo."
                )

            for numero, linha in enumerate(leitor, start=2):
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
        sys.exit(f"Arquivo CSV nao encontrado: {caminho}")

    if len(pontos) < 2:
        sys.exit(
            f"O arquivo {caminho} precisa ter pelo menos 2 pontos."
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
        f"de {args.replay}"
    )

    while True:
        t_anterior = pontos[0][0]

        for t, lat, lng, vel, rumo in pontos:

            espera = (t - t_anterior) / args.velocidade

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

        print("[ponte] Replay terminado; reiniciando...")

# Listar portas
def listar_portas():
    """Lista as portas seriais disponíveis."""

    portas = list(serial.tools.list_ports.comports())

    if not portas:
        print("Nenhuma porta serial encontrada.")
        return

    print("\nPortas seriais encontradas:\n")

    for porta in portas:
        print(f"{porta.device:8} {porta.description}")

# Main
def main():

    ap = argparse.ArgumentParser(
        description="Ponte GPS USB -> ESP32 Rastreador do Mamute",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__
    )

    ap.add_argument(
        "--listar",
        action="store_true",
        help="Lista as portas COM e encerra."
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

    ap.add_argument(
        "--gps-baud",
        type=int,
        default=4800,
        help="Baud rate do GPS (padrao: 4800)."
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
        help="Baud rate do ESP32 (padrao: 115200)."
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
        help="Intervalo entre envios GPS em segundos."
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

    args = ap.parse_args()

    # Listagem de portas
    if args.listar:
        listar_portas()
        return

    # Validação dos modos
    if not args.gps and not args.replay:
        ap.print_help()
        sys.exit(
            "\nEscolha um modo: --gps COMx ou --replay arquivo.csv."
        )

    if args.gravar and not args.gps:
        sys.exit("--gravar so pode ser utilizado junto com --gps.")

    if args.loop and not args.replay:
        sys.exit("--loop so pode ser utilizado junto com --replay.")

    if args.velocidade <= 0:
        sys.exit("--velocidade deve ser maior que zero.")

    if args.intervalo <= 0:
        sys.exit("--intervalo deve ser maior que zero.")

    ser_esp = abrir_esp(
        args.esp,
        args.esp_baud
    ) if args.esp else None

    if ser_esp is None:
        print(
            "[ponte] Sem --esp: apenas imprimindo os dados no terminal."
        )

    emissor = Emissor(
        ser_esp=ser_esp,
        caminho_csv=args.gravar
    )

    try:

        if args.gps:
            modo_gps(args, emissor)

        elif args.replay:
            modo_replay(args, emissor)

    except KeyboardInterrupt:
        print("\n[ponte] Encerrado pelo usuario.")

    finally:
        emissor.fechar()

        if ser_esp is not None:
            ser_esp.close()

        print("[ponte] Programa finalizado.")

if __name__ == "__main__":
    main()
