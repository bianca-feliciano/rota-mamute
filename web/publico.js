import { ref, onValue, query, limitToLast } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { signInAnonymously } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  configurado, db, auth, copiaPontos, mesclarPontos, distM, fmtDist, fmtIdade, ligarSegmentado, reduzMovimento,
  CENTRO_CAMPUS, SEM_SINAL_S, htmlParada, htmlOnibus
} from "./nucleo.js";

const $ = (s) => document.querySelector(s);
const VEL_PADRAO_KMH = 15;   // usada na estimativa quando o ônibus está parado ou lento
const CHEGANDO_M = 40;
const ZOOM_ONIBUS = 17;

let pontos = copiaPontos();
let pontoSel = "cantina";
try { const g = localStorage.getItem("mamute.ponto"); if (g === "portaria" || g === "cantina") pontoSel = g; } catch (e) { /* sem armazenamento */ }

let pos = undefined;       // undefined = ainda carregando · null = banco sem posição · objeto = última posição
let velMedia = null;
let offsetServidor = 0;
let semAcesso = false;     // o banco recusou a leitura (login anônimo desligado ou regras)
let historico = [];
const TRILHA_JANELA_MS = 20 * 60 * 1000;   // só os últimos 20 min
const TRILHA_LACUNA_MS = 2 * 60 * 1000;    // corta a linha se faltou sinal
const TRILHA_SALTO_M = 500;                // ou se o ponto "pulou" longe

/* ---------- Mapa (livre; começa e volta a seguir o Mamute no centro) ---------- */
const mapa = L.map("mapa", { zoomControl: false, zoomSnap: 0.25 }).setView(CENTRO_CAMPUS, 16);
document.getElementById("mapa").classList.add("mapa-suave");
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19, attribution: "&copy; colaboradores do OpenStreetMap"
}).addTo(mapa);

const trilha = L.polyline([], { color: "#0b6b3a", weight: 6, opacity: 1, lineCap: "round", lineJoin: "round" }).addTo(mapa);
const marcadoresPontos = {};
let marcadorOnibus = null;
let animacao = null;

const ehCelular = () => window.matchMedia("(max-width: 760px)").matches;
const PICO_FOLHA = 38;   // parte da folha que continua à vista quando recolhida
function alturaFolha() {
  const c = $("#cartao");
  return c.classList.contains("recolhido") ? PICO_FOLHA : c.getBoundingClientRect().height;
}
function acolchoado() {
  const c = $("#cartao").getBoundingClientRect();
  // sobra à direita para o rótulo do ponto não ser cortado
  if (ehCelular()) return { paddingTopLeft: [40, 100], paddingBottomRight: [110, alturaFolha() + 40] };
  return { paddingTopLeft: [c.right + 60, 100], paddingBottomRight: [140, 80] };
}
// ônibus só entra no enquadramento se estiver com sinal (uma posição velha e distante não deve afastar o mapa)
function onibusVivo() {
  if (!pos || typeof pos.lat !== "number" || !pos.ts) return undefined;
  return agoraServidor() - pos.ts > SEM_SINAL_S * 1000 ? undefined : [pos.lat, pos.lng];
}
function enquadrar(extra, animar = false) {
  const pts = Object.values(pontos).map((p) => [p.lat, p.lng]);
  if (extra) pts.push(extra);
  mapa.fitBounds(pts, { ...acolchoado(), maxZoom: 18, animate: animar && !reduzMovimento, duration: 0.6 });
}
function desenharTrilha() {
  const agora = agoraServidor();
  const partes = [];
  let atual = [], ant = null;
  for (const h of historico) {
    if (!h.ts || agora - h.ts > TRILHA_JANELA_MS) continue;
    if (ant && (h.ts - ant.ts > TRILHA_LACUNA_MS || distM(h, ant) > TRILHA_SALTO_M)) {
      if (atual.length > 1) partes.push(atual);
      atual = [];
    }
    atual.push([h.lat, h.lng]);
    ant = h;
  }
  if (atual.length > 1) partes.push(atual);
  trilha.setLatLngs(partes);
}
setInterval(desenharTrilha, 5000);
function desenharPontos() {
  Object.keys(pontos).forEach((id) => {
    const p = pontos[id];
    const icone = L.divIcon({ className: "leaflet-div-icon-limpo", iconSize: [0, 0], html: htmlParada(p.nome, id === pontoSel) });
    if (!marcadoresPontos[id]) {
      marcadoresPontos[id] = L.marker([p.lat, p.lng], { icon: icone, keyboard: false, zIndexOffset: 500 })
        .addTo(mapa).on("click", () => selecionarPonto(id));
    } else {
      marcadoresPontos[id].setLatLng([p.lat, p.lng]).setIcon(icone);
    }
  });
}
/* centro da área livre do mapa (fora do card) */
function centroLivre() {
  const tam = mapa.getSize(), c = $("#cartao").getBoundingClientRect();
  if (ehCelular()) return L.point(tam.x / 2, (tam.y - alturaFolha()) / 2);
  return L.point((c.right + tam.x) / 2, tam.y / 2);
}
/* ponto (lat/lng) de destino do ônibus: a posição final, não a do meio da animação */
let destinoOnibus = null;
function centrarNoOnibus(animar, zoom = mapa.getZoom()) {
  if (!destinoOnibus) return;
  const tam = mapa.getSize();
  const desvio = centroLivre().subtract(tam.divideBy(2));   // quanto o centro livre fica fora do centro do mapa
  const alvoPx = mapa.project(destinoOnibus, zoom).subtract(desvio);
  const centro = mapa.unproject(alvoPx, zoom);
  const anima = animar && !reduzMovimento;
  mapa.setView(centro, zoom, { animate: anima, duration: 0.6, easeLinearity: 0.25 });
}
let seguindo = true;
const botaoVoltar = $("#voltar");
function soltar() { if (!seguindo) return; seguindo = false; if (marcadorOnibus) botaoVoltar.classList.add("mostra"); }
mapa.on("dragstart", soltar);
const el = mapa.getContainer();
["wheel", "dblclick", "keydown"].forEach((ev) => el.addEventListener(ev, soltar, { passive: true }));
el.addEventListener("touchstart", (e) => { if (e.touches.length > 1) soltar(); }, { passive: true });
botaoVoltar.addEventListener("click", () => {
  if (!marcadorOnibus) return;
  seguindo = true;
  botaoVoltar.classList.remove("mostra");
  centrarNoOnibus(true, Math.max(mapa.getZoom(), ZOOM_ONIBUS - 1));
});

