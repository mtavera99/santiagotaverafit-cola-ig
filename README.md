# santiagotaverafit · cola de Instagram en la nube
GitHub Actions publica en IG los reels de `cola.tsv` cuando llega su hora. Textos en `textos.json`. Secretos: META_PAGE_TOKEN, META_IG_ID.

- Video: el original `<slug>.mp4` del release **videos** de este repo, subido en binario a IG. Si falta, usa la copia de FB (720p, baja calidad).
  Instagram no acepta la URL de FB como `video_url` (error 2207076).
- Portada: la preferida del reel programado en FB. Si IG la rechaza, publica sin portada.
- Lote nuevo: `gh release upload videos renders/<slug>.mp4 -R mtavera99/santiagotaverafit-cola-ig`, más las filas en `cola.tsv` y los textos en `textos.json`.
