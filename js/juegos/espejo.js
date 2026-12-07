// ============================================================
// 📺 Ver en celulares: la pantalla donde se juega se transmite en vivo a los celulares que escanean el QR.
// Los celulares solo MIRAN (no juegan): sirve para que todos vean bien el juego aunque estén lejos
// de la pantalla. Funciona con todos los juegos, porque se copia lo que se ve en #juego.
// Usa Supabase Realtime (broadcast + presence): no guarda nada en la base de datos.
//
// Anfitrión: compartirPantalla({ cont, barra, nombre })  → { url, codigo, cerrar, alCambiarGente }
// Celular:   verPantalla(codigo, { cont, barra, nombre }) (juegos.html?ver=CODIGO)
// ============================================================

const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const nuevoCodigo = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => LETRAS[b % LETRAS.length]).join('');
const nombreCanal = (codigo) => `ver-juego-${codigo}`;
let api = null;
async function sb() { if (!api) api = await import('../comun.js'); return api.supabase; }

// Las imágenes incrustadas (data:image…) pesan mucho: viajan una sola vez y en el HTML van como una marca.
const RE_IMG = /data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+/g;

// ---------------------------------------------------------------- ANFITRIÓN
export async function compartirPantalla({ cont, barra, nombre }) {
  const supabase = await sb();
  const codigo = nuevoCodigo();
  const url = `${location.origin}${location.pathname}?ver=${codigo}`;
  const ch = supabase.channel(nombreCanal(codigo), { config: { broadcast: { self: false, ack: false }, presence: { key: 'pantalla' } } });
  let ultimo = {}, imgsEnviadas = new Set(), tEnvio = null, ultimoEnvio = 0, cerrado = false;
  let alGente = () => {};
  const imgs = new Map();   // data URL → marca

  const sinImagenes = (html) => html.replace(RE_IMG, (u) => {
    if (!imgs.has(u)) imgs.set(u, `__img${imgs.size}__`);
    return imgs.get(u);
  });
  const foto = () => {
    const reloj = document.querySelector('body > .reloj-turno');
    return {
      j: sinImagenes(cont.innerHTML),
      c: cont.className,
      b: barra && !barra.hidden ? barra.innerHTML : '',
      bc: barra ? barra.className : '',
      r: reloj ? reloj.outerHTML : '',
      t: nombre ? nombre.textContent : ''
    };
  };
  const enviar = (todo = false) => {
    if (cerrado) return;
    clearTimeout(tEnvio); tEnvio = null;
    ultimoEnvio = Date.now();
    const f = foto(), cambios = {};
    for (const k of Object.keys(f)) if (todo || f[k] !== ultimo[k]) cambios[k] = f[k];
    // imágenes nuevas (o todas, si llegó alguien)
    const nuevas = {};
    for (const [u, marca] of imgs) if (todo || !imgsEnviadas.has(marca)) { nuevas[marca] = u; imgsEnviadas.add(marca); }
    if (Object.keys(nuevas).length) cambios.imgs = nuevas;
    if (!Object.keys(cambios).length) return;
    ultimo = f;
    ch.send({ type: 'broadcast', event: 'foto', payload: { ...cambios, todo } }).catch(() => {});
  };
  // como mucho unas 4 veces por segundo
  const programar = () => {
    if (tEnvio || cerrado) return;
    tEnvio = setTimeout(() => enviar(), Math.max(0, 250 - (Date.now() - ultimoEnvio)));
  };
  const obs = new MutationObserver(programar);
  const mirar = (el) => el && obs.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
  mirar(cont); mirar(barra); mirar(nombre);
  obs.observe(document.body, { childList: true });   // el reloj del turno aparece y desaparece en <body>
  const tRefresco = setInterval(() => enviar(true), 6000);   // por si se perdió algún mensaje

  const contar = () => alGente(Object.keys(ch.presenceState()).filter(k => k !== 'pantalla').length);
  ch.on('broadcast', { event: 'hola' }, () => enviar(true))
    .on('presence', { event: 'sync' }, contar)
    .subscribe(async (estado) => {
      if (estado === 'SUBSCRIBED') { await ch.track({ rol: 'pantalla' }).catch(() => {}); enviar(true); }
    });

  return {
    codigo, url,
    alCambiarGente(fn) { alGente = fn; contar(); },
    cerrar() {
      if (cerrado) return;
      ch.send({ type: 'broadcast', event: 'fin', payload: {} }).catch(() => {});
      cerrado = true;
      obs.disconnect(); clearInterval(tRefresco); clearTimeout(tEnvio);
      setTimeout(() => supabase.removeChannel(ch).catch(() => {}), 400);
    }
  };
}