function criarOnibus(lat, lng) {
  marcadorOnibus = L.marker([lat, lng], {
    icon: L.divIcon({ className: "leaflet-div-icon-limpo", iconSize: [0, 0], html: htmlOnibus() }),
    zIndexOffset: 1000, keyboard: false, interactive: false
  }).addTo(mapa);
}
function moverOnibus(lat, lng) {
  if (!marcadorOnibus) { criarOnibus(lat, lng); destinoOnibus = L.latLng(lat, lng); centrarNoOnibus(false, ZOOM_ONIBUS); if (!seguindo) botaoVoltar.classList.add("mostra"); return; }
  const de = marcadorOnibus.getLatLng();
  destinoOnibus = L.latLng(lat, lng);
  cancelAnimationFrame(animacao);
  if (reduzMovimento) marcadorOnibus.setLatLng([lat, lng]);
  else {
    const t0 = performance.now(), dur = 900;
    const passo = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      marcadorOnibus.setLatLng([de.lat + (lat - de.lat) * k, de.lng + (lng - de.lng) * k]);
      if (k < 1) animacao = requestAnimationFrame(passo);
    };
    animacao = requestAnimationFrame(passo);
  }
  if (seguindo) centrarNoOnibus(true);
}
desenharPontos();
enquadrar();

/* folha do celular: avisa o mapa a altura dela para a atribuição não ficar escondida */
function medirFolha() {
  document.documentElement.style.setProperty("--folha-h", alturaFolha() + "px");
}
new ResizeObserver(() => { medirFolha(); mapa.invalidateSize(); }).observe($("#cartao"));

/* recolher/expandir a folha (celular): a folha acompanha o dedo; ao soltar, termina o movimento sozinha */
const alca = $("#alca"), folha = $("#cartao");
let timerPan;
function recolher(sim) {
  folha.classList.toggle("recolhido", sim);
  alca.setAttribute("aria-expanded", String(!sim));
  alca.setAttribute("aria-label", sim ? "Abrir o card" : "Recolher o card");
  medirFolha();
  // o mapa só se ajusta depois que a folha parou, para os dois movimentos não competirem
  clearTimeout(timerPan);
  timerPan = setTimeout(() => { if (seguindo) centrarNoOnibus(true); }, reduzMovimento ? 0 : 380);
}
let arrasto = null;
alca.addEventListener("pointerdown", (e) => {
  const max = folha.getBoundingClientRect().height - PICO_FOLHA;
  arrasto = { y0: e.clientY, t0: performance.now(), max, base: folha.classList.contains("recolhido") ? max : 0, off: null };
  alca.setPointerCapture(e.pointerId);
});
alca.addEventListener("pointermove", (e) => {
  if (!arrasto) return;
  const dy = e.clientY - arrasto.y0;
  if (arrasto.off === null && Math.abs(dy) < 6) return;   // ainda pode ser só um toque
  folha.classList.add("arrastando");
  arrasto.off = Math.min(arrasto.max, Math.max(0, arrasto.base + dy));
  folha.style.transform = `translateY(${arrasto.off}px)`;
});
function soltarFolha(e) {
  if (!arrasto) return;
  const a = arrasto; arrasto = null;
  if (a.off === null) { recolher(!folha.classList.contains("recolhido")); return; }   // toque
  const dy = e.clientY - a.y0, v = dy / Math.max(1, performance.now() - a.t0);   // px/ms
  const sim = Math.abs(v) > 0.4 ? v > 0 : a.off > a.max / 2;
  folha.classList.remove("arrastando");
  folha.style.transform = "";
  recolher(sim);
}
alca.addEventListener("pointerup", soltarFolha);
alca.addEventListener("pointercancel", soltarFolha);
let refit; window.addEventListener("resize", () => { clearTimeout(refit); refit = setTimeout(() => enquadrar(), 150); });

