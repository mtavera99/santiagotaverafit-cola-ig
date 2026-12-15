#!/usr/bin/env node
// Cola de Instagram en la nube (GitHub Actions). No necesita los videos: los toma del reel
// ya programado en Facebook (campo `source`), lo baja y lo sube en binario a IG; portada = la preferida de FB.
// cola.tsv: fecha (hora Colombia) <TAB> fb_video_id <TAB> slug <TAB> estado ("pendiente" | "publicado …" | "error …")
// textos.json: { slug: "caption" }
// Videos: release "videos" del repo con <slug>.mp4 (si falta, usa la copia 720p de FB).
// Env: META_PAGE_TOKEN, META_IG_ID. Opcional: SECO=1 (no publica), MAX_RETRASO_H (por defecto 8).
const fs = require('fs'), path = require('path');
const V = 'v23.0', G = `https://graph.facebook.com/${V}`;
const TOKEN = process.env.META_PAGE_TOKEN, IG = process.env.META_IG_ID, SECO = !!process.env.SECO;
const COLA = path.join(__dirname, 'cola.tsv'), TEXTOS = JSON.parse(fs.readFileSync(path.join(__dirname, 'textos.json'), 'utf8'));
const MAX_H = Number(process.env.MAX_RETRASO_H || 8);
const AHORA = () => process.env.AHORA ? new Date(process.env.AHORA) : new Date(); // AHORA solo para pruebas
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(method, url, body) {
  const u = new URL(url); if (method === 'GET') u.searchParams.set('access_token', TOKEN);
  const r = await fetch(u, method === 'GET' ? {} : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, access_token: TOKEN }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`${method} ${u.pathname}: ${j.error?.message || r.status}`);
  return j;
}

async function contenedor(caption, cover, buf) {
  const cuerpo = { media_type: 'REELS', upload_type: 'resumable', caption, share_to_feed: true };
  if (cover) cuerpo.cover_url = cover;
  const c = await api('POST', `${G}/${IG}/media`, cuerpo);
  const up = await fetch(c.uri || `https://rupload.facebook.com/ig-api-upload/${V}/${c.id}`, { method: 'POST', headers: { Authorization: `OAuth ${TOKEN}`, offset: '0', file_size: String(buf.length) }, body: buf });
  const uj = await up.json().catch(() => ({}));
  if (!up.ok || uj.success === false) throw new Error('subida IG: ' + (uj.debug_info?.message || uj.error?.message || up.status));
  for (let i = 0; i < 72; i++) { // hasta ~6 min procesando
    await sleep(5000);
    const st = await api('GET', `${G}/${c.id}?fields=status_code,status`);
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new Error('IG procesando: ' + (st.status || st.status_code));
  }
  return c;
}

