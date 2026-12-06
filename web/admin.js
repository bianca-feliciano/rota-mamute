import { ref, onValue, update, set } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { signInWithEmailAndPassword, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  configurado, db, auth, copiaPontos, mesclarPontos, fmtIdade, traduzirErro, ligarSegmentado,
  NOME_COMPLETO, CENTRO_CAMPUS, ESP_ONLINE_MS, htmlParada
} from "./nucleo.js";

const $ = (s) => document.querySelector(s);

/* ---------- Toast ---------- */
let tToast;
function toast(texto, erro = false) {
  const el = $("#toast");
  $("#toast-txt").textContent = texto;
  el.classList.toggle("erro", erro);
  el.querySelector(".selo").innerHTML = erro ? "!" : '<img src="assets/check.svg" alt="">';
  el.classList.add("mostra");
  clearTimeout(tToast);
  tToast = setTimeout(() => el.classList.remove("mostra"), 3000);
}

/* ---------- Controles ---------- */
["#seg-intervalo", "#seg-ponto", "#seg-editar"].forEach((s) => ligarSegmentado($(s)));

const raio = $("#c-raio");
function atualizarRaio() {
  const p = ((raio.value - raio.min) / (raio.max - raio.min)) * 100;
  raio.style.setProperty("--p", p + "%");
  $("#raio-valor").textContent = raio.value + " m";
}
raio.addEventListener("input", atualizarRaio);
atualizarRaio();

const ascii = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7E]/g, "").slice(0, 80);
$("#c-msg").addEventListener("input", (e) => {
  const limpo = ascii(e.target.value);
  if (limpo !== e.target.value) e.target.value = limpo;
  $("#contador").textContent = `${limpo.length}/80 · sem acentos`;
});

/* ---------- Mapa de edição dos pontos ----------
   O pino fica fixo no centro e quem se move é o mapa. Assim não há marcador
   para "agarrar": arrastar, tocar e usar as setas do teclado funcionam igual. */
let salvos = copiaPontos();     // posições gravadas no banco
let editados = copiaPontos();   // posições em edição
let editando = "portaria";
let modoEdicao = false;         // false = só olhando · true = pino ativo, pronto para mover
let mapa = null;
let programatico = false;       // true enquanto o mapa se move sozinho (troca de ponto)
const marcadores = {};          // o ponto que NÃO está sendo editado, fixo no mapa
const mira = $("#mira");
const ZOOM_EDICAO = 17;

const fmtCoord = (n) => n.toFixed(5);
function pintarCoords() {
  const c = mapa.getCenter();
  $("#coords").textContent = fmtCoord(c.lat) + ", " + fmtCoord(c.lng);
}
function pintarMira() {
  mira.innerHTML = '<span class="halo"></span>' + htmlParada(editados[editando].nome, true);
}
function iconeOutro(id) {
  const sel = !modoEdicao && id === editando;   // fora da edição, o escolhido fica azul
  return L.divIcon({ className: "leaflet-div-icon-limpo", iconSize: [0, 0], html: htmlParada(editados[id].nome, sel) });
}
function atualizarMarcadores() {
  Object.keys(marcadores).forEach((id) => {
    marcadores[id].setLatLng([editados[id].lat, editados[id].lng]);
    marcadores[id].setIcon(iconeOutro(id));
    marcadores[id].setOpacity(modoEdicao && id === editando ? 0 : 1);
  });
  $("#btn-salvar").textContent = "Salvar " + editados[editando].nome;
  $("#btn-editar").textContent = "Editar " + editados[editando].nome;
}
function aplicarModo() {
  mira.hidden = !modoEdicao;
  $("#coords").hidden = !modoEdicao;
  $(".pontos-escolha").hidden = modoEdicao;
  $("#btn-editar").hidden = modoEdicao;
  $("#btn-cancelar").hidden = !modoEdicao;
  $("#btn-salvar").hidden = !modoEdicao;
  $("#dica-txt").textContent = modoEdicao
    ? "Arraste o mapa até o pino ficar em cima do lugar certo e salve."
    : "Escolha um ponto e toque em Editar para mudar de lugar.";
  if (mapa) { pintarMira(); atualizarMarcadores(); if (modoEdicao) pintarCoords(); }
}
function entrarEdicao() { modoEdicao = true; aplicarModo(); irPara(editando, true); }
function sairEdicao() { modoEdicao = false; aplicarModo(); }
function irPara(id, animar) {
  const p = editados[id];
  const c = mapa.getCenter();
  if (Math.abs(c.lat - p.lat) < 1e-7 && Math.abs(c.lng - p.lng) < 1e-7) return;
  programatico = true;
  mapa.once("moveend", () => { programatico = false; });
  mapa.setView([p.lat, p.lng], Math.max(mapa.getZoom(), ZOOM_EDICAO), { animate: animar, duration: 0.5, easeLinearity: 0.2 });
}

