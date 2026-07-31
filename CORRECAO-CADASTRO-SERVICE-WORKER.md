# Correcção do cadastro e Service Worker — Círculo360 5.5

O erro `Response body is already used` acontecia porque o Service Worker entregava uma resposta ao navegador e tentava cloná-la depois. Isso impedia `app.js` de terminar o arranque, mantendo “A verificar o servidor…” e deixando os botões sem eventos.

## Alterações

- resposta clonada antes de ser entregue ao navegador;
- nenhum `respondWith()` devolve `undefined`;
- APIs e Socket.IO não passam pelo cache;
- recuperação automática dos Service Workers 5.3/5.4;
- cadastro e login carregam antes de Leaflet/Socket.IO;
- mapa e tempo real são recursos opcionais e carregados em paralelo;
- `app.js` inicia mesmo quando é carregado depois de `DOMContentLoaded`.

## Render

Build Command: `npm install && npm run render-build`

Start Command: `npm start`

Depois use **Clear build cache & deploy** e abra `/reset-cache.html` uma vez.