async function videoRelease(slug) {
  const GH = process.env.GH_TOKEN, REPO = process.env.GITHUB_REPOSITORY;
  if (!GH || !REPO) return null;
  const h = { Authorization: `Bearer ${GH}`, 'X-GitHub-Api-Version': '2022-11-28' };
  const rel = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/videos`, { headers: h }).then(r => r.ok ? r.json() : null);
  const a = rel?.assets?.find(x => x.name === `${slug}.mp4`);
  if (!a) return null;
  const r = await fetch(a.url, { headers: { ...h, Accept: 'application/octet-stream' } });
  if (!r.ok) throw new Error('bajando original del release: ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}

async function publicar(fbId, caption, slug) {
  const v = await api('GET', `${G}/${fbId}?fields=source`);
  if (!v.source) throw new Error('el video de FB no tiene source');
  const th = await api('GET', `${G}/${fbId}/thumbnails?fields=uri,is_preferred`).catch(() => ({ data: [] }));
  const cover = (th.data || []).find(t => t.is_preferred)?.uri;
  if (SECO) return `SECO ok (video ${v.source.length} car., portada ${cover ? 'sí' : 'no'})`;
  // IG no acepta video_url de fbcdn (error 2207076): subimos el archivo en binario (resumable).
  // Preferimos el original 1080p del release "videos" del repo; la copia de FB es 720p de baja calidad.
  let buf = await videoRelease(slug);
  if (!buf) { console.log('  ⚠️ sin original en el release; uso la copia de FB (720p)');
    const r0 = await fetch(v.source); if (!r0.ok) throw new Error('bajando video de FB: ' + r0.status);
    buf = Buffer.from(await r0.arrayBuffer()); }
  // fallos de subida suelen ser transitorios: 3 intentos con portada antes de rendirse y publicar sin ella
  let c, err;
  for (let i = 1; i <= 3 && !c; i++) {
    c = await contenedor(caption, cover, buf).catch(e => { err = e; console.log(`  ⚠️ intento ${i} falló: ${e.message}`); return null; });
    if (!c && i < 3) await sleep(20000);
  }
  if (!c) { if (!cover) throw err; console.log('  ⚠️ reintento sin portada'); c = await contenedor(caption, null, buf); }
  if (process.env.SOLO_CONTENEDOR) return `contenedor listo ${c.id} (${(buf.length / 1e6).toFixed(1)} MB, portada ${cover ? 'sí' : 'no'})`;
  const p = await api('POST', `${G}/${IG}/media_publish`, { creation_id: c.id });
  const info = await api('GET', `${G}/${p.id}?fields=permalink`);
  return info.permalink;
}

// El cron de GitHub se atrasa o se salta corridas: si el próximo pendiente sale dentro de MAX_ESPERA_MIN,
// esta corrida espera adentro hasta la hora exacta y lo publica.
async function esperarProximo() {
  if (process.env.SOLO_CONTENEDOR || SECO) return;
  const max = Number(process.env.MAX_ESPERA_MIN || 0) * 60e3; if (!max) return;
  const horas = fs.readFileSync(COLA, 'utf8').split('\n').map(l => l.split('\t'))
    .filter(c => c.length >= 4 && !c[0].startsWith('#') && c[3] === 'pendiente')
    .map(c => new Date(c[0].replace(' ', 'T') + ':00-05:00').getTime());
  const ahora = AHORA().getTime();
  if (horas.some(h => h <= ahora)) return; // ya hay algo en hora
  const prox = Math.min(...horas.filter(h => h > ahora));
  if (!isFinite(prox)) return;
  const ms = Math.min(prox - ahora + 20e3, max); // si falta más de MAX_ESPERA, espero lo máximo y la cadena sigue en la próxima corrida
  console.log(`⏳ espero ${Math.round(ms / 60e3)} min (próximo reel en ${Math.round((prox - ahora) / 60e3)} min)`);
  await sleep(ms);
}

(async () => {
  if (!TOKEN || !IG) throw new Error('Faltan META_PAGE_TOKEN / META_IG_ID');
  const yo = await api('GET', `${G}/${IG}?fields=username`); console.log(`IG @${yo.username}: token OK`);
  await esperarProximo();
  // la espera puede durar horas: se trae la cola más reciente (ids de FB reemplazados, filas nuevas)
  try { require('child_process').execSync('git pull --rebase -q', { cwd: __dirname, stdio: 'inherit' }); } catch (e) { console.log('git pull falló, sigo con la cola local: ' + e.message); }
  const lineas = fs.readFileSync(COLA, 'utf8').split('\n');
  let cambios = 0;
  for (let i = 0; i < lineas.length; i++) {
    const c = lineas[i].split('\t');
    if (lineas[i].startsWith('#') || c.length < 4 || c[3] !== 'pendiente') continue;
    const hora = new Date(c[0].replace(' ', 'T') + ':00-05:00');
    const PRUEBA = !!process.env.SOLO_CONTENEDOR; // prueba: arma el contenedor del siguiente pendiente, sin publicar ni tocar la cola
    if (hora > AHORA() && !PRUEBA) continue;
    const ahora = new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota' });
    if (AHORA() - hora > MAX_H * 3600e3) { c[3] = `error ${ahora} (vencido, no se publicó)`; console.log(`⏭️ ${c[2]} vencido`); }
    else {
      const caption = TEXTOS[c[2]]; if (!caption) { console.log(`❌ ${c[2]}: sin texto en textos.json`); continue; }
      console.log(`[${ahora}] IG → ${c[2]} (FB ${c[1]})`);
      try {
        const r = await publicar(c[1], caption, c[2]); console.log('  ✅ ' + r);
        if (SECO || PRUEBA) break;
        c[3] = `publicado ${ahora} ${r}`;
      } catch (e) {
        console.log('  ❌ ' + e.message);
        if (PRUEBA) { process.exitCode = 1; break; }
        // errores transitorios: se reintenta en la siguiente corrida; los demás quedan marcados
        if (!/fetch failed|ETIMEDOUT|ECONNRESET|Request processing failed|unexpected|try again|temporar/i.test(e.message)) c[3] = `error ${ahora} ${e.message.slice(0, 120)}`;
      }
    }
    lineas[i] = c.join('\t'); cambios++;
  }
  if (cambios) fs.writeFileSync(COLA, lineas.join('\n'));
  console.log(cambios ? `${cambios} fila(s) actualizadas` : 'Nada por publicar');
  // cadena: si quedan pendientes, el workflow se relanza solo (no depende del cron de GitHub)
  const quedan = fs.readFileSync(COLA, 'utf8').split('\n').some(l => l.split('\t')[3] === 'pendiente');
  if (process.env.GITHUB_OUTPUT && quedan && !SECO && !process.env.SOLO_CONTENEDOR) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'seguir=1\n');
})().catch(e => { console.error(e.message); process.exit(1); });
