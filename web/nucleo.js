// Partes compartilhadas entre a tela pública e o admin.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";

export const configurado = !!firebaseConfig && !String(firebaseConfig.apiKey || "").startsWith("COLE");

let app = null, db = null, auth = null;
if (configurado) {
  app = initializeApp(firebaseConfig);
  db = getDatabase(app);
  auth = getAuth(app);
}
export { db, auth };

export const PONTOS_PADRAO = {
  portaria: { nome: "Portaria", lat: -21.2275, lng: -44.9790 },
  cantina:  { nome: "Cantina",  lat: -21.2293, lng: -44.9752 }
};
export const NOME_COMPLETO = { portaria: "Portaria principal", cantina: "Cantina central" };
export const CENTRO_CAMPUS = [-21.2284, -44.9771];
export const SEM_SINAL_S = 30;
export const ESP_ONLINE_MS = 40000;

export const copiaPontos = () => JSON.parse(JSON.stringify(PONTOS_PADRAO));

/** Mescla os pontos salvos no banco (só lat/lng) sobre os padrões. */
export function mesclarPontos(salvos) {
  const p = copiaPontos();
  Object.keys(salvos || {}).forEach((id) => {
    const v = salvos[id];
    if (p[id] && v && typeof v.lat === "number" && typeof v.lng === "number") p[id] = { ...p[id], lat: v.lat, lng: v.lng };
  });
  return p;
}

export function distM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dphi = (b.lat - a.lat) * rad, dl = (b.lng - a.lng) * rad;
  const h = Math.sin(dphi / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
export function fmtDist(m) {
  return m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1).replace(".", ",")} km`;
}
export function fmtIdade(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h`;
}
export function traduzirErro(e) {
  const c = String((e && (e.code || e.message)) || e);
  if (c.includes("PERMISSION_DENIED") || c.includes("permission")) return "Sem permissão. Confira o UID do admin nas regras do banco.";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found") || c.includes("invalid-email")) return "E-mail ou senha incorretos.";
  if (c.includes("too-many-requests")) return "Muitas tentativas. Aguarde um pouco.";
  if (c.includes("network")) return "Sem conexão com a internet.";
  return "Não foi possível concluir: " + c;
}

export const reduzMovimento = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Marca o fundo branco do controle segmentado na opção marcada (com efeito mola). */
export function ligarSegmentado(el) {
  const fundo = el.querySelector(".fundo");
  const mover = () => {
    const marcado = el.querySelector("input:checked");
    if (!marcado || !fundo) return;
    const rot = marcado.nextElementSibling;
    fundo.style.width = rot.offsetWidth + "px";
    fundo.style.transform = `translateX(${rot.offsetLeft}px)`;
  };
  el.addEventListener("change", mover);
  new ResizeObserver(mover).observe(el);
  requestAnimationFrame(mover);
  document.fonts?.ready.then(mover);
  return mover;
}

export const SVG_ONIBUS = "assets/onibus.svg";

export function htmlParada(nome, sel, sufixo = "") {
  return `<div class="parada${sel ? " sel" : ""}"><span class="parada-pino"><img class="nao" src="assets/pino.svg" alt=""><img class="sel" src="assets/pino-sel.svg" alt=""></span><span class="parada-nome">${nome}${sufixo}</span></div>`;
}

export function htmlOnibus() {
  return `<div class="onibus" id="icone-onibus"><span class="onibus-onda"><img src="assets/onda.svg" alt=""></span><span class="onibus-corpo"><img src="assets/onibus.svg" alt=""></span></div>`;
}