function iniciarMapa() {
  if (mapa) return;
  mapa = L.map("mapa-admin", { zoomControl: false, zoomSnap: 0.25, doubleClickZoom: false })
    .setView([editados[editando].lat, editados[editando].lng], ZOOM_EDICAO);
  document.getElementById("mapa-admin").classList.add("mapa-suave");
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; colaboradores do OpenStreetMap" }).addTo(mapa);
  $("#z-mais").onclick = () => mapa.zoomIn();
  $("#z-menos").onclick = () => mapa.zoomOut();
  Object.keys(editados).forEach((id) => {
    marcadores[id] = L.marker([editados[id].lat, editados[id].lng], { icon: iconeOutro(id), interactive: false, keyboard: false }).addTo(mapa);
  });
  pintarMira();
  atualizarMarcadores();
  mapa.on("movestart", () => mira.classList.add("movendo"));
  mapa.on("move", pintarCoords);
  mapa.on("moveend", () => {
    mira.classList.remove("movendo");
    if (programatico || !modoEdicao) return;
    const c = mapa.getCenter();
    editados[editando] = { ...editados[editando], lat: +c.lat.toFixed(6), lng: +c.lng.toFixed(6) };
    atualizarMarcadores();
  });
}
function enquadrar() {
  if (!mapa) return;
  mapa.invalidateSize({ pan: false });
  irPara(editando, false);
}
function escolherEdicao(id) {
  if (id === editando) return;
  editando = id;
  $("#e-" + id).checked = true;
  $("#seg-editar").dispatchEvent(new Event("change"));
  // marcadores[] só existe depois de iniciarMapa
  if (!mapa) return;
  pintarMira();
  atualizarMarcadores();
  irPara(id, true);
}
document.querySelectorAll('input[name="editar"]').forEach((r) => r.addEventListener("change", (e) => escolherEdicao(e.target.value)));

$("#btn-editar").addEventListener("click", entrarEdicao);
$("#btn-cancelar").addEventListener("click", () => {
  editados = JSON.parse(JSON.stringify(salvos));
  sairEdicao();
  irPara(editando, true);
  toast("Alterações descartadas");
});

/* ---------- Estado dos dispositivos ---------- */
let status = {}, pos = null, offsetServidor = 0;
const agoraServidor = () => Date.now() + offsetServidor;

function pintarDispositivos() {
  [["rastreador", "rast"], ["painel", "pain"]].forEach(([chave, suf]) => {
    const s = status[chave];
    const idade = s && s.ts ? agoraServidor() - s.ts : null;
    const on = idade != null && idade < ESP_ONLINE_MS;
    $("#b-" + suf).className = "bolinha " + (s ? (on ? "on" : "off") : "");
    $("#t-" + suf).textContent = s ? (on ? "online" : "offline") : "sem dados";
    $("#q-" + suf).textContent = idade != null ? "há " + fmtIdade(idade) : "";
  });
  $("#n-sats").textContent = pos && pos.sats != null ? pos.sats : "–";
  $("#n-vel").textContent = pos && pos.vel != null ? Math.round(pos.vel) : "–";
  $("#n-idade").textContent = pos && pos.ts ? fmtIdade(agoraServidor() - pos.ts) : "–";
}
setInterval(pintarDispositivos, 1000);

