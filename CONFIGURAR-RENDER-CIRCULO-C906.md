# Configuração exacta do Render

Domínio oficial:

```text
https://circulo-c906.onrender.com
```

## Variáveis no Render

Abra **Environment** no serviço `circulo-c906` e confirme:

```env
NODE_ENV=production
TRUST_PROXY=true
PUBLIC_APP_URL=https://circulo-c906.onrender.com
CORS_ORIGINS=https://circulo-c906.onrender.com,capacitor://localhost,ionic://localhost,http://localhost,https://localhost
DATA_DIR=/var/data
```

Não coloque uma barra `/` no final de `PUBLIC_APP_URL` ou nas origens de `CORS_ORIGINS`.

## Depois de enviar os ficheiros

1. Faça commit e push para o repositório ligado ao Render.
2. No Render, escolha **Manual Deploy**.
3. Escolha **Clear build cache & deploy**.
4. Abra `https://circulo-c906.onrender.com/api/health`.
5. Confirme que a versão apresentada é `5.2.0`.
6. Recarregue a página com `Ctrl + F5` ou abra `/reset-cache.html`.

O domínio está também fixado directamente no backend. Portanto, após o deploy da versão 5.2.0, o cadastro pelo site e pelo APK será autorizado mesmo que `RENDER_EXTERNAL_URL` não seja lido.