/* ---------- Interface ---------- */
const agoraServidor = () => Date.now() + offsetServidor;
ligarSegmentado($("#seletor"));
$("#p-" + pontoSel).checked = true;

function selecionarPonto(id) {
  pontoSel = id;
  $("#p-" + id).checked = true;
  $("#seletor").dispatchEvent(new Event("change"));
  try { localStorage.setItem("mamute.ponto", id); } catch (e) { /* sem armazenamento */ }
  desenharPontos();
  renderizar();
}
document.querySelectorAll('input[name="ponto"]').forEach((r) => r.addEventListener("change", (e) => selecionarPonto(e.target.value)));

function definirEstado(classe, texto) {
  $("#estado").className = "estado topo-dir " + classe;
  $("#estado-txt").textContent = texto;
}
function pintar(el, html) {
  if (el.dataset.h === html) return;
  el.dataset.h = html;
  el.innerHTML = html;
  if (!reduzMovimento && !el.querySelector(".esqueleto")) { el.classList.remove("troca"); void el.offsetWidth; el.classList.add("troca"); }
}
function avisar(texto, tipo = "erro") {
  const el = $("#aviso");
  el.hidden = !texto;
  el.className = "aviso " + tipo;
  el.textContent = texto || "";
}

function renderizar() {
  const alvo = pontos[pontoSel];
  const ini = pontos.portaria, fim = pontos.cantina;

  // destaque do ponto escolhido no trajeto
  $("#no-portaria").classList.toggle("dest", pontoSel === "portaria");
  $("#no-cantina").classList.toggle("dest", pontoSel === "cantina");
  $("#nome-portaria").className = pontoSel === "portaria" ? "dest" : "";
  $("#nome-cantina").className = pontoSel === "cantina" ? "dest" : "";

  const tempoValor = $("#tempo-valor"), tempoDist = $("#tempo-dist");
  const semOnibus = () => { $("#trajeto-onibus").hidden = true; $("#trajeto").style.setProperty("--t", 0); $("#trajeto-feito").style.width = "0"; $("#fatos").hidden = true; };

  if (!configurado) {
    definirEstado("alerta", "Sem configuração");
    pintar(tempoValor, '<span class="tempo-txt">Sem dados</span>');
    pintar(tempoDist, "");
    semOnibus();
    avisar("Falta configurar o Firebase (arquivo firebase-config.js).");
    return;
  }
  if (pos === undefined && semAcesso) {
    definirEstado("alerta", "Sem acesso");
    pintar(tempoValor, '<span class="tempo-txt">Sem dados</span>');
    pintar(tempoDist, "");
    semOnibus();
    avisar("Não foi possível ler os dados. Se o problema continuar, avise a equipe do Mamute.");
    return;
  }
  if (pos === undefined) {   // carregando
    definirEstado("", "Conectando");
    tempoValor.dataset.h = "carregando";
    tempoValor.innerHTML = '<span class="esqueleto" style="display:block;width:150px;height:84px"></span>';
    tempoDist.dataset.h = "carregando";
    tempoDist.innerHTML = '<span class="esqueleto" style="display:block;width:70px;height:24px"></span><span class="esqueleto" style="display:block;width:92px;height:16px"></span>';
    semOnibus();
    avisar("");
    return;
  }
  if (pos === null || typeof pos.lat !== "number") {   // fora de circulação
    definirEstado("", "Fora de circulação");
    pintar(tempoValor, '<span class="tempo-txt longo">Fora de circulação</span>');
    pintar(tempoDist, "");
    semOnibus();
    avisar("O Mamute circula nos dias letivos, em faixas de horário.", "info");
    return;
  }

  const idadeMs = pos.ts ? agoraServidor() - pos.ts : 0;
  const antigo = idadeMs > SEM_SINAL_S * 1000;
  const semFix = pos.fix === false;
  const d = distM(pos, alvo);
  const chegando = !antigo && d < CHEGANDO_M;

  if (antigo) definirEstado("alerta", "Sem sinal");
  else if (semFix) definirEstado("fraco", "GPS fraco");
  else definirEstado("vivo", "Ao vivo");

  const el = document.getElementById("icone-onibus");
  el?.classList.toggle("sem-sinal", antigo);
  el?.classList.toggle("chegando", chegando);

  // número principal
  const v = Math.max(velMedia || VEL_PADRAO_KMH, 10);
  const minutos = Math.max(1, Math.round(d / (v / 3.6) / 60));
  const nomeAlvo = alvo.nome;
  if (antigo) {
    pintar(tempoValor, '<span class="tempo-txt">Sem sinal</span>');
    pintar(tempoDist, `<span class="tempo-m">${fmtDist(d)}</span><span class="tempo-a">última posição, até a ${nomeAlvo}</span>`);
    avisar(`Sem sinal do ônibus há ${fmtIdade(idadeMs)}. Mostrando a última posição recebida.`);
  } else if (chegando) {
    pintar(tempoValor, '<span class="tempo-txt">Chegando</span>');
    pintar(tempoDist, `<span class="tempo-m">${fmtDist(d)}</span><span class="tempo-a">na ${nomeAlvo}</span>`);
    avisar("");
  } else {
    pintar(tempoValor, minutos >= 60
      ? '<span class="tempo-txt">Mais de 1 h</span>'
      : `<span class="tempo-num">${minutos}</span><span class="tempo-un">min</span>`);
    pintar(tempoDist, `<span class="tempo-m">${fmtDist(d)}</span><span class="tempo-a">até a ${nomeAlvo}</span>`);
    avisar(semFix ? "O GPS do ônibus está sem fixação. A posição pode estar imprecisa." : "");
  }

  // faixa do trajeto (projeção da posição no segmento Portaria → Cantina)
  const k = Math.cos(ini.lat * Math.PI / 180);
  const ax = (fim.lng - ini.lng) * k, ay = fim.lat - ini.lat;
  const bx = (pos.lng - ini.lng) * k, by = pos.lat - ini.lat;
  const t = Math.min(1, Math.max(0, (bx * ax + by * ay) / (ax * ax + ay * ay || 1)));
  const tr = $("#trajeto");
  tr.classList.toggle("sem-sinal", antigo);
  tr.style.setProperty("--t", t.toFixed(4));
  $("#trajeto-feito").style.width = "";
  $("#trajeto-onibus").hidden = false;
  tr.setAttribute("aria-label", `O ônibus está a ${Math.round(t * 100)}% do caminho entre a Portaria e a Cantina`);

  // fatos
  $("#fatos").hidden = false;
  $("#f-idade").textContent = pos.ts ? "há " + fmtIdade(idadeMs) : "agora";
  $("#f-vel").textContent = pos.vel != null ? `${Math.round(pos.vel)} km/h` : "sem dados";
}
setInterval(renderizar, 1000);

