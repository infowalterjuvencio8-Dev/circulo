(() => {
  'use strict';

  const VERSION = '5.4.0';
  const status = { leaflet: false, socket: false };

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = url;
      script.async = false;
      script.onload = () => resolve(url);
      script.onerror = () => {
        script.remove();
        reject(new Error(`Não foi possível carregar ${url}`));
      };
      document.head.appendChild(script);
    });
  }

  function loadStyle(url) {
    return new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = url;
      link.onload = () => resolve(url);
      link.onerror = () => {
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
        console.warn(error.message);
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
      <span>Verifique a ligação e toque em tentar novamente.</span>
      <button id="retry-map-load" class="btn light" type="button">↻ Tentar novamente</button>`;
    document.getElementById('retry-map-load')?.addEventListener('click', () => location.reload());
  }

  async function start() {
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
    status.leaflet = results[1].status === 'fulfilled' && Boolean(window.L?.map);
    status.socket = results[2].status === 'fulfilled' && typeof window.io === 'function';
    window.CIRCULO360_ASSETS = Object.freeze({ ...status, version: VERSION });

    if (!status.leaflet) showMapLoadError();
    await loadScript(`/js/app.js?v=${VERSION}`);
  }

  start().catch(error => {
    console.error('Falha ao iniciar a aplicação:', error);
    showMapLoadError();
  });
})();
