# Correcção de origem não autorizada no Render

1. Envie os ficheiros desta versão para o mesmo repositório usado no Render.
2. Faça commit e push.
3. No Render, abra o serviço e escolha **Manual Deploy → Deploy latest commit**.
4. Aguarde o estado **Live**.
5. Abra `https://circulo-c906.onrender.com/api/health`; deve mostrar a versão `5.3.0`.
6. Recarregue a aplicação e tente criar a conta novamente.

O backend agora adiciona automaticamente `RENDER_EXTERNAL_URL` à lista CORS e reconhece pedidos feitos pelo próprio domínio do serviço.

Para domínio personalizado, adicione no Render:

```env
PUBLIC_APP_URL=https://seu-dominio.com
```

Ou inclua vários domínios separados por vírgula:

```env
CORS_ORIGINS=https://seu-dominio.com,capacitor://localhost,ionic://localhost,http://localhost,https://localhost
```