// ---------------------------------------------------------------- CELULAR (solo mira)
export async function verPantalla(codigo, { cont, barra, nombre, volverA = 'index.html' }) {
  document.body.classList.add('espectador');
  cont.innerHTML = espera('📺', 'Conectando con la pantalla…', 'En un momento verás el juego aquí.');
  let supabase;
  try { supabase = await sb(); }
  catch { cont.innerHTML = espera('📡', 'Sin conexión', 'Revisa tu internet y vuelve a escanear el QR.'); return; }
  const ch = supabase.channel(nombreCanal(codigo), { config: { broadcast: { self: false }, presence: { key: 'v' + Math.random().toString(36).slice(2, 10) } } });
  const imgs = {};
  const actual = { j: '', c: '', b: '', bc: '', r: '', t: '' };
  const capaReloj = document.createElement('div');
  document.body.appendChild(capaReloj);
  let recibido = false, hayPantalla = false, festejado = false;

  const conImagenes = (html) => html.replace(/__img\d+__/g, (m) => imgs[m] || '');
  const pintar = () => {
    if (actual.t && nombre) nombre.textContent = `📺 ${actual.t.replace(/^📺\s*/, '')}`;
    if (barra) { barra.hidden = !actual.b; barra.className = actual.bc || 'barra-tiempo'; if (actual.b) morph(barra, actual.b); }
    capaReloj.innerHTML = actual.r || '';
    if (!/\bjugando\b/.test(actual.c) && !actual.j.includes('class="final')) {
      cont.className = 'zona-juego';
      cont.innerHTML = espera('🎮', 'Esperando que empiece el juego', 'Cuando empiecen, lo verás aquí en vivo.');
      return;
    }
    cont.className = actual.c;
    morph(cont, conImagenes(actual.j));
    // festejo cuando aparece un cartel de "¡Correcto!" o la pantalla final
    const fiesta = !!cont.querySelector('.cartel.bien, .final');
    if (fiesta && !festejado && window.confetti) window.confetti({ particleCount: 90, spread: 70, origin: { y: .6 } });
    festejado = fiesta;
  };
  ch.on('broadcast', { event: 'foto' }, ({ payload }) => {
    if (payload.imgs) Object.assign(imgs, payload.imgs);
    for (const k of Object.keys(actual)) if (k in payload) actual[k] = payload[k];
    recibido = true; hayPantalla = true;
    pintar();
  })
    .on('broadcast', { event: 'fin' }, () => {
      hayPantalla = false;
      cont.className = 'zona-juego';
      cont.innerHTML = espera('👋', 'La pantalla dejó de compartir', 'Gracias por mirar.', volverA);
      capaReloj.innerHTML = ''; if (barra) barra.hidden = true;
    })
    .on('presence', { event: 'sync' }, () => {
      const hay = Object.keys(ch.presenceState()).includes('pantalla');
      if (!hay && recibido && hayPantalla) {
        cont.className = 'zona-juego';
        cont.innerHTML = espera('⏸', 'La pantalla se desconectó', 'Si vuelven a compartir, se verá aquí solo.');
        hayPantalla = false;
      }
      if (hay && !hayPantalla) ch.send({ type: 'broadcast', event: 'hola', payload: {} }).catch(() => {});
    })
    .subscribe(async (estado) => {
      if (estado === 'SUBSCRIBED') {
        await ch.track({ rol: 'mira' }).catch(() => {});
        ch.send({ type: 'broadcast', event: 'hola', payload: {} }).catch(() => {});
        setTimeout(() => { if (!recibido) cont.innerHTML = espera('🔎', 'No encontramos la pantalla', 'Pide que vuelvan a mostrar el QR de “Ver en celulares” y escanéalo de nuevo.', volverA); }, 9000);
      }
    });
}

const esc = (t) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function espera(ico, titulo, texto, volver = '') {
  return `<div class="tabla-juego center espejo-espera"><div class="espejo-ico">${ico}</div><h2>${esc(titulo)}</h2><p class="ordena-pista">${esc(texto)}</p>
    ${volver ? `<a class="b3 azul" href="${esc(volver)}" style="display:inline-block; text-decoration:none; margin-top:10px;">Ir a los juegos</a>` : ''}</div>`;
}

// Actualiza el DOM con el HTML nuevo cambiando solo lo distinto (así no parpadea ni repite animaciones)
function morph(dest, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  hijos(dest, tpl.content);
}
function hijos(a, b) {
  const an = [...a.childNodes], bn = [...b.childNodes];
  bn.forEach((y, i) => { const x = an[i]; if (!x) a.appendChild(y); else nodo(a, x, y); });
  for (let i = an.length - 1; i >= bn.length; i--) an[i].remove();
}
function nodo(padre, x, y) {
  if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName) { padre.replaceChild(y, x); return; }
  if (x.nodeType !== 1) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; return; }
  for (const at of [...x.attributes]) if (!y.hasAttribute(at.name)) x.removeAttribute(at.name);
  for (const at of y.attributes) if (x.getAttribute(at.name) !== at.value) x.setAttribute(at.name, at.value);
  hijos(x, y);
}
