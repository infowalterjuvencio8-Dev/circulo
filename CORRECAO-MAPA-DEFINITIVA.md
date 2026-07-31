# Correcção definitiva do mapa — versão 5.4

A página agora usa um carregador redundante:

1. tenta os ficheiros locais em `/vendor/leaflet`;
2. tenta o CDN oficial `unpkg`;
3. tenta `cdnjs` como segunda alternativa;
4. carrega o cliente Socket.IO pela rota nativa `/socket.io/socket.io.js`.

No Render use:

- Build Command: `npm install && npm run render-build`
- Start Command: `npm start`

Depois escolha **Clear build cache & deploy** e abra `/reset-cache.html`.