/* ---------- Firebase ---------- */
let assinou = false;
function assinar() {
  if (assinou) return;
  assinou = true;
  onValue(ref(db, ".info/serverTimeOffset"), (s) => { offsetServidor = s.val() || 0; });
  onValue(ref(db, "mamute/status"), (s) => { status = s.val() || {}; pintarDispositivos(); });
  onValue(ref(db, "mamute/posicao"), (s) => { pos = s.val(); pintarDispositivos(); });
  onValue(ref(db, "pontos"), (s) => {
    salvos = mesclarPontos(s.val());
    if (modoEdicao) return;   // não atropela uma edição em andamento
    editados = JSON.parse(JSON.stringify(salvos));
    const primeira = !mapa;
    iniciarMapa();
    atualizarMarcadores();
    pintarMira();
    if (!primeira) irPara(editando, false);
  });
}

function mostrar(logado, email) {
  $("#tela-login").hidden = logado;
  $("#tela-painel").hidden = !logado;
  $("#admin-quem").textContent = email || "";
  if (logado) {
    document.title = "Painel · Rota Mamute";
    requestAnimationFrame(() => { ["#seg-intervalo", "#seg-ponto", "#seg-editar"].forEach((s) => $(s).dispatchEvent(new Event("change"))); iniciarMapa(); enquadrar(); });
  }
}

if (!configurado) {
  mostrar(true);
  $("#banner-config").hidden = false;
  iniciarMapa();
  ["btn-rast", "btn-pain", "btn-salvar"].forEach((id) => { document.getElementById(id).disabled = true; });
} else {
  onAuthStateChanged(auth, (u) => {
    mostrar(!!u, u && u.email);
    if (u) assinar();
  });

  $("#form-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const erro = $("#login-erro"), btn = $("#btn-entrar");
    erro.hidden = true; $("#campo-email").classList.remove("erro"); $("#campo-senha").classList.remove("erro");
    btn.disabled = true;
    try {
      await signInWithEmailAndPassword(auth, $("#login-email").value.trim(), $("#login-senha").value);
      $("#login-senha").value = "";
    } catch (err) {
      erro.textContent = traduzirErro(err); erro.hidden = false;
      $("#campo-email").classList.add("erro"); $("#campo-senha").classList.add("erro");
    } finally { btn.disabled = false; }
  });
  $("#btn-sair").addEventListener("click", () => signOut(auth));

  async function enviar(caminho, dados, ok, botao) {
    botao.disabled = true;
    try { await update(ref(db, caminho), { ...dados, id_cmd: Date.now() }); toast(ok); }
    catch (err) { toast(traduzirErro(err), true); }
    finally { botao.disabled = false; }
  }
  $("#btn-rast").addEventListener("click", (e) => enviar("mamute/comandos/rastreador", {
    intervalo_s: Number(document.querySelector('input[name="intervalo"]:checked').value),
    led: $("#c-led").checked
  }, "Comando enviado ao rastreador", e.currentTarget));
  $("#btn-pain").addEventListener("click", (e) => enviar("mamute/comandos/painel", {
    ponto: document.querySelector('input[name="ponto-painel"]:checked').value,
    raio_m: Math.min(2000, Math.max(20, Number(raio.value) || 150)),
    mensagem: ascii($("#c-msg").value)
  }, "Comando enviado ao painel", e.currentTarget));
  $("#btn-salvar").addEventListener("click", async (e) => {
    const id = editando, p = editados[id], b = e.currentTarget;
    b.disabled = true;
    try {
      await set(ref(db, "pontos/" + id), { nome: NOME_COMPLETO[id], lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) });
      salvos[id] = { ...salvos[id], lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) };
      sairEdicao();
      toast("Ponto salvo: " + p.nome);
    } catch (err) { toast(traduzirErro(err), true); }
    finally { b.disabled = false; }
  });
}

window.addEventListener("resize", () => mapa && mapa.invalidateSize());
