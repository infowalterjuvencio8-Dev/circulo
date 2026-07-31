# Correcção do mapa no Render — versão 5.4

O erro ocorria porque o servidor procurava estes ficheiros dentro de `public/vendor`, mas o comando de build configurado no painel do Render era apenas `npm install`:

- `public/vendor/leaflet/leaflet.css`
- `public/vendor/leaflet/leaflet.js`
- `public/vendor/socket.io/socket.io.min.js`

A versão 5.4 possui três níveis de protecção:

1. `postinstall` copia automaticamente os assets depois de qualquer `npm install`.
2. O servidor tenta preparar os assets novamente quando inicia, mesmo com `node server.js`.
3. Se a cópia não for possível, as rotas `/vendor/...` servem directamente os ficheiros instalados em `node_modules`.

## Publicar a correcção

Substitua os ficheiros do repositório por esta versão e execute:

```bash
git add .
git commit -m "Corrigir assets Leaflet e Socket.IO no Render"
git push origin main
```

No Render, abra o serviço e escolha:

`Manual Deploy → Clear build cache & deploy`

## Configurações recomendadas no Render

Build Command:

```text
npm install
```

Start Command:

```text
node server.js
```

Esses comandos agora funcionam. Também pode usar:

Build Command:

```text
npm install && npm run render-build
```

Start Command:

```text
npm start
```

## Verificação

Depois do deploy, abra:

```text
https://circulo-c906.onrender.com/api/health
```

A versão deve ser `5.5.0`.

Depois confirme estes endereços no navegador:

```text
https://circulo-c906.onrender.com/vendor/leaflet/leaflet.css
https://circulo-c906.onrender.com/vendor/leaflet/leaflet.js
https://circulo-c906.onrender.com/vendor/socket.io/socket.io.min.js
```

Eles devem abrir sem `404`, `ENOENT` ou página HTML.

Por fim, limpe a versão antiga do Service Worker:

```text
https://circulo-c906.onrender.com/reset-cache.html
```
