#!/usr/bin/env node
// Cola de Instagram en la nube (GitHub Actions). No necesita los videos: los toma del reel
// ya programado en Facebook (campo `source`) y usa su portada preferida como cover_url.
// cola.tsv: fecha (hora Colombia) <TAB> fb_video_id <TAB> slug <TAB> estado ("pendiente" | "publicado …" | "error …")
// textos.json: { slug: "caption" }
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

async function publicar(fbId, caption) {
  const v = await api('GET', `${G}/${fbId}?fields=source`);
  if (!v.source) throw new Error('el video de FB no tiene source');
  const th = await api('GET', `${G}/${fbId}/thumbnails?fields=uri,is_preferred`).catch(() => ({ data: [] }));
  const cover = (th.data || []).find(t => t.is_preferred)?.uri;
  if (SECO) return `SECO ok (video ${v.source.length} car., portada ${cover ? 'sí' : 'no'})`;
  const cuerpo = { media_type: 'REELS', video_url: v.source, caption, share_to_feed: true };
  if (cover) cuerpo.cover_url = cover;
  const c = await api('POST', `${G}/${IG}/media`, cuerpo);
  for (let i = 0; i < 72; i++) { // hasta ~6 min procesando
    await sleep(5000);
    const st = await api('GET', `${G}/${c.id}?fields=status_code,status`);
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new Error('IG procesando: ' + (st.status || st.status_code));
  }
  const p = await api('POST', `${G}/${IG}/media_publish`, { creation_id: c.id });
  const info = await api('GET', `${G}/${p.id}?fields=permalink`);
  return info.permalink;
}

(async () => {
  if (!TOKEN || !IG) throw new Error('Faltan META_PAGE_TOKEN / META_IG_ID');
  const yo = await api('GET', `${G}/${IG}?fields=username`); console.log(`IG @${yo.username}: token OK`);
  const lineas = fs.readFileSync(COLA, 'utf8').split('\n');
  let cambios = 0;
  for (let i = 0; i < lineas.length; i++) {
    const c = lineas[i].split('\t');
    if (lineas[i].startsWith('#') || c.length < 4 || c[3] !== 'pendiente') continue;
    const hora = new Date(c[0].replace(' ', 'T') + ':00-05:00');
    if (hora > AHORA()) continue;
    const ahora = new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota' });
    if (AHORA() - hora > MAX_H * 3600e3) { c[3] = `error ${ahora} (vencido, no se publicó)`; console.log(`⏭️ ${c[2]} vencido`); }
    else {
      const caption = TEXTOS[c[2]]; if (!caption) { console.log(`❌ ${c[2]}: sin texto en textos.json`); continue; }
      console.log(`[${ahora}] IG → ${c[2]} (FB ${c[1]})`);
      try {
        const r = await publicar(c[1], caption); console.log('  ✅ ' + r);
        if (SECO) continue;
        c[3] = `publicado ${ahora} ${r}`;
      } catch (e) {
        console.log('  ❌ ' + e.message);
        // errores transitorios: se reintenta en la siguiente corrida; los demás quedan marcados
        if (!/fetch failed|ETIMEDOUT|ECONNRESET|Request processing failed|unexpected|try again|temporar/i.test(e.message)) c[3] = `error ${ahora} ${e.message.slice(0, 120)}`;
      }
    }
    lineas[i] = c.join('\t'); cambios++;
  }
  if (cambios) fs.writeFileSync(COLA, lineas.join('\n'));
  console.log(cambios ? `${cambios} fila(s) actualizadas` : 'Nada por publicar');
})().catch(e => { console.error(e.message); process.exit(1); });
