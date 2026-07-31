(() => {
  'use strict';

  const VERSION = '5.5.0';
  const LOAD_TIMEOUT_MS = 9000;

  function loadScript(url, timeout = LOAD_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const timer = setTimeout(() => {
        script.remove();
        reject(new Error(`Tempo esgotado ao carregar ${url}`));
      }, timeout);
      script.src = url;
      script.async = false;
      script.onload = () => { clearTimeout(timer); resolve(url); };
      script.onerror = () => {
        clearTimeout(timer);
        script.remove();
        reject(new Error(`Não foi possível carregar ${url}`));
      };
      document.head.appendChild(script);
    });
  }

  function loadStyle(url, timeout = LOAD_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const link = document.createElement('link');
      const timer = setTimeout(() => {
        link.remove();
        reject(new Error(`Tempo esgotado ao carregar ${url}`));
      }, timeout);
      link.rel = 'stylesheet';
      link.href = url;
      link.onload = () => { clearTimeout(timer); resolve(url); };
      link.onerror = () => {
        clearTimeout(timer);
        link.remove();
        reject(new Error(`Não foi possível carregar ${url}`));
      };
      document.head.appendChild(link);
    });
  }

  async function firstWorking(load, urls, test) {
    let lastError;
    for (const url of urls) {
      try {
        await load(url);
        if (!test || test()) return url;
      } catch (error) {
        lastError = error;
        console.warn('[Círculo360]', error.message);
      }
    }
    throw lastError || new Error('Nenhuma origem do recurso respondeu.');
  }

  function showMapLoadError() {
    const fallback = document.getElementById('map-fallback');
    if (!fallback) return;
    fallback.classList.remove('hidden');
    fallback.innerHTML = `
      <strong>Não foi possível carregar o mapa</strong>
      <span>O cadastro e os restantes recursos continuam disponíveis. Verifique a ligação e tente novamente.</span>
      <button id="retry-map-load" class="btn light" type="button">↻ Tentar novamente</button>`;
    document.getElementById('retry-map-load')?.addEventListener('click', () => location.reload());
  }

  async function loadOptionalAssets() {
    const leafletStyle = firstWorking(loadStyle, [
      '/vendor/leaflet/leaflet.css?v=1.9.4',
      'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
      'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css'
    ]);

    const leafletScript = firstWorking(loadScript, [
      '/vendor/leaflet/leaflet.js?v=1.9.4',
      'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
      'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js'
    ], () => Boolean(window.L?.map));

    const socketScript = firstWorking(loadScript, [
      '/socket.io/socket.io.js?v=4.8.1',
      '/vendor/socket.io/socket.io.min.js?v=4.8.1',
      'https://cdn.socket.io/4.8.1/socket.io.min.js'
    ], () => typeof window.io === 'function');

    const results = await Promise.allSettled([leafletStyle, leafletScript, socketScript]);
    const detail = Object.freeze({
      leaflet: results[1].status === 'fulfilled' && Boolean(window.L?.map),
      socket: results[2].status === 'fulfilled' && typeof window.io === 'function',
      version: VERSION
    });
    window.CIRCULO360_ASSETS = detail;
    if (!detail.leaflet) showMapLoadError();
    window.dispatchEvent(new CustomEvent('circulo360:assets-ready', { detail }));
  }

  async function start() {
    const recovering = await Promise.resolve(window.CIRCULO360_SW_RECOVERY).catch(() => false);
    if (recovering) return;

    window.CIRCULO360_ASSETS = Object.freeze({ leaflet: Boolean(window.L?.map), socket: typeof window.io === 'function', version: VERSION });

    // O cadastro/login não espera pelo mapa ou Socket.IO.
    const optionalAssets = loadOptionalAssets();
    await loadScript(`/js/app.js?v=${VERSION}`);
    optionalAssets.catch(error => {
      console.error('Falha ao carregar recursos opcionais:', error);
      showMapLoadError();
    });
  }

  start().catch(error => {
    console.error('Falha ao iniciar a aplicação:', error);
    const status = document.getElementById('auth-server-status');
    if (status) {
      status.textContent = 'Falha ao iniciar a aplicação. Recarregue a página.';
      status.className = 'auth-server-status offline';
    }
  });
})();