/* ---------- Firebase (somente leitura) ---------- */
if (!configurado) {
  renderizar();
} else {
  // as regras do banco exigem login para ler; visitantes entram como anônimos
  const pronto = auth.currentUser ? Promise.resolve() : signInAnonymously(auth).catch(() => { /* segue: pode estar liberado */ });

  pronto.then(() => {
    const falhou = () => { semAcesso = true; renderizar(); };
    onValue(ref(db, ".info/serverTimeOffset"), (s) => { offsetServidor = s.val() || 0; });

    onValue(ref(db, "mamute/posicao"), (s) => {
      semAcesso = false;
      const p = s.val();
      pos = p || null;
      if (p) {
        if (typeof p.vel === "number" && p.vel > 3) velMedia = velMedia ? velMedia * 0.8 + p.vel * 0.2 : p.vel;
        if (typeof p.lat === "number" && typeof p.lng === "number") moverOnibus(p.lat, p.lng);
      }
      renderizar();
    }, falhou);

    onValue(query(ref(db, "mamute/historico"), limitToLast(80)), (s) => {
      const regs = [];
      s.forEach((f) => { const v = f.val(); if (v && typeof v.lat === "number" && typeof v.lng === "number") regs.push(v); });
      historico = regs;
      desenharTrilha();
    }, () => {});

    onValue(ref(db, "pontos"), (s) => {
      pontos = mesclarPontos(s.val());
      desenharPontos();
      if (!marcadorOnibus) enquadrar();
      renderizar();
    }, () => {});
  });
  renderizar();
}
