# Guia rápido — Render e APK

## A. Colocar o backend online

1. Crie um repositório privado no GitHub.
2. Envie todos os ficheiros desta pasta.
3. No Render, escolha **New > Blueprint** e seleccione o repositório.
4. Confirme o serviço definido em `render.yaml`.
5. Aguarde o estado **Live**.
6. Copie a URL HTTPS, por exemplo `https://circulo-c906.onrender.com`.
7. Confirme no navegador: `https://SUA-URL/api/health`.

> A persistência em JSON exige o disco de 1 GB previsto no Blueprint. Não converta o serviço para o plano gratuito sem antes migrar os dados para uma base persistente.

## B. Definir o servidor do APK

Abra `mobile.config.json` e troque:

```json
"apiUrl": "https://circulo-c906.onrender.com"
```

Também pode deixar o endereço por configurar: o APK possui uma janela para introduzir e testar a URL do Render.

## C. Criar o APK no Windows

1. Instale Node.js 22+.
2. Instale Android Studio e o Android SDK.
3. Execute `preparar-android.bat`.
4. Depois execute `gerar-apk-debug.bat`.
5. O APK ficará em:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

## D. Testar entre dois telemóveis

1. Instale o mesmo APK nos dois aparelhos.
2. Configure a mesma URL do Render.
3. Crie contas diferentes.
4. Entre no mesmo círculo por código.
5. Autorize localização precisa, localização em segundo plano e notificações.
6. Retire a aplicação da optimização agressiva de bateria.
7. Active a localização nos dois aparelhos.

## E. Gerar APK pelo GitHub

O ficheiro `.github/workflows/android-debug.yml` permite gerar o APK no GitHub Actions. Execute o workflow **Gerar APK Android** e informe a URL HTTPS do Render no campo `api_url`.


## Se o mapa mostrar “Mapa indisponível offline”

Publique a versão 5.4, faça `Clear build cache & deploy` e depois abra:

```text
https://circulo-c906.onrender.com/reset-cache.html
```

Os assets do Leaflet e Socket.IO agora são preparados automaticamente.
