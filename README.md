# Círculo360 5.4 — Render + APK

> **Correcção do mapa no Render:** esta versão prepara automaticamente Leaflet e Socket.IO após `npm install`, no arranque do servidor e por rotas directas de fallback. Consulte `CORRECAO-MAPA-RENDER.md`.

## Domínio oficial desta versão

Esta versão já está configurada para:

```text
https://circulo-c906.onrender.com
```

O domínio foi aplicado ao backend, CORS, Socket.IO, `render.yaml`, `mobile.config.json` e à migração de URL do APK.

## Correcção 5.1 — origem não autorizada no Render

A versão 5.1 inclui automaticamente a origem pública fornecida pelo Render através de `RENDER_EXTERNAL_URL`. Também aceita a origem efectiva do próprio pedido quando o frontend e a API estão no mesmo serviço, além das origens nativas `capacitor://localhost`, `ionic://localhost`, `http://localhost` e `https://localhost`.

Depois de enviar esta versão ao repositório, faça um novo deploy no Render. Para um domínio personalizado separado, defina `PUBLIC_APP_URL` ou acrescente o domínio exacto em `CORS_ORIGINS`.


Esta versão separa correctamente o sistema em duas partes:

1. **Servidor Node.js no Render**: contas, círculos, localizações, lugares, alertas, mensagens, viagens e WebSocket.
2. **Aplicação Android com Capacitor**: interface incorporada no APK, GPS nativo e ligação HTTPS/WSS ao servidor.

Todos os telemóveis que utilizarem a mesma URL do Render podem criar contas diferentes, entrar no mesmo círculo e partilhar dados em tempo real.

## O que foi preparado

- backend Express/Socket.IO compatível com Render;
- `PORT`, `TRUST_PROXY`, HTTPS externo e WebSocket;
- CORS autorizado para `capacitor://localhost`;
- base JSON numa pasta configurável por `DATA_DIR`;
- gravação atómica e cópia `database.json.bak`;
- Blueprint `render.yaml` com disco persistente;
- front-end com URL de API configurável;
- tela no APK para trocar o servidor sem recompilar;
- fila local para localizações enviadas quando a Internet voltar;
- Capacitor 8 e Android 7+ (API 24+);
- ponte nativa compilada com esbuild para os plugins Capacitor;
- GPS nativo em primeiro plano;
- localização em segundo plano com `@capgo/background-geolocation`;
- entrega nativa directa ao Render, mesmo quando o WebView fica suspenso;
- credencial própria por instalação Android, revogável no logout;
- notificação persistente durante a partilha em segundo plano;
- scripts para criar o projecto Android e gerar APK debug;
- Leaflet, OpenStreetMap e Socket.IO empacotados localmente no APK.

## Estrutura

```text
public/                 aplicação web servida pelo Node.js
mobile/www/             versão copiada para dentro do APK
server.js               API e Socket.IO
lib/json-store.js       persistência JSON
render.yaml             configuração do Render
mobile.config.json      URL e opções do APK
capacitor.config.json   configuração nativa
scripts/                preparação e compilação Android
mobile/native-bridge.entry.js  ponte dos plugins nativos
```

# 1. Publicar o servidor no Render

## Opção recomendada: Blueprint

1. Crie um repositório GitHub e envie todo o conteúdo desta pasta.
2. No Render, escolha **New > Blueprint**.
3. Seleccione o repositório.
4. O Render detectará `render.yaml`.
5. Confirme a criação do serviço e do disco.

O Blueprint utiliza um serviço **Starter** com disco de 1 GB montado em:

```text
/var/data
```

A base será guardada em:

```text
/var/data/database.json
```

O Render criará automaticamente uma chave `JWT_SECRET` segura.

## Importante sobre o plano gratuito

A base actual é JSON. No plano gratuito do Render o sistema de ficheiros é temporário e não há disco persistente. Contas, círculos e localizações podem desaparecer quando o serviço reiniciar, for actualizado ou entrar em suspensão.

Para usar JSON de forma real, escolha um serviço pago com **Persistent Disk**. Caso queira usar o plano gratuito posteriormente, será necessário migrar a base para uma base externa persistente.

## Configuração manual no Render

Use estes valores:

```text
Runtime: Node
Build Command: npm install && npm run render-build
Start Command: npm start
Health Check Path: /api/health
```

Variáveis:

```text
NODE_ENV=production
TRUST_PROXY=true
DATA_DIR=/var/data
TOKEN_DAYS=30
CORS_ORIGINS=capacitor://localhost,http://localhost,https://localhost
```

Crie uma variável secreta `JWT_SECRET` com pelo menos 32 caracteres.

Adicione um disco:

```text
Mount Path: /var/data
Size: 1 GB
```

Após o deploy, terá uma URL semelhante a:

```text
https://circulo-c906.onrender.com
```

Teste:

```text
https://circulo-c906.onrender.com/api/health
```

# 2. Configurar o APK

Abra `mobile.config.json` e altere:

```json
{
  "apiUrl": "https://circulo-c906.onrender.com"
}
```

Também é possível deixar o endereço de exemplo. No primeiro arranque, o APK mostrará **Configurar servidor Render**, permitindo inserir e testar a URL sem recompilar.

Todos os dispositivos precisam apontar para o mesmo servidor.

# 3. Preparar Android

Requisitos actuais do Capacitor 8:

- Node.js 22 ou superior;
- Android Studio 2025.2.1 ou superior;
- Android SDK API 24 ou superior;
- Internet na primeira instalação para descarregar dependências e Gradle.

No Windows, execute:

```text
preparar-android.bat
```

Esse ficheiro executa:

```bash
npm install
npm run android:init
npx cap open android
```

O projecto será criado na pasta `android/` e abrirá no Android Studio.

# 4. Gerar APK debug

Execute:

```text
gerar-apk-debug.bat
```

O APK será criado em:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

Também pode usar:

```bash
npm run android:debug
```

# 5. Actualizar o APK após mudanças

Depois de alterar HTML, CSS ou JavaScript:

```bash
npm run android:sync
```

Depois abra o Android Studio:

```bash
npx cap open android
```

# 6. APK de produção

```bash
npm run android:release
```

Esse comando gera inicialmente um APK release não assinado. Para distribuição pública, crie e proteja um keystore no Android Studio e configure a assinatura. Nunca envie o ficheiro `.jks` nem as senhas para o GitHub.

# Localização em segundo plano

Quando a partilha está activa no APK:

- o Android apresenta uma notificação persistente;
- a localização continua a ser recolhida com a aplicação minimizada ou o ecrã bloqueado;
- o plugin envia a posição directamente ao endpoint HTTPS do Render, sem depender do JavaScript estar activo;
- o JavaScript também mantém uma fila local como redundância quando a aplicação está aberta;
- o servidor actualiza todos os círculos activos do utilizador;
- cada instalação recebe uma credencial de localização própria, com validade limitada e revogação ao terminar sessão.

O Android pode limitar aplicações em segundo plano conforme a marca e as definições de bateria. Para maior fiabilidade, o utilizador deve permitir localização **Sempre**, permitir notificações e retirar o Círculo360 da optimização agressiva de bateria.

Para publicação na Google Play, o uso de localização em segundo plano exige justificação clara, política de privacidade e aprovação da funcionalidade principal. Para distribuição interna por APK, as permissões continuam a ser apresentadas pelo Android.

No Android, o serviço nativo pode continuar após a aplicação ser removida dos recentes. Porém, uma aplicação **forçada a parar** manualmente nas definições do Android não pode executar novamente até ser aberta pelo utilizador.

# Segurança e privacidade

- senhas são guardadas como hashes bcrypt;
- tokens JWT ficam apenas no dispositivo;
- comunicação pública usa HTTPS/WSS do Render;
- a localização é visível apenas para membros autenticados do círculo;
- o APK permite trocar a URL do servidor, mas rejeita HTTP público;
- a chave JWT e keystore não devem ser versionados;
- a partilha em segundo plano deve ser explicada claramente na política de privacidade e na ficha da Play Store.

# Comandos úteis

```bash
npm install
npm start
npm run https
npm run check
npm run mobile:prepare
npm run android:init
npm run android:sync
npm run android:open
npm run android:debug
npm run android:release
```

# Referências técnicas

- Render Web Services: https://render.com/docs/web-services
- Render WebSockets: https://render.com/docs/websocket
- Render Persistent Disks: https://render.com/docs/disks
- Capacitor Android: https://capacitorjs.com/docs/android
- Capacitor Environment Setup: https://capacitorjs.com/docs/getting-started/environment-setup
- Capgo Background Geolocation: https://capgo.app/docs/plugins/background-geolocation/
