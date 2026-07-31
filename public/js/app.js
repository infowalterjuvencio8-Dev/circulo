(() => {
  'use strict';

  const TOKEN_KEY = 'circulo360_token_v2';
  const ACTIVE_CIRCLE_KEY = 'circulo360_active_circle_v2';
  const SERVER_URL_KEY = 'circulo360_server_url_v1';
  const LOCATION_QUEUE_KEY = 'circulo360_location_queue_v1';
  const NATIVE_DEVICE_ID_KEY = 'circulo360_native_device_id_v1';
  const NATIVE_TRACKING_URL_KEY = 'circulo360_native_tracking_url_v1';
  const CONFIG = window.CIRCULO360_CONFIG || {};
  const IS_NATIVE_APP = Boolean(window.Capacitor?.isNativePlatform?.() || location.protocol === 'capacitor:');
  const ASSET_FIX_KEY = 'circulo360_asset_fix_v11_circulo_c906';
  const FALLBACK_CENTER = [-25.9692, 32.5732];
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const viewMeta = {
    map: ['Mapa da família', 'Veja onde todos estão em tempo real'],
    circle: ['Meu círculo', 'Membros, convites e permissões'],
    places: ['Lugares', 'Zonas seguras e alertas de entrada ou saída'],
    alerts: ['Centro de alertas', 'Actividade e eventos de segurança'],
    chat: ['Mensagens', 'Converse com todos os membros do círculo'],
    history: ['Histórico', 'Consulte o seu percurso recente'],
    trips: ['Monitor de viagens', 'Acompanhe percursos em tempo real e viagens concluídas'],
    settings: ['Definições', 'Perfil, privacidade e dados da conta']
  };

  let token = localStorage.getItem(TOKEN_KEY) || '';
  let apiBaseUrl = resolveInitialApiBaseUrl();
  let state = emptyState();
  let selectedProfileColor = '#0f6fff';
  let selectedHistoryHours = 24;
  let activeView = 'map';
  let map = null;
  let markers = new Map();
  let accuracyCircles = new Map();
  let placeCircles = [];
  let tripLayers = [];
  let routeLayers = [];
  let selectedTripLayer = null;
  let routeDestination = null;
  let routeSelectionMode = false;
  let gpsStatus = 'idle';
  let socket = null;
  let geolocationWatchId = null;
  let nativeBackgroundTracking = false;
  let nativeLifecycleBound = false;
  let batteryLevel = null;
  let heartbeatTimer = null;
  let locationHeartbeatTimer = null;
  let refreshPollTimer = null;
  let locationPollTimer = null;
  let lastLocationSentAt = 0;
  let lastLocation = null;
  let refreshTimer = null;
  let requestSequence = 0;
  let placePickerMap = null;
  let placePickerMarker = null;
  let placePickerRadius = null;
  let placeSearchTimer = null;
  let placeSearchSequence = 0;
  let placeReverseSequence = 0;

  document.addEventListener('DOMContentLoaded', boot);

  function normalizeApiBaseUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      if (!['http:', 'https:'].includes(parsed.protocol)) return '';
      return parsed.origin.replace(/\/$/, '');
    } catch (_) { return ''; }
  }

  function resolveInitialApiBaseUrl() {
    if (!IS_NATIVE_APP) return '';
    const configured = normalizeApiBaseUrl(CONFIG.defaultApiUrl || '');
    if (CONFIG.forceApiUrl && configured) {
      localStorage.setItem(SERVER_URL_KEY, configured);
      localStorage.removeItem(NATIVE_TRACKING_URL_KEY);
      return configured;
    }
    return normalizeApiBaseUrl(localStorage.getItem(SERVER_URL_KEY) || configured);
  }

  function serverUrl(path = '') {
    if (!apiBaseUrl) return path;
    return `${apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  }

  function getNativePlugin(name) {
    return window.CirculoNativePlugins?.[name] || window.Capacitor?.Plugins?.[name] || null;
  }

  function getOrCreateNativeDeviceId() {
    let deviceId = localStorage.getItem(NATIVE_DEVICE_ID_KEY);
    if (!deviceId) {
      deviceId = window.crypto?.randomUUID?.() || `android-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      localStorage.setItem(NATIVE_DEVICE_ID_KEY, deviceId);
    }
    return deviceId;
  }

  async function ensureNativeTrackingUrl() {
    if (!IS_NATIVE_APP || !token || !apiBaseUrl) return '';
    try {
      const cached = JSON.parse(localStorage.getItem(NATIVE_TRACKING_URL_KEY) || 'null');
      if (cached?.apiBaseUrl === apiBaseUrl && cached?.url && new Date(cached.expiresAt).getTime() > Date.now() + 24 * 3600_000) return cached.url;
    } catch (_) {}
    const deviceId = getOrCreateNativeDeviceId();
    const result = await api('/api/mobile/tracking-token', {
      method: 'POST',
      body: { deviceId, deviceName: navigator.userAgent.slice(0, 110) },
      silent: true
    });
    const url = serverUrl(result.nativeLocationPath);
    localStorage.setItem(NATIVE_TRACKING_URL_KEY, JSON.stringify({ apiBaseUrl, url, expiresAt: result.expiresAt }));
    return url;
  }

  async function revokeNativeTrackingToken() {
    if (!IS_NATIVE_APP || !token || !apiBaseUrl) return;
    const deviceId = localStorage.getItem(NATIVE_DEVICE_ID_KEY);
    if (!deviceId) return;
    try { await api(`/api/mobile/tracking-token/${encodeURIComponent(deviceId)}`, { method: 'DELETE', silent: true }); } catch (_) {}
    localStorage.removeItem(NATIVE_TRACKING_URL_KEY);
  }

  function bindNativeLifecycle() {
    if (!IS_NATIVE_APP || nativeLifecycleBound) return;
    nativeLifecycleBound = true;
    document.documentElement.classList.add('native-app');
    getNativePlugin('SplashScreen')?.hide?.().catch?.(() => {});
    const appPlugin = getNativePlugin('App');
    appPlugin?.addListener?.('appStateChange', ({ isActive }) => {
      if (isActive) {
        checkServer();
        connectSocket();
        scheduleRefresh(100);
        flushLocationQueue();
      }
    }).catch?.(() => {});
    const networkPlugin = getNativePlugin('Network');
    networkPlugin?.addListener?.('networkStatusChange', status => {
      if (status?.connected) {
        connectSocket();
        flushLocationQueue();
      } else updateSyncLabel('Sem ligação à Internet');
    }).catch?.(() => {});
  }

  function emptyState() {
    return {
      profile: null,
      circles: [],
      activeCircleId: null,
      circle: null,
      members: [],
      places: [],
      alerts: [],
      messages: [],
      history: [],
      trips: [],
      activeTrips: [],
      selectedTrip: null,
      activeSos: [],
      membership: null,
      settings: { browserNotifications: false, placeAlerts: true, batteryAlerts: true, speedAlerts: true, dataSaver: false }
    };
  }

  async function boot() {
    bindStaticEvents();
    bindNativeLifecycle();
    await checkServer();
    if (!token) return showAuth('login');
    try {
      await loadSession();
      showApp();
    } catch (error) {
      if (error?.status === 401) handleSessionError(error);
      else {
        showAuth('login');
        toast(error?.message || 'Não foi possível carregar a sessão.', 'danger');
      }
    }

    await registerServiceWorker();
  }

  async function registerServiceWorker() {
    if (IS_NATIVE_APP || !('serviceWorker' in navigator) || location.protocol === 'file:') return;
    try {
      // Migração única: remove o service worker/cache antigo que podia devolver
      // index.html quando um ficheiro CSS falhava na rede local.
      if (!localStorage.getItem(ASSET_FIX_KEY)) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map(registration => registration.unregister()));
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.filter(key => key.startsWith('circulo360-')).map(key => caches.delete(key)));
        }
        localStorage.setItem(ASSET_FIX_KEY, '1');
      }
      const registration = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
        updateViaCache: 'none'
      });
      registration.update().catch(() => {});
    } catch (error) {
      console.warn('Service Worker indisponível:', error);
    }
  }

  function bindStaticEvents() {
    $('#show-login').addEventListener('click', () => showAuth('login'));
    $('#show-register').addEventListener('click', () => showAuth('register'));
    $('#login-form').addEventListener('submit', login);
    $('#register-form').addEventListener('submit', register);
    $('#configure-server-btn')?.addEventListener('click', openServerConfigModal);

    $$('#color-options button').forEach(button => button.addEventListener('click', () => {
      selectedProfileColor = button.dataset.color;
      $$('#color-options button').forEach(item => item.classList.toggle('selected', item === button));
    }));

    $('#main-nav').addEventListener('click', event => {
      const button = event.target.closest('button[data-view]');
      if (button) switchView(button.dataset.view);
    });
    document.addEventListener('click', event => {
      const jump = event.target.closest('[data-view-jump]');
      if (jump) switchView(jump.dataset.viewJump);
    });

    $('#menu-btn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
    $('#modal-close').addEventListener('click', closeModal);
    $('#modal-backdrop').addEventListener('click', event => { if (event.target === $('#modal-backdrop')) closeModal(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') closeModal(); });

    $('#circle-select').addEventListener('change', async event => {
      state.activeCircleId = event.target.value;
      localStorage.setItem(ACTIVE_CIRCLE_KEY, state.activeCircleId);
      await refreshSnapshot(true);
    });

    $('#logout-btn').addEventListener('click', logout);
    $('#locate-me-btn').addEventListener('click', requestLocation);
    $('#fit-members-btn').addEventListener('click', fitAllMembers);
    $('#toggle-sim-btn').addEventListener('click', toggleSharing);
    $('#checkin-btn').addEventListener('click', checkIn);
    $('#sos-btn').addEventListener('click', activateSos);
    $('#cancel-sos').addEventListener('click', cancelSos);
    $('#notification-btn').addEventListener('click', () => switchView('alerts'));

    $('#quick-message').addEventListener('click', () => { switchView('chat'); setTimeout(() => $('#chat-input').focus(), 80); });
    $('#quick-share').addEventListener('click', copyCircleCode);
    $('#quick-route').addEventListener('click', openRoute);
    $('#map').addEventListener('contextmenu', event => event.preventDefault());

    $('#add-member-btn').addEventListener('click', openInviteModal);
    $('#create-circle-btn').addEventListener('click', openCreateCircleModal);
    $('#join-circle-btn').addEventListener('click', openJoinCircleModal);
    $('#leave-circle-btn').addEventListener('click', leaveOrDeleteCircle);
    $('#copy-code-btn').addEventListener('click', copyCircleCode);
    $('#add-place-btn').addEventListener('click', openAddPlaceModal);
    $('#mark-alerts-read').addEventListener('click', markAlertsRead);

    $('#chat-form').addEventListener('submit', sendMessage);
    $('#share-location-chat').addEventListener('click', shareLocationInChat);

    $$('.segmented button').forEach(button => button.addEventListener('click', async () => {
      selectedHistoryHours = Number(button.dataset.hours);
      $$('.segmented button').forEach(item => item.classList.toggle('active', item === button));
      await refreshSnapshot(false, selectedHistoryHours);
      renderHistory();
    }));

    $('#export-btn').addEventListener('click', exportJson);
    $('#reset-btn').addEventListener('click', deleteAccount);

    window.addEventListener('online', () => { toast('Ligação restabelecida.', 'success'); checkServer(); connectSocket(); scheduleRefresh(); flushLocationQueue(); });
    window.addEventListener('offline', () => toast('Sem ligação ao servidor. A aplicação tentará reconectar.', 'danger'));
    window.addEventListener('beforeunload', stopRealtimeServices);
  }

  function showAuth(mode = 'login') {
    $('#auth-screen').classList.remove('hidden');
    $('#app-shell').classList.add('hidden');
    $('#login-form').classList.toggle('hidden', mode !== 'login');
    $('#register-form').classList.toggle('hidden', mode !== 'register');
    $('#show-login').classList.toggle('active', mode === 'login');
    $('#show-register').classList.toggle('active', mode === 'register');
  }

  async function checkServer() {
    const label = $('#auth-server-status');
    const configButton = $('#configure-server-btn');
    if (configButton) configButton.classList.toggle('hidden', !IS_NATIVE_APP && !CONFIG.allowServerChange);
    if (IS_NATIVE_APP && !apiBaseUrl) {
      label.textContent = 'Configure a URL HTTPS do servidor Render para continuar.';
      label.className = 'auth-server-status offline';
      configButton?.classList.remove('hidden');
      return false;
    }
    try {
      const response = await fetch(serverUrl('/api/health'), { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const health = await response.json();
      label.textContent = `Servidor online • versão ${health.version}${IS_NATIVE_APP ? ' • APK ligado' : health.https ? ' • HTTPS' : ''}`;
      label.className = 'auth-server-status online';
      return true;
    } catch (_) {
      label.textContent = IS_NATIVE_APP ? `Não foi possível ligar a ${apiBaseUrl || 'nenhum servidor'}.` : 'Não foi possível ligar ao servidor Node.js.';
      label.className = 'auth-server-status offline';
      configButton?.classList.remove('hidden');
      return false;
    }
  }

  function openServerConfigModal() {
    const current = apiBaseUrl || CONFIG.defaultApiUrl || '';
    openModal(`<span class="eyebrow">SERVIDOR DA APLICAÇÃO</span><h2>Ligar ao Render</h2><p>Informe o endereço HTTPS público do backend. Todos os dispositivos do círculo devem usar o mesmo servidor.</p><form id="server-config-form" class="modal-form"><label>URL do servidor<input name="url" type="url" required placeholder="https://circulo360.onrender.com" value="${escapeHtml(current)}"></label><div id="server-config-result" class="server-test-result">A URL deve começar por https://</div><button type="button" id="test-server-btn" class="btn light wide">Testar ligação</button><button class="btn primary wide" type="submit">Guardar e ligar</button></form>`);
    const form = $('#server-config-form');
    const input = form.elements.url;
    const result = $('#server-config-result');
    const test = async () => {
      const candidate = normalizeApiBaseUrl(input.value);
      if (!candidate || (!candidate.startsWith('https://') && !/localhost|127\.0\.0\.1|192\.168\./.test(candidate))) {
        result.textContent = 'Informe uma URL HTTPS válida.';
        result.className = 'server-test-result error';
        return false;
      }
      result.textContent = 'A testar…';
      result.className = 'server-test-result';
      try {
        const response = await fetch(`${candidate}/api/health`, { cache: 'no-store' });
        const health = await response.json();
        if (!response.ok || !health.ok) throw new Error();
        result.textContent = `Ligação confirmada • Círculo360 ${health.version}`;
        result.className = 'server-test-result success';
        return candidate;
      } catch (_) {
        result.textContent = 'Servidor não respondeu. Confirme o endereço e o deploy.';
        result.className = 'server-test-result error';
        return false;
      }
    };
    $('#test-server-btn').addEventListener('click', test);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const candidate = await test();
      if (!candidate) return;
      void revokeNativeTrackingToken();
      stopRealtimeServices();
      localStorage.removeItem(NATIVE_TRACKING_URL_KEY);
      apiBaseUrl = candidate;
      localStorage.setItem(SERVER_URL_KEY, candidate);
      closeModal();
      await checkServer();
      if (token) {
        try { await loadSession(); showApp(); toast('Servidor configurado com sucesso.', 'success'); }
        catch (error) { if (error.status === 401) handleSessionError(error); else toast(error.message, 'danger'); }
      }
    });
  }

  async function login(event) {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('button[type="submit"]');
    setButtonBusy(submit, true, 'A entrar…');
    try {
      const result = await api('/api/auth/login', {
        method: 'POST',
        auth: false,
        body: { phone: $('#login-phone').value, password: $('#login-password').value }
      });
      setToken(result.token);
      await loadSession();
      showApp();
      toast('Sessão iniciada com sucesso.', 'success');
    } catch (error) {
      toast(error.message, 'danger');
    } finally {
      setButtonBusy(submit, false);
    }
  }

  async function register(event) {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('button[type="submit"]');
    setButtonBusy(submit, true, 'A criar…');
    try {
      const result = await api('/api/auth/register', {
        method: 'POST',
        auth: false,
        body: {
          name: $('#profile-name').value,
          phone: $('#profile-phone').value,
          password: $('#profile-password').value,
          color: selectedProfileColor
        }
      });
      setToken(result.token);
      await loadSession();
      showApp();
      toast('Conta e primeiro círculo criados.', 'success');
    } catch (error) {
      toast(error.message, 'danger');
    } finally {
      setButtonBusy(submit, false);
    }
  }

  async function loadSession() {
    const result = await api('/api/me');
    state.profile = result.user;
    state.settings = { ...state.settings, ...(result.user.settings || {}) };
    state.circles = result.circles || [];
    const savedCircle = localStorage.getItem(ACTIVE_CIRCLE_KEY);
    state.activeCircleId = state.circles.some(circle => circle.id === savedCircle) ? savedCircle : state.circles[0]?.id || null;
    if (state.activeCircleId) await refreshSnapshot(false);
  }

  function showApp() {
    $('#auth-screen').classList.add('hidden');
    $('#app-shell').classList.remove('hidden');
    renderAll();
    setTimeout(initMap, 80);
    startBatteryMonitoring();
    connectSocket();
    startHeartbeat();
    startSnapshotPolling();
    startLocationPolling();
    setTimeout(startGeolocationWatch, 500);
  }

  async function refreshCircles() {
    const result = await api('/api/circles');
    state.circles = result.circles || [];
    if (!state.circles.some(circle => circle.id === state.activeCircleId)) {
      state.activeCircleId = state.circles[0]?.id || null;
      if (state.activeCircleId) localStorage.setItem(ACTIVE_CIRCLE_KEY, state.activeCircleId);
      else localStorage.removeItem(ACTIVE_CIRCLE_KEY);
    }
  }

  async function refreshSnapshot(render = true, hours = selectedHistoryHours) {
    if (!state.activeCircleId) {
      Object.assign(state, { circle: null, members: [], places: [], alerts: [], messages: [], history: [], activeSos: [], membership: null });
      if (render) renderAll();
      return;
    }
    const sequence = ++requestSequence;
    const snapshot = await api(`/api/circles/${encodeURIComponent(state.activeCircleId)}/snapshot?hours=${hours}`);
    if (sequence !== requestSequence) return;
    Object.assign(state, snapshot);
    state.circle = snapshot.circle;
    if (render) renderAll();
  }

  function scheduleRefresh(delay = 500) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      try { await refreshSnapshot(true); } catch (error) { if (error.status !== 401) console.warn(error); }
    }, delay);
  }

  function connectSocket() {
    if (!token || typeof io !== 'function') return;
    if (socket) socket.disconnect();
    socket = io(apiBaseUrl || undefined, { auth: { token }, transports: ['websocket', 'polling'], withCredentials: true });
    socket.on('connect', () => { updateSyncLabel('Ligação em tempo real activa'); flushLocationQueue(); });
    socket.on('disconnect', () => updateSyncLabel('A reconectar ao servidor…'));
    socket.on('connect_error', error => {
      updateSyncLabel('Servidor em tempo real indisponível');
      if (error.message === 'unauthorized') logout(false);
    });
    socket.on('location:updated', payload => {
      if (payload?.circleId !== state.activeCircleId) return;
      if (payload.location) patchMemberLocation(payload.userId, payload.location);
      if (payload.trip) upsertActiveTrip(payload.trip, payload.tripEvent);
      renderHeader();
      renderMembers();
      renderMap();
      if (activeView === 'trips') renderTrips();
      scheduleRefresh(2500);
    });
    socket.on('trip:started', payload => {
      if (payload?.circleId !== state.activeCircleId) return;
      upsertActiveTrip(payload.trip, 'started');
      toast('Nova viagem iniciada.', 'success');
      renderTrips();
      renderMap();
    });
    socket.on('trip:updated', payload => {
      if (payload?.circleId !== state.activeCircleId) return;
      upsertActiveTrip(payload.trip, 'updated');
      renderMap();
      if (activeView === 'trips') renderTrips();
    });
    socket.on('trip:ended', payload => {
      if (payload?.circleId !== state.activeCircleId) return;
      upsertActiveTrip(payload.trip, 'ended');
      toast('Uma viagem foi concluída.', 'success');
      scheduleRefresh(100);
    });
    const refreshEvents = ['circle:refresh', 'presence:changed', 'message:new', 'alert:new', 'sos:activated', 'sos:cancelled', 'alerts:read'];
    refreshEvents.forEach(eventName => socket.on(eventName, payload => {
      if (!payload?.circleId || payload.circleId === state.activeCircleId) scheduleRefresh(100);
      if (eventName === 'sos:activated' && payload?.sos?.userId !== state.profile?.id) {
        toast('Um membro activou um alerta SOS.', 'danger');
        notifyBrowser('Alerta SOS no Círculo360', 'Abra a aplicação para ver a localização do membro.');
      }
      if (eventName === 'message:new' && activeView !== 'chat') notifyBrowser('Nova mensagem no Círculo360', 'Recebeu uma mensagem no seu círculo.');
    }));
    socket.on('circles:changed', async payload => {
      try {
        await refreshCircles();
        if (payload?.circleId && state.circles.some(circle => circle.id === payload.circleId)) state.activeCircleId = payload.circleId;
        await refreshSnapshot(true);
      } catch (error) { handleSessionError(error); }
    });
    socket.on('session:ended', () => logout(false));
  }

  function stopRealtimeServices() {
    if (socket) socket.disconnect();
    socket = null;
    stopGeolocation();
    clearInterval(heartbeatTimer);
    clearInterval(locationHeartbeatTimer);
    clearInterval(refreshPollTimer);
    clearInterval(locationPollTimer);
    heartbeatTimer = null;
    locationHeartbeatTimer = null;
    refreshPollTimer = null;
    locationPollTimer = null;
  }

  function startHeartbeat() {
    clearInterval(heartbeatTimer);
    clearInterval(locationHeartbeatTimer);
    const send = () => {
      if (state.activeCircleId && token) api(`/api/circles/${state.activeCircleId}/heartbeat`, { method: 'POST', body: {}, silent: true }).catch(() => {});
    };
    send();
    heartbeatTimer = setInterval(send, 30_000);
    locationHeartbeatTimer = setInterval(() => {
      if (lastLocation && state.membership?.sharing !== false) sendLocationPayload(lastLocation, true).catch(() => {});
    }, 30_000);
  }

  function startSnapshotPolling() {
    clearInterval(refreshPollTimer);
    refreshPollTimer = setInterval(() => {
      if (token && state.activeCircleId && document.visibilityState === 'visible') refreshSnapshot(true).catch(() => {});
    }, 10_000);
  }

  function startLocationPolling() {
    clearInterval(locationPollTimer);
    const poll = async () => {
      if (!token || !state.activeCircleId || document.visibilityState !== 'visible') return;
      try {
        const result = await api(`/api/circles/${encodeURIComponent(state.activeCircleId)}/locations`, { silent: true });
        for (const locationData of result.locations || []) patchMemberLocation(locationData.userId, locationData);
        renderHeader();
        renderMembers();
        renderMap();
      } catch (error) {
        if (error.status !== 401) console.warn('Falha na consulta de localizações:', error.message);
      }
    };
    poll();
    locationPollTimer = setInterval(poll, 4_000);
  }

  function renderAll() {
    renderHeader();
    renderMembers();
    renderCircle();
    renderPlaces();
    renderAlerts();
    renderChat();
    renderHistory();
    renderTrips();
    renderSettings();
    renderMap();
    renderSosState();
  }

  function renderHeader() {
    const profile = state.profile || {};
    $('#sidebar-name').textContent = profile.name || 'Utilizador';
    $('#sidebar-avatar').textContent = initials(profile.name);
    $('#sidebar-avatar').style.setProperty('--avatar', profile.color || '#0f6fff');

    const select = $('#circle-select');
    select.innerHTML = state.circles.length
      ? state.circles.map(circle => `<option value="${circle.id}" ${circle.id === state.activeCircleId ? 'selected' : ''}>${escapeHtml(circle.name)}</option>`).join('')
      : '<option value="">Sem círculos</option>';
    select.disabled = !state.circles.length;

    const members = state.members || [];
    const unreadAlerts = state.alerts.filter(alert => !alert.read).length;
    const lastRead = state.membership?.lastMessageReadAt ? new Date(state.membership.lastMessageReadAt).getTime() : 0;
    const unreadMessages = state.messages.filter(message => message.senderId !== profile.id && new Date(message.createdAt).getTime() > lastRead).length;
    $('#circle-badge').textContent = members.length;
    $('#alert-badge').textContent = unreadAlerts;
    $('#chat-badge').textContent = unreadMessages;
    $('#notification-dot').style.display = unreadAlerts ? 'block' : 'none';
    const sharingEnabled = state.membership?.sharing !== false;
    const gpsLabels = { active: 'GPS activo e sincronizado', requesting: 'A obter localização…', blocked: 'GPS bloqueado', unavailable: 'GPS indisponível', idle: 'GPS ainda não iniciado' };
    $('#sharing-status').textContent = sharingEnabled ? (gpsLabels[gpsStatus] || gpsLabels.idle) : 'Localização pausada';
    $('#toggle-sim-btn').classList.toggle('active', state.membership?.sharing !== false);
    $('#toggle-sim-btn').textContent = state.membership?.sharing !== false ? '◉' : '○';
    $('#toggle-sim-btn').title = state.membership?.sharing !== false ? 'Pausar partilha' : 'Retomar partilha';
    $('#live-count').textContent = `${members.filter(member => hasCoordinates(member) && member.sharing).length} membros visíveis no mapa`;
    $('#member-panel-subtitle').textContent = `${members.length} pessoa${members.length === 1 ? '' : 's'} neste círculo`;

    const safe = members.filter(member => member.sharing && !member.sosActive).length;
    $('#safe-count').textContent = `${safe} de ${members.length}`;
    const inside = countMembersInsidePlaces();
    $('#places-count').textContent = `${inside} membro${inside === 1 ? '' : 's'}`;
    const batteryMembers = members.filter(member => Number.isFinite(member.battery));
    const avg = batteryMembers.length ? Math.round(batteryMembers.reduce((sum, member) => sum + member.battery, 0) / batteryMembers.length) : null;
    $('#battery-average').textContent = avg === null ? '--%' : `${avg}%`;
    const distance = historyDistance(state.history);
    $('#last-trip').textContent = `${distance.toFixed(1)} km`;
    $('#last-trip-meta').textContent = distance ? `Nas últimas ${selectedHistoryHours} horas` : 'Sem deslocações registadas';
  }

  function switchView(view) {
    activeView = view;
    $$('.view').forEach(element => element.classList.toggle('active', element.id === `view-${view}`));
    $$('#main-nav button').forEach(button => button.classList.toggle('active', button.dataset.view === view));
    $('#view-title').textContent = viewMeta[view][0];
    $('#view-subtitle').textContent = viewMeta[view][1];
    $('#sidebar').classList.remove('open');
    if (view === 'map') setTimeout(() => { map?.invalidateSize(); fitAllMembers(); }, 80);
    if (view === 'chat') markMessagesRead();
    if (view === 'trips') renderTrips();
  }

  function renderMembers() {
    $('#member-list').innerHTML = state.members.map(member => `
      <button class="member-item" data-member-id="${member.id}">
        <span class="avatar" style="--avatar:${member.color}">${initials(member.name)}<i style="background:${member.online && member.sharing ? '#16a36a' : '#aab4c1'}"></i></span>
        <span class="member-info"><strong>${escapeHtml(member.name)} ${member.id === state.profile?.id ? '(Você)' : ''}</strong><small>${escapeHtml(member.status || 'Localização desconhecida')} • ${timeAgo(member.updatedAt)}</small></span>
        <span class="battery">${member.battery == null ? '—' : `${batteryIcon(member.battery)} ${member.battery}%`}</span>
      </button>`).join('') || `<div class="empty-state">Nenhum membro neste círculo.</div>`;
    $$('#member-list .member-item').forEach(button => button.addEventListener('click', () => openMemberDetail(button.dataset.memberId)));
  }

  function renderCircle() {
    $('#invite-code').textContent = state.circle?.code || '------';
    const canManage = isCurrentUserManager();
    $('#circle-member-table').innerHTML = state.members.map(member => `
      <div class="data-row">
        <div class="data-user"><span class="avatar" style="--avatar:${member.color}">${initials(member.name)}</span><div><strong>${escapeHtml(member.name)}</strong><small>${escapeHtml(member.phone || 'Sem telefone')}</small></div></div>
        <div class="data-cell"><b>${escapeHtml(member.role || 'Membro')}</b><small>Função</small></div>
        <div class="data-cell hide-tablet"><span class="status-chip">${member.sharing ? 'A partilhar' : 'Pausado'}</span><small>${member.online ? 'Online' : 'Offline'}</small></div>
        <div class="row-actions">${canManage && member.id !== state.circle?.ownerId ? `<button data-edit-member="${member.id}" title="Alterar função">✎</button><button data-remove-member="${member.id}" title="Remover">×</button>` : ''}</div>
      </div>`).join('') || '<div class="empty-state">Este círculo ainda não possui membros.</div>';
    $$('#circle-member-table [data-edit-member]').forEach(button => button.addEventListener('click', () => openEditMemberModal(button.dataset.editMember)));
    $$('#circle-member-table [data-remove-member]').forEach(button => button.addEventListener('click', () => removeMember(button.dataset.removeMember)));
    $('#add-place-btn').disabled = !canManage;
  }

  function renderPlaces() {
    $('#places-grid').innerHTML = state.places.map(place => {
      const inside = state.members.filter(member => hasCoordinates(member) && distanceMeters(member.lat, member.lng, place.lat, place.lng) <= place.radius);
      return `<article class="place-card">
        <div class="place-map"><div class="place-radius"><span></span></div></div>
        <div class="place-body"><h3>${place.icon || '⌖'} ${escapeHtml(place.name)}</h3><p>${escapeHtml(place.address || `${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}`)} • raio de ${place.radius} m</p>
          <div class="place-footer"><div class="place-members">${inside.slice(0, 4).map(member => `<span class="avatar" style="--avatar:${member.color}" title="${escapeHtml(member.name)}">${initials(member.name)}</span>`).join('') || '<small>Ninguém no local</small>'}</div>
          ${isCurrentUserManager() ? `<button class="icon-btn" data-edit-place="${place.id}" style="display:inline-grid;width:30px;height:30px">✎</button>` : ''}</div>
        </div></article>`;
    }).join('') || `<article class="card"><h3>Nenhum lugar criado</h3><p>Um proprietário ou administrador pode adicionar Casa, Trabalho, Escola ou outra zona importante.</p></article>`;
    $$('[data-edit-place]').forEach(button => button.addEventListener('click', () => openEditPlaceModal(button.dataset.editPlace)));
  }

  function renderAlerts() {
    $('#alerts-list').innerHTML = state.alerts.map(alert => `
      <div class="timeline-item ${alert.read ? '' : 'unread'}">
        <div class="timeline-icon">${alertIcon(alert.type)}</div>
        <div class="timeline-content"><strong>${escapeHtml(alert.title)}</strong><p>${escapeHtml(alert.message)}</p><small>${formatDateTime(alert.createdAt)}</small></div>
        <span class="timeline-time">${timeAgo(alert.createdAt)}</span>
      </div>`).join('') || '<p>Não existem alertas neste círculo.</p>';

    const rules = [
      ['placeAlerts', 'Entradas e saídas', 'Alertas de lugares e zonas seguras'],
      ['batteryAlerts', 'Bateria baixa', 'Avisar abaixo de 20%'],
      ['speedAlerts', 'Velocidade elevada', 'Avisar acima de 100 km/h'],
      ['browserNotifications', 'Notificações do navegador', 'Mostrar alertas fora da aplicação']
    ];
    $('#rules-list').innerHTML = rules.map(([key, title, description]) => `<div class="setting-row"><div><strong>${title}</strong><small>${description}</small></div><button class="toggle ${state.settings[key] ? 'on' : ''}" data-setting-toggle="${key}"></button></div>`).join('');
    $$('[data-setting-toggle]').forEach(button => button.addEventListener('click', () => toggleSetting(button.dataset.settingToggle)));
  }

  function renderChat() {
    $('#chat-title').textContent = state.circle?.name || 'Conversa do círculo';
    $('#chat-status').textContent = `${state.members.filter(member => member.online).length} membros online`;
    $('#chat-avatars').innerHTML = state.members.slice(0, 4).map(member => `<span class="avatar" style="--avatar:${member.color}">${initials(member.name)}</span>`).join('');
    $('#chat-messages').innerHTML = state.messages.map(message => {
      const sender = state.members.find(member => member.id === message.senderId) || { name: 'Membro', color: '#64748b' };
      const mine = message.senderId === state.profile?.id;
      return `<div class="chat-message ${mine ? 'mine' : ''}">${mine ? '' : `<span class="avatar" style="--avatar:${sender.color}">${initials(sender.name)}</span>`}<div><small>${mine ? 'Você' : escapeHtml(sender.name)}</small><p>${linkify(escapeHtml(message.text))}</p><time>${formatTime(message.createdAt)}</time></div></div>`;
    }).join('') || '<div class="empty-state">Ainda não há mensagens. Envie a primeira.</div>';
    const container = $('#chat-messages');
    requestAnimationFrame(() => { container.scrollTop = container.scrollHeight; });
  }

  function renderHistory() {
    const points = state.history || [];
    const chart = $('#history-chart');
    if (points.length < 2) {
      chart.innerHTML = '<div class="empty-state"><strong>Histórico insuficiente</strong><span>Active a localização e movimente-se para criar o percurso.</span></div>';
    } else {
      const lats = points.map(point => point.lat);
      const lngs = points.map(point => point.lng);
      const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
      const width = 900, height = 360, pad = 28;
      const scaleX = value => pad + ((value - minLng) / ((maxLng - minLng) || .001)) * (width - pad * 2);
      const scaleY = value => height - pad - ((value - minLat) / ((maxLat - minLat) || .001)) * (height - pad * 2);
      const path = points.map((point, index) => `${index ? 'L' : 'M'} ${scaleX(point.lng).toFixed(1)} ${scaleY(point.lat).toFixed(1)}`).join(' ');
      chart.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Percurso recente"><path d="${path}" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" opacity=".8"/><circle cx="${scaleX(points[0].lng)}" cy="${scaleY(points[0].lat)}" r="10"/><circle cx="${scaleX(points.at(-1).lng)}" cy="${scaleY(points.at(-1).lat)}" r="13"/></svg>`;
    }
    const distance = historyDistance(points);
    const maxSpeed = points.length ? Math.max(...points.map(point => Number(point.speed || 0))) : 0;
    $('#history-summary').innerHTML = `
      <div><span>Distância estimada</span><strong>${distance.toFixed(2)} km</strong></div>
      <div><span>Pontos registados</span><strong>${points.length}</strong></div>
      <div><span>Velocidade máxima</span><strong>${Math.round(maxSpeed)} km/h</strong></div>
      <div><span>Período seleccionado</span><strong>${selectedHistoryHours} h</strong></div>`;
  }

  function renderSettings() {
    const profile = state.profile || {};
    $('#profile-settings').innerHTML = `<div class="profile-large"><span class="avatar" style="--avatar:${profile.color || '#0f6fff'}">${initials(profile.name)}</span><div><h3>${escapeHtml(profile.name || '')}</h3><p>${escapeHtml(profile.phone || '')}</p></div><button id="edit-profile-btn" class="btn light">Editar</button></div><div class="server-chip">Conta sincronizada no servidor</div><button id="change-password-btn" class="btn outline wide" style="margin-top:16px">Alterar senha</button>`;
    $('#edit-profile-btn')?.addEventListener('click', openEditProfileModal);
    $('#change-password-btn')?.addEventListener('click', openPasswordModal);
    const settings = [
      ['placeAlerts', 'Alertas de lugares', 'Receber eventos de entrada e saída'],
      ['batteryAlerts', 'Alertas de bateria', 'Avisar o círculo quando a bateria estiver baixa'],
      ['speedAlerts', 'Alertas de velocidade', 'Detectar velocidade elevada'],
      ['dataSaver', 'Economia de dados', 'Enviar localização com menor frequência']
    ];
    $('#privacy-settings').innerHTML = settings.map(([key, title, description]) => `<div class="setting-row"><div><strong>${title}</strong><small>${description}</small></div><button class="toggle ${state.settings[key] ? 'on' : ''}" data-privacy-toggle="${key}"></button></div>`).join('');
    $$('[data-privacy-toggle]').forEach(button => button.addEventListener('click', () => toggleSetting(button.dataset.privacyToggle)));
  }

  function initMap() {
    if (map || typeof L === 'undefined') {
      if (typeof L === 'undefined') $('#map-fallback').classList.remove('hidden');
      return;
    }
    try {
      map = L.map('map', { zoomControl: false }).setView(FALLBACK_CENTER, 13);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, attribution: '&copy; OpenStreetMap' }).addTo(map);
      L.control.zoom({ position: 'bottomright' }).addTo(map);
      map.on('zoomend', renderMap);
      map.on('click', event => {
        sessionStorage.setItem('c360-last-map-point', JSON.stringify({ lat: event.latlng.lat, lng: event.latlng.lng }));
        if (routeSelectionMode) {
          routeDestination = { lat: event.latlng.lat, lng: event.latlng.lng, label: 'Ponto escolhido no mapa' };
          routeSelectionMode = false;
          toast('Destino seleccionado. A calcular a melhor rota…', 'success');
          calculateRoute({ to: routeDestination }).catch(error => toast(error.message, 'danger'));
        }
      });
      renderMap();
    } catch (error) {
      console.warn(error);
      $('#map-fallback').classList.remove('hidden');
    }
  }

  function patchMemberLocation(userId, locationData) {
    if (!locationData) return;
    let member = state.members.find(item => item.id === userId);
    if (!member && userId === state.profile?.id) {
      member = {
        id: userId,
        userId,
        name: state.profile?.name || 'Você',
        phone: state.profile?.phone || '',
        color: state.profile?.color || '#0f6fff',
        role: state.membership?.role || 'Membro',
        sharing: state.membership?.sharing !== false
      };
      state.members.push(member);
    }
    if (!member) {
      scheduleRefresh(100);
      return;
    }
    const normalized = {
      ...locationData,
      lat: Number(locationData.lat),
      lng: Number(locationData.lng),
      accuracy: locationData.accuracy == null ? null : Number(locationData.accuracy),
      speed: Number(locationData.speed || 0),
      battery: locationData.battery == null ? null : Number(locationData.battery)
    };
    Object.assign(member, normalized, { online: true, sharing: true });
  }

  function upsertActiveTrip(trip, eventName) {
    if (!trip) return;
    state.activeTrips ||= [];
    state.trips ||= [];
    const member = state.members.find(item => item.id === trip.userId);
    const activeIndex = state.activeTrips.findIndex(item => item.id === trip.id);
    if (eventName === 'ended' || trip.status === 'completed') {
      if (activeIndex >= 0) state.activeTrips.splice(activeIndex, 1);
      if (member?.activeTripId === trip.id) member.activeTripId = null;
    } else {
      if (member) member.activeTripId = trip.id;
      if (activeIndex >= 0) state.activeTrips[activeIndex] = trip;
      else state.activeTrips.push(trip);
    }
    const summaryIndex = state.trips.findIndex(item => item.id === trip.id);
    const summary = { ...trip };
    delete summary.points;
    delete summary.matchedGeometry;
    if (summaryIndex >= 0) state.trips[summaryIndex] = summary;
    else state.trips.unshift(summary);
  }

  function clearMapLayers(layers) {
    for (const layer of layers) if (map?.hasLayer(layer)) map.removeLayer(layer);
    layers.length = 0;
  }

  function memberPinIcon(member, isMe) {
    const color = /^#[0-9a-f]{6}$/i.test(member.color || '') ? member.color : '#0f6fff';
    const memberInitials = escapeHtml(initials(member.name));
    const online = member.online && member.sharing !== false;
    return L.divIcon({
      className: 'c360-member-pin-wrapper',
      html: `<div class="c360-member-pin ${isMe ? 'is-me' : ''}" style="--pin-color:${color}"><div class="c360-member-pin-face"><span>${memberInitials}</span><i class="${online ? 'online' : 'offline'}"></i></div><div class="c360-member-pin-tip"></div>${isMe ? '<b>Você</b>' : ''}</div>`,
      iconSize: [58, 70],
      iconAnchor: [29, 61],
      popupAnchor: [0, -61],
      tooltipAnchor: [0, -57]
    });
  }

  function spreadOverlappingMembers(members) {
    const result = new Map();
    if (!map || members.length < 2) {
      for (const member of members) result.set(member.id, L.latLng(member.lat, member.lng));
      return result;
    }

    const remaining = [...members];
    while (remaining.length) {
      const seed = remaining.shift();
      const seedPoint = map.latLngToLayerPoint([seed.lat, seed.lng]);
      const group = [seed];
      for (let index = remaining.length - 1; index >= 0; index -= 1) {
        const candidate = remaining[index];
        const candidatePoint = map.latLngToLayerPoint([candidate.lat, candidate.lng]);
        if (seedPoint.distanceTo(candidatePoint) <= 34) group.push(...remaining.splice(index, 1));
      }

      if (group.length === 1) {
        result.set(seed.id, L.latLng(seed.lat, seed.lng));
        continue;
      }

      const spreadRadius = Math.min(46, 24 + group.length * 3);
      group.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
      group.forEach((member, index) => {
        const angle = (-Math.PI / 2) + (index * Math.PI * 2 / group.length);
        const offsetPoint = seedPoint.add(L.point(Math.cos(angle) * spreadRadius, Math.sin(angle) * spreadRadius));
        result.set(member.id, map.layerPointToLatLng(offsetPoint));
      });
    }
    return result;
  }

  function renderMap() {
    if (!map) return;
    const currentIds = new Set();
    const visibleMembers = state.members.filter(hasCoordinates);
    const displayPositions = spreadOverlappingMembers(visibleMembers);
    for (const member of visibleMembers) {
      currentIds.add(member.id);
      const isMe = member.id === state.profile?.id;
      const displayPosition = displayPositions.get(member.id) || L.latLng(member.lat, member.lng);
      const icon = memberPinIcon(member, isMe);
      let marker = markers.get(member.id);
      if (marker && typeof marker.setIcon !== 'function') {
        map.removeLayer(marker);
        markers.delete(member.id);
        marker = null;
      }
      if (!marker) {
        marker = L.marker(displayPosition, {
          icon,
          keyboard: true,
          riseOnHover: true,
          zIndexOffset: isMe ? 1000 : 100
        }).addTo(map);
        markers.set(member.id, marker);
        marker.on('click', () => openMemberDetail(member.id));
      } else {
        marker.setLatLng(displayPosition);
        marker.setIcon(icon);
        marker.setZIndexOffset(isMe ? 1000 : 100);
      }
      marker.bindTooltip(`${escapeHtml(member.name)}${isMe ? ' (Você)' : ''}`, { direction: 'top', offset: [0, -48] });
      marker.bindPopup(`<strong>${escapeHtml(member.name)}${isMe ? ' (Você)' : ''}</strong><br>${escapeHtml(member.status || '')}<br><small>${timeAgo(member.updatedAt)}</small>`);

      let accuracyLayer = accuracyCircles.get(member.id);
      const radius = Math.max(5, Math.min(Number(member.accuracy || 0), 250));
      const accuracyColor = /^#[0-9a-f]{6}$/i.test(member.color || '') ? member.color : '#0f6fff';
      if (!accuracyLayer) {
        accuracyLayer = L.circle([member.lat, member.lng], { radius, color: accuracyColor, weight: 1, opacity: .25, fillColor: accuracyColor, fillOpacity: .05, interactive: false }).addTo(map);
        accuracyCircles.set(member.id, accuracyLayer);
      } else {
        accuracyLayer.setLatLng([member.lat, member.lng]);
        accuracyLayer.setRadius(radius);
        accuracyLayer.setStyle({ color: accuracyColor, fillColor: accuracyColor });
      }
    }
    for (const [id, marker] of markers) if (!currentIds.has(id)) { map.removeLayer(marker); markers.delete(id); }
    for (const [id, layer] of accuracyCircles) if (!currentIds.has(id)) { map.removeLayer(layer); accuracyCircles.delete(id); }

    for (const layer of placeCircles) map.removeLayer(layer);
    placeCircles = state.places.map(place => L.circle([place.lat, place.lng], { radius: place.radius, weight: 2, color: '#0f6fff', fillColor: '#0f6fff', fillOpacity: .06 }).addTo(map).bindTooltip(place.name));

    clearMapLayers(tripLayers);
    for (const trip of state.activeTrips || []) {
      const points = trip.points || [];
      if (points.length < 2) continue;
      const member = state.members.find(item => item.id === trip.userId);
      const layer = L.polyline(points.map(point => [point.lat, point.lng]), { color: '#0f6fff', weight: 6, opacity: .72, dashArray: '10 8', lineCap: 'round' }).addTo(map);
      layer.bindTooltip(`Viagem activa: ${escapeHtml(member?.name || 'Membro')}`);
      tripLayers.push(layer);
    }

    if (state.selectedTrip?.points?.length >= 2) drawSelectedTrip(state.selectedTrip, false);
  }

  function fitAllMembers() {
    if (!map) return;
    const coords = state.members.filter(hasCoordinates).map(member => [member.lat, member.lng]);
    if (!coords.length) return map.setView(FALLBACK_CENTER, 13);
    if (coords.length === 1) return map.setView(coords[0], 16);
    map.fitBounds(coords, { padding: [55, 55], maxZoom: 17 });
  }

  async function requestLocation() {
    gpsStatus = 'requesting';
    renderHeader();
    if (IS_NATIVE_APP) {
      try {
        const geo = getNativePlugin('Geolocation');
        if (!geo) throw new Error('Plugin nativo de localização não encontrado. Execute npm run android:sync.');
        await geo.requestPermissions?.({ permissions: ['location', 'coarseLocation'] });
        const position = await geo.getCurrentPosition({ enableHighAccuracy: true, timeout: 25_000, maximumAge: 0 });
        handlePosition(position, true);
        map?.setView([position.coords.latitude, position.coords.longitude], 17);
        await startGeolocationWatch();
      } catch (error) { geolocationError(normalizeNativeGeoError(error)); }
      return;
    }
    if (!navigator.geolocation) {
      gpsStatus = 'unavailable';
      renderHeader();
      return toast('Este dispositivo não suporta geolocalização.', 'danger');
    }
    if (!window.isSecureContext && location.hostname !== 'localhost') {
      gpsStatus = 'blocked';
      renderHeader();
      return toast('O navegador bloqueou o GPS porque o endereço está em HTTP. Use HTTPS.', 'danger');
    }
    navigator.geolocation.getCurrentPosition(position => {
      handlePosition(position, true);
      map?.setView([position.coords.latitude, position.coords.longitude], 17);
      startGeolocationWatch();
    }, geolocationError, { enableHighAccuracy: true, timeout: 25_000, maximumAge: 0 });
  }

  async function queryGeolocationPermission() {
    if (!navigator.permissions?.query) return null;
    try { return await navigator.permissions.query({ name: 'geolocation' }); } catch (_) { return null; }
  }

  async function startGeolocationWatch() {
    if (geolocationWatchId !== null || state.membership?.sharing === false) return;
    if (IS_NATIVE_APP) {
      const background = getNativePlugin('BackgroundGeolocation');
      if (CONFIG.backgroundTracking !== false && background?.start) {
        try {
          await requestNativeNotificationPermission();
          const nativeTrackingUrl = await ensureNativeTrackingUrl();
          await background.start({
            backgroundTitle: CONFIG.backgroundTitle || 'Círculo360 activo',
            backgroundMessage: CONFIG.backgroundMessage || 'A localização está a ser partilhada com os seus círculos.',
            requestPermissions: true,
            stale: false,
            distanceFilter: Number(CONFIG.distanceFilterMeters || 10),
            ...(nativeTrackingUrl ? { url: nativeTrackingUrl } : {})
          }, (locationData, error) => {
            if (error) return geolocationError(normalizeNativeGeoError(error));
            handleNativeLocation(locationData);
          });
          geolocationWatchId = 'native-background';
          nativeBackgroundTracking = true;
          gpsStatus = 'requesting';
          updateSyncLabel('Monitorização nativa activa em segundo plano');
          renderHeader();
          return;
        } catch (error) {
          console.warn('BackgroundGeolocation indisponível; a usar GPS em primeiro plano.', error);
        }
      }
      const geo = getNativePlugin('Geolocation');
      if (!geo?.watchPosition) {
        gpsStatus = 'unavailable';
        renderHeader();
        return;
      }
      try {
        await geo.requestPermissions?.({ permissions: ['location', 'coarseLocation'] });
        geolocationWatchId = await geo.watchPosition({ enableHighAccuracy: true, timeout: 30_000, maximumAge: state.settings.dataSaver ? 15_000 : 2_000 }, (position, error) => {
          if (error) return geolocationError(normalizeNativeGeoError(error));
          if (position) handlePosition(position);
        });
        nativeBackgroundTracking = false;
        gpsStatus = 'requesting';
        renderHeader();
      } catch (error) { geolocationError(normalizeNativeGeoError(error)); }
      return;
    }
    if (!navigator.geolocation) return;
    if (!window.isSecureContext && location.hostname !== 'localhost') {
      gpsStatus = 'blocked';
      updateSyncLabel('GPS bloqueado: abra a aplicação por HTTPS');
      renderHeader();
      return;
    }
    const permission = await queryGeolocationPermission();
    if (permission?.state === 'denied') {
      gpsStatus = 'blocked';
      updateSyncLabel('Permissão de GPS negada no navegador');
      renderHeader();
      return;
    }
    gpsStatus = 'requesting';
    renderHeader();
    geolocationWatchId = navigator.geolocation.watchPosition(position => handlePosition(position), geolocationError, {
      enableHighAccuracy: true,
      maximumAge: state.settings.dataSaver ? 15_000 : 2_000,
      timeout: 30_000
    });
  }

  function stopGeolocation() {
    if (IS_NATIVE_APP && geolocationWatchId !== null) {
      if (nativeBackgroundTracking) getNativePlugin('BackgroundGeolocation')?.stop?.().catch?.(() => {});
      else getNativePlugin('Geolocation')?.clearWatch?.({ id: geolocationWatchId }).catch?.(() => {});
    } else if (geolocationWatchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(geolocationWatchId);
    geolocationWatchId = null;
    nativeBackgroundTracking = false;
    if (state.membership?.sharing === false) gpsStatus = 'idle';
  }

  function handleNativeLocation(locationData) {
    if (!locationData) return;
    handleCoordinates({
      latitude: Number(locationData.latitude ?? locationData.coords?.latitude),
      longitude: Number(locationData.longitude ?? locationData.coords?.longitude),
      accuracy: Number(locationData.accuracy ?? locationData.coords?.accuracy ?? 0),
      speed: Number(locationData.speed ?? locationData.coords?.speed ?? 0),
      heading: Number(locationData.bearing ?? locationData.heading ?? locationData.coords?.heading),
      readingId: `native-${getOrCreateNativeDeviceId()}-${Number(locationData.time || Date.now())}`,
      clientTimestamp: new Date(Number(locationData.time || Date.now())).toISOString()
    });
  }

  function handlePosition(position, force = false) {
    handleCoordinates(position.coords || position, force);
  }

  function handleCoordinates(coords, force = false) {
    const rawSpeed = Number(coords.speed);
    const speedKmh = Number.isFinite(rawSpeed) ? Math.max(0, rawSpeed * 3.6) : 0;
    const latitude = Number(coords.latitude ?? coords.lat);
    const longitude = Number(coords.longitude ?? coords.lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    lastLocation = {
      lat: latitude,
      lng: longitude,
      accuracy: Math.max(0, Number(coords.accuracy || 0)),
      speed: speedKmh,
      heading: Number.isFinite(Number(coords.heading)) ? Number(coords.heading) : null,
      battery: batteryLevel,
      readingId: coords.readingId || null,
      clientTimestamp: coords.clientTimestamp || new Date().toISOString()
    };
    gpsStatus = 'active';
    patchMemberLocation(state.profile?.id, { ...lastLocation, updatedAt: new Date().toISOString(), status: speedKmh > 2 ? 'Em movimento' : 'Localização actual' });
    renderHeader();
    renderMembers();
    renderMap();
    sendLocationPayload(lastLocation, force).catch(error => {
      console.warn(error);
      queueLocation(lastLocation);
      updateSyncLabel('GPS guardado; envio pendente até a Internet voltar');
    });
  }

  function normalizeNativeGeoError(error) {
    const text = String(error?.message || error?.code || '').toLowerCase();
    if (text.includes('authorized') || text.includes('permission') || text.includes('denied')) return { code: 1, message: error?.message };
    if (text.includes('timeout')) return { code: 3, message: error?.message };
    return { code: 2, message: error?.message };
  }

  async function requestNativeNotificationPermission() {
    const notifications = getNativePlugin('LocalNotifications');
    if (!notifications?.requestPermissions) return;
    try { await notifications.requestPermissions(); } catch (_) {}
  }

  async function sendPosition(position, force = false) {
    handlePosition(position, force);
  }

  function sendLocationViaSocket(circleId, locationPayload) {
    return new Promise((resolve, reject) => {
      if (!socket?.connected) return reject(new Error('Socket desligado'));
      const timer = setTimeout(() => reject(new Error('Sem confirmação do Socket.IO')), 6_000);
      socket.emit('location:update', { circleId, location: locationPayload }, response => {
        clearTimeout(timer);
        if (!response?.ok) {
          const error = new Error(response?.error || 'Falha ao sincronizar localização.');
          error.status = response?.status || 500;
          reject(error);
          return;
        }
        resolve(response.result);
      });
    });
  }

  async function sendLocationToCircle(circleId, locationPayload) {
    try {
      return await sendLocationViaSocket(circleId, locationPayload);
    } catch (_) {
      return api(`/api/circles/${circleId}/location`, { method: 'POST', body: locationPayload, silent: true });
    }
  }

  function readLocationQueue() {
    try { return JSON.parse(localStorage.getItem(LOCATION_QUEUE_KEY) || '[]'); } catch (_) { return []; }
  }

  function queueLocation(payload) {
    if (!payload) return;
    const queue = readLocationQueue();
    const readingId = payload.readingId || window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    queue.push({ ...payload, battery: payload.battery ?? batteryLevel, readingId, clientTimestamp: payload.clientTimestamp || new Date().toISOString() });
    localStorage.setItem(LOCATION_QUEUE_KEY, JSON.stringify(queue.slice(-120)));
  }

  async function flushLocationQueue() {
    if (!token || !apiBaseUrl && IS_NATIVE_APP) return;
    const queue = readLocationQueue();
    if (!queue.length) return;
    const remaining = [];
    for (const item of queue) {
      try {
        await api('/api/mobile/location', { method: 'POST', body: item, silent: true });
      } catch (_) { remaining.push(item); }
    }
    localStorage.setItem(LOCATION_QUEUE_KEY, JSON.stringify(remaining.slice(-120)));
    if (!remaining.length) updateSyncLabel('Localizações pendentes sincronizadas');
  }

  async function sendLocationPayload(payload, force = false) {
    if (!state.activeCircleId || state.membership?.sharing === false || !payload) return;
    const minInterval = state.settings.dataSaver ? 20_000 : 4_000;
    if (!force && Date.now() - lastLocationSentAt < minInterval) return;
    lastLocationSentAt = Date.now();
    const readingId = payload.readingId || window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const locationPayload = { ...payload, battery: payload.battery ?? batteryLevel, readingId, clientTimestamp: payload.clientTimestamp || new Date().toISOString() };
    const targets = state.circles.map(circle => circle.id);
    const results = await Promise.allSettled(targets.map(circleId => sendLocationToCircle(circleId, locationPayload)));
    const fulfilled = results.filter(result => result.status === 'fulfilled');
    for (const result of fulfilled) {
      if (result.value?.location && state.activeCircleId) patchMemberLocation(state.profile?.id, result.value.location);
      if (result.value?.trip) upsertActiveTrip(result.value.trip, result.value.tripEvent);
    }
    const sent = fulfilled.length;
    if (sent) updateSyncLabel(`GPS confirmado pelo servidor em ${sent} círculo${sent === 1 ? '' : 's'} às ${new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`);
    else {
      queueLocation(locationPayload);
      updateSyncLabel('Sem Internet: localização guardada para sincronizar');
    }
    renderMap();
  }

  function geolocationError(error) {
    const messages = {
      1: 'Permissão de localização negada. Active “Localização” nas definições do navegador para este endereço.',
      2: 'Não foi possível determinar a localização. Active o GPS do dispositivo e tente ao ar livre.',
      3: 'O GPS demorou demasiado a responder.'
    };
    gpsStatus = error.code === 1 ? 'blocked' : 'unavailable';
    toast(messages[error.code] || 'Erro de localização.', 'danger');
    updateSyncLabel('Localização indisponível');
    renderHeader();
  }

  async function startBatteryMonitoring() {
    if (!navigator.getBattery) return;
    try {
      const battery = await navigator.getBattery();
      const update = () => { batteryLevel = Math.round(battery.level * 100); };
      update();
      battery.addEventListener('levelchange', update);
    } catch (_) {}
  }

  async function toggleSharing() {
    if (!state.activeCircleId || !state.membership) return;
    const sharing = state.membership.sharing === false;
    try {
      await api(`/api/circles/${state.activeCircleId}/sharing`, { method: 'PATCH', body: { sharing } });
      state.membership.sharing = sharing;
      if (sharing) startGeolocationWatch(); else stopGeolocation();
      renderHeader();
      toast(sharing ? 'Partilha de localização retomada.' : 'Partilha de localização pausada.', 'success');
    } catch (error) { toast(error.message, 'danger'); }
  }

  async function checkIn() {
    if (!state.activeCircleId) return;
    try {
      await api(`/api/circles/${state.activeCircleId}/checkin`, { method: 'POST', body: {} });
      toast('Check-in enviado ao círculo.', 'success');
    } catch (error) { toast(error.message, 'danger'); }
  }

  async function activateSos() {
    if (!state.activeCircleId) return;
    if (!confirm('Activar o alerta SOS para todos os membros deste círculo?')) return;
    try {
      await api(`/api/circles/${state.activeCircleId}/sos`, { method: 'POST', body: {} });
      $('#sos-overlay').classList.remove('hidden');
      toast('Alerta SOS enviado.', 'danger');
    } catch (error) { toast(error.message, 'danger'); }
  }

  async function cancelSos() {
    try {
      await api(`/api/circles/${state.activeCircleId}/sos/cancel`, { method: 'POST', body: {} });
      $('#sos-overlay').classList.add('hidden');
      toast('Alerta SOS cancelado.', 'success');
    } catch (error) { toast(error.message, 'danger'); }
  }

  function renderSosState() {
    const mySos = state.activeSos.some(item => item.userId === state.profile?.id && !item.cancelledAt);
    $('#sos-overlay').classList.toggle('hidden', !mySos);
  }

  async function sendMessage(event) {
    event.preventDefault();
    const input = $('#chat-input');
    const text = input.value.trim();
    if (!text || !state.activeCircleId) return;
    input.value = '';
    try {
      await api(`/api/circles/${state.activeCircleId}/messages`, { method: 'POST', body: { text } });
    } catch (error) {
      input.value = text;
      toast(error.message, 'danger');
    }
  }

  function shareLocationInChat() {
    const me = currentMember();
    if (!hasCoordinates(me)) return toast('A sua localização ainda não está disponível.', 'danger');
    $('#chat-input').value = `Minha localização: https://www.openstreetmap.org/?mlat=${me.lat}&mlon=${me.lng}#map=17/${me.lat}/${me.lng}`;
    $('#chat-input').focus();
  }

  async function markMessagesRead() {
    if (!state.activeCircleId) return;
    try {
      await api(`/api/circles/${state.activeCircleId}/messages/read`, { method: 'POST', body: {}, silent: true });
      if (state.membership) state.membership.lastMessageReadAt = new Date().toISOString();
      renderHeader();
    } catch (_) {}
  }

  async function markAlertsRead() {
    if (!state.activeCircleId) return;
    try {
      await api(`/api/circles/${state.activeCircleId}/alerts/read`, { method: 'POST', body: {} });
      state.alerts.forEach(alert => { alert.read = true; });
      renderAlerts();
      renderHeader();
    } catch (error) { toast(error.message, 'danger'); }
  }

  function openMemberDetail(id) {
    const member = state.members.find(item => item.id === id);
    if (!member) return;

    const isMe = member.id === state.profile?.id;
    const hasLocation = hasCoordinates(member);
    const isOnline = Boolean(member.online && member.sharing !== false);
    const color = /^#[0-9a-f]{6}$/i.test(member.color || '') ? member.color : '#0f6fff';
    const batteryValue = member.battery == null ? null : Math.max(0, Math.min(100, Math.round(Number(member.battery))));
    const batteryTone = batteryValue == null ? 'neutral' : batteryValue <= 20 ? 'danger' : batteryValue <= 50 ? 'warning' : 'success';
    const accuracyValue = member.accuracy == null ? null : Math.max(0, Math.round(Number(member.accuracy)));
    const coordinates = hasLocation ? `${Number(member.lat).toFixed(6)}, ${Number(member.lng).toFixed(6)}` : 'Localização ainda não recebida';
    const presenceTitle = isOnline ? 'Online agora' : member.sharing === false ? 'Partilha pausada' : 'Offline';
    const presenceSubtitle = isOnline
      ? (hasLocation ? `Localização actualizada ${timeAgo(member.updatedAt)}` : 'Ligado, a aguardar coordenadas do GPS')
      : `Última actualização ${timeAgo(member.updatedAt)}`;
    const memberTrips = (state.trips || []).filter(trip => trip.userId === member.id).length;

    openModal(`
      <section class="member-profile-modal" style="--member-color:${color}">
        <header class="member-profile-hero">
          <span class="member-hero-orb member-hero-orb-one"></span>
          <span class="member-hero-orb member-hero-orb-two"></span>
          <div class="member-profile-avatar" aria-hidden="true">
            ${escapeHtml(initials(member.name))}
            <i class="${isOnline ? 'online' : 'offline'}"></i>
          </div>
          <div class="member-profile-heading">
            <div class="member-profile-title-row">
              <h2>${escapeHtml(member.name)}${isMe ? '<span>Você</span>' : ''}</h2>
            </div>
            <p>${memberDetailIcon('shield')} ${escapeHtml(member.role || 'Membro')}</p>
            ${member.phone ? `<a href="tel:${escapeHtml(member.phone)}">${memberDetailIcon('phone')} ${escapeHtml(member.phone)}</a>` : '<small>Telefone não informado</small>'}
          </div>
        </header>

        <div class="member-profile-body">
          <div class="member-presence ${isOnline ? 'is-online' : 'is-offline'}">
            <span class="member-presence-icon">${memberDetailIcon(isOnline ? 'online' : 'offline')}</span>
            <div>
              <strong>${presenceTitle}</strong>
              <small>${presenceSubtitle}</small>
            </div>
            <span class="member-sharing-chip">${member.sharing === false ? 'Pausada' : 'A partilhar'}</span>
          </div>

          <div class="member-metric-grid">
            <article class="member-metric-card">
              <span class="member-metric-icon">${memberDetailIcon('location')}</span>
              <div><small>LOCALIZAÇÃO</small><strong>${hasLocation ? escapeHtml(member.status || 'No mapa') : 'Indisponível'}</strong><p>${hasLocation ? 'Coordenadas recebidas' : 'A aguardar GPS'}</p></div>
            </article>
            <article class="member-metric-card">
              <span class="member-metric-icon">${memberDetailIcon('target')}</span>
              <div><small>PRECISÃO GPS</small><strong>${accuracyValue == null ? '—' : `±${accuracyValue} m`}</strong><p>${accuracyValue == null ? 'Sem leitura' : accuracyValue <= 30 ? 'Precisão elevada' : accuracyValue <= 100 ? 'Precisão moderada' : 'Precisão reduzida'}</p></div>
            </article>
            <article class="member-metric-card ${batteryTone}">
              <span class="member-metric-icon">${memberDetailIcon('battery')}</span>
              <div><small>BATERIA</small><strong>${batteryValue == null ? '—' : `${batteryValue}%`}</strong><p>${batteryValue == null ? 'Não informada' : batteryValue <= 20 ? 'Bateria baixa' : batteryValue <= 50 ? 'Carga moderada' : 'Carga suficiente'}</p></div>
            </article>
            <article class="member-metric-card">
              <span class="member-metric-icon">${memberDetailIcon('clock')}</span>
              <div><small>ACTUALIZAÇÃO</small><strong>${timeAgo(member.updatedAt)}</strong><p>${member.updatedAt ? formatDateTime(member.updatedAt) : 'Sem registo'}</p></div>
            </article>
          </div>

          <div class="member-coordinate-card ${hasLocation ? '' : 'unavailable'}">
            <span>${memberDetailIcon('pin')}</span>
            <div><small>POSIÇÃO EXACTA</small><strong>${escapeHtml(coordinates)}</strong></div>
            ${hasLocation ? `<button id="copy-member-location" type="button" aria-label="Copiar coordenadas" title="Copiar coordenadas">${memberDetailIcon('copy')}</button>` : ''}
          </div>

          <div class="member-action-grid">
            ${hasLocation && !isMe ? `<button id="route-to-member" class="member-action primary" type="button"><span>${memberDetailIcon('route')}</span><b>Traçar rota</b><small>Melhor caminho</small></button>` : ''}
            ${hasLocation ? `<button id="center-member-map" class="member-action" type="button"><span>${memberDetailIcon('center')}</span><b>Ver no mapa</b><small>Centralizar posição</small></button>` : ''}
            <button id="view-member-trips" class="member-action" type="button"><span>${memberDetailIcon('history')}</span><b>Viagens</b><small>${memberTrips} registada${memberTrips === 1 ? '' : 's'}</small></button>
            ${member.activeTripId ? `<button id="view-active-trip" class="member-action active-trip-action" type="button"><span>${memberDetailIcon('trip')}</span><b>Em viagem</b><small>Acompanhar agora</small></button>` : ''}
          </div>
        </div>
      </section>
    `, 'member-detail-modal');

    $('#route-to-member')?.addEventListener('click', () => {
      closeModal();
      calculateRoute({ memberId: member.id, label: member.name }).catch(error => toast(error.message, 'danger'));
    });

    $('#center-member-map')?.addEventListener('click', () => {
      closeModal();
      switchView('map');
      setTimeout(() => {
        if (!map || !hasLocation) return;
        map.setView([member.lat, member.lng], Math.max(map.getZoom(), 17), { animate: true });
        markers.get(member.id)?.openTooltip();
      }, 120);
    });

    $('#view-member-trips')?.addEventListener('click', () => {
      closeModal();
      switchView('trips');
      setTimeout(() => {
        const select = $('#trip-member-filter');
        if (select) {
          select.value = member.id;
          renderTrips();
        }
      }, 80);
    });

    $('#copy-member-location')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(coordinates);
        toast('Coordenadas copiadas.', 'success');
      } catch (_) {
        toast(coordinates, 'success');
      }
    });

    $('#view-active-trip')?.addEventListener('click', () => {
      closeModal();
      const trip = state.activeTrips.find(item => item.id === member.activeTripId);
      if (trip) { state.selectedTrip = trip; drawSelectedTrip(trip, true); switchView('map'); }
    });
  }

  function memberDetailIcon(name) {
    const icons = {
      shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.7-2.9 8.1-7 10-4.1-1.9-7-5.3-7-10V6l7-3z"/><path d="M9.5 12l1.7 1.7 3.6-3.9"/></svg>',
      phone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.2 3.8l2.1 4.6-2 1.8c1.2 2.7 3.3 4.8 6 6l1.8-2 4.6 2.1-.5 3.5c-.1.8-.8 1.4-1.6 1.4C9.5 21.2 2.8 14.5 2.8 6.4c0-.8.6-1.5 1.4-1.6l3-.9z"/></svg>',
      online: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4 4L19 6.8"/></svg>',
      offline: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M18.4 10.4A7 7 0 0 0 7.7 6.1M5.6 9.2A7 7 0 0 0 16.3 18"/></svg>',
      location: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-5.3 7-12a7 7 0 1 0-14 0c0 6.7 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/></svg>',
      target: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
      battery: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="16" height="10" rx="2"/><path d="M21 10v4M7 10v4M11 10v4M15 10v4"/></svg>',
      clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
      pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s6.5-5 6.5-11.5a6.5 6.5 0 1 0-13 0C5.5 16 12 21 12 21z"/><circle cx="12" cy="9.5" r="2"/></svg>',
      copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>',
      route: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h2.5a3.5 3.5 0 0 0 0-7H9a3 3 0 0 1 0-6h7"/></svg>',
      center: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>',
      history: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.6"/><path d="M4 4v4.6h4.6M12 8v4l3 2"/></svg>',
      trip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 18l4-4 3 2 7-9"/><path d="M14 7h5v5"/></svg>'
    };
    return `<span class="member-svg-icon">${icons[name] || icons.location}</span>`;
  }

  function openInviteModal() {
    const code = state.circle?.code || '';
    openModal(`<span class="eyebrow">CONVIDAR MEMBRO</span><h2>Partilhe o código</h2><p>A outra pessoa deve criar a sua própria conta, clicar em <strong>Entrar com código</strong> e informar:</p><div class="invite-code">${escapeHtml(code)}</div><button id="modal-copy-code" class="btn primary wide">Copiar código</button><p class="muted">Cada membro controla a sua própria senha e a autorização de localização.</p>`);
    $('#modal-copy-code').addEventListener('click', copyCircleCode);
  }

  function openEditMemberModal(id) {
    const member = state.members.find(item => item.id === id);
    if (!member) return;
    openModal(`<span class="eyebrow">PERMISSÕES</span><h2>${escapeHtml(member.name)}</h2><form id="member-role-form" class="modal-form"><label>Função<select name="role"><option value="Membro" ${member.role === 'Membro' ? 'selected' : ''}>Membro</option><option value="Administrador" ${member.role === 'Administrador' ? 'selected' : ''}>Administrador</option></select></label><button class="btn primary wide">Guardar função</button></form>`);
    $('#member-role-form').addEventListener('submit', async event => {
      event.preventDefault();
      const role = new FormData(event.currentTarget).get('role');
      try {
        await api(`/api/circles/${state.activeCircleId}/members/${id}`, { method: 'PATCH', body: { role } });
        closeModal();
        toast('Função actualizada.', 'success');
      } catch (error) { toast(error.message, 'danger'); }
    });
  }

  async function removeMember(id) {
    const member = state.members.find(item => item.id === id);
    if (!member || !confirm(`Remover ${member.name} deste círculo?`)) return;
    try {
      await api(`/api/circles/${state.activeCircleId}/members/${id}`, { method: 'DELETE' });
      toast('Membro removido.', 'success');
    } catch (error) { toast(error.message, 'danger'); }
  }

  function openCreateCircleModal() {
    openModal(`<span class="eyebrow">NOVO GRUPO</span><h2>Criar círculo</h2><p>Use círculos separados para família, amigos, viagens ou equipas.</p><form id="circle-form" class="modal-form"><label>Nome do círculo<input name="name" required maxlength="50" placeholder="Ex.: Família, Viagem, Equipa"></label><button class="btn primary wide">Criar círculo</button></form>`);
    $('#circle-form').addEventListener('submit', async event => {
      event.preventDefault();
      const name = new FormData(event.currentTarget).get('name').trim();
      try {
        const result = await api('/api/circles', { method: 'POST', body: { name } });
        await refreshCircles();
        state.activeCircleId = result.circle.id;
        localStorage.setItem(ACTIVE_CIRCLE_KEY, state.activeCircleId);
        await refreshSnapshot(true);
        closeModal();
        toast('Novo círculo criado.', 'success');
      } catch (error) { toast(error.message, 'danger'); }
    });
  }

  function openJoinCircleModal() {
    openModal(`<span class="eyebrow">ENTRAR NUM CÍRCULO</span><h2>Use o código de convite</h2><p>Peça o código de seis caracteres ao proprietário do círculo.</p><form id="join-circle-form" class="modal-form"><label>Código<input name="code" required maxlength="6" style="text-transform:uppercase;letter-spacing:.2em" placeholder="ABC123"></label><button class="btn primary wide">Entrar no círculo</button></form>`);
    $('#join-circle-form').addEventListener('submit', async event => {
      event.preventDefault();
      const code = new FormData(event.currentTarget).get('code').trim().toUpperCase();
      try {
        const result = await api('/api/circles/join', { method: 'POST', body: { code } });
        await refreshCircles();
        state.activeCircleId = result.circle.id;
        localStorage.setItem(ACTIVE_CIRCLE_KEY, state.activeCircleId);
        await refreshSnapshot(true);
        closeModal();
        toast('Entrou no círculo.', 'success');
      } catch (error) { toast(error.message, 'danger'); }
    });
  }

  async function leaveOrDeleteCircle() {
    if (!state.circle) return;
    const owner = state.circle.ownerId === state.profile?.id;
    const action = owner ? 'eliminar permanentemente' : 'sair de';
    if (!confirm(`Deseja ${action} o círculo “${state.circle.name}”?`)) return;
    try {
      if (owner) await api(`/api/circles/${state.circle.id}`, { method: 'DELETE' });
      else await api(`/api/circles/${state.circle.id}/leave`, { method: 'POST', body: {} });
      await refreshCircles();
      await refreshSnapshot(true);
      toast(owner ? 'Círculo eliminado.' : 'Saiu do círculo.', 'success');
    } catch (error) { toast(error.message, 'danger'); }
  }

  function openAddPlaceModal() { if (isCurrentUserManager()) openPlaceModal(); }
  function openEditPlaceModal(id) { if (isCurrentUserManager()) openPlaceModal(state.places.find(item => item.id === id)); }

  function openPlaceModal(place = null) {
    const lastPoint = JSON.parse(sessionStorage.getItem('c360-last-map-point') || 'null');
    const self = currentMember();
    const lat = Number(place?.lat ?? lastPoint?.lat ?? self?.lat ?? FALLBACK_CENTER[0]);
    const lng = Number(place?.lng ?? lastPoint?.lng ?? self?.lng ?? FALLBACK_CENTER[1]);
    const radius = Math.min(5000, Math.max(50, Number(place?.radius || 300)));
    const icon = place?.icon || '⌂';
    destroyPlacePicker();
    const icons = [
      ['⌂', 'Casa', 'home'],
      ['▣', 'Trabalho', 'work'],
      ['◆', 'Escola', 'school'],
      ['✚', 'Saúde', 'health'],
      ['★', 'Favorito', 'star']
    ];

    openModal(`<div class="place-editor-shell">
      <header class="place-editor-header">
        <div class="place-editor-title-icon">${placeSvgIcon('pin')}</div>
        <div><span class="eyebrow">${place ? 'EDITAR LUGAR' : 'NOVO LUGAR'}</span><h2>${place ? escapeHtml(place.name) : 'Criar um lugar seguro'}</h2><p>Escolha o ponto exacto e defina a área que deverá gerar alertas.</p></div>
      </header>
      <div class="place-editor-grid">
        <section class="place-editor-form-pane">
          <form id="place-form" class="place-premium-form">
            <div class="place-form-section">
              <div class="place-section-heading"><span>1</span><div><strong>Encontre o local</strong><small>Pesquise ou use a sua posição actual</small></div></div>
              <div class="place-search-wrap">
                <span class="place-search-icon">${placeSvgIcon('search')}</span>
                <input id="place-search-input" type="search" autocomplete="off" placeholder="Pesquisar rua, bairro ou estabelecimento" aria-label="Pesquisar local" />
                <button id="place-search-btn" type="button" aria-label="Pesquisar">${placeSvgIcon('arrow')}</button>
              </div>
              <div id="place-search-results" class="place-search-results hidden" aria-live="polite"></div>
              <button id="place-current-location" type="button" class="place-current-btn">
                <span>${placeSvgIcon('target')}</span><span><b>Usar a minha localização actual</b><small id="place-current-helper">Obter coordenadas precisas deste dispositivo</small></span><i>›</i>
              </button>
              <div class="place-selected-location">
                <span>${placeSvgIcon('selected')}</span>
                <div><small>PONTO SELECCIONADO</small><strong id="place-selected-address">${escapeHtml(place?.address || 'A identificar o endereço…')}</strong><p id="place-selected-coordinates">${lat.toFixed(6)}, ${lng.toFixed(6)}</p></div>
              </div>
            </div>

            <div class="place-form-section">
              <div class="place-section-heading"><span>2</span><div><strong>Identifique o lugar</strong><small>Nome, tipo e descrição</small></div></div>
              <label class="place-field"><span>Nome do lugar</span><input name="name" required maxlength="60" value="${escapeHtml(place?.name || '')}" placeholder="Ex.: Minha casa" /></label>
              <label class="place-field"><span>Endereço ou referência</span><textarea id="place-address-input" name="address" maxlength="120" rows="2" placeholder="O endereço será preenchido ao seleccionar o ponto">${escapeHtml(place?.address || '')}</textarea></label>
              <div class="place-icon-label">Tipo de lugar</div>
              <div class="place-icon-options">
                ${icons.map(([value, label, iconName]) => `<label class="place-icon-option"><input type="radio" name="icon" value="${value}" ${value === icon ? 'checked' : ''}><span>${placeSvgIcon(iconName)}</span><b>${label}</b></label>`).join('')}
              </div>
            </div>

            <div class="place-form-section place-area-section">
              <div class="place-section-heading"><span>3</span><div><strong>Defina a área</strong><small>O círculo no mapa mostra o limite do lugar</small></div></div>
              <div class="place-radius-row"><span>Raio da zona</span><strong id="place-radius-value">${formatDistance(radius)}</strong></div>
              <input id="place-radius-range" class="place-radius-range" name="radius" type="range" min="50" max="5000" step="10" value="${radius}" />
              <div class="place-radius-scale"><span>50 m</span><span>5 km</span></div>
              <div class="place-radius-presets">
                ${[100, 300, 500, 1000].map(value => `<button type="button" data-place-radius="${value}" class="${radius === value ? 'active' : ''}">${formatDistance(value)}</button>`).join('')}
              </div>
              <label class="place-alert-toggle"><input name="alerts" type="checkbox" ${place?.alerts !== false ? 'checked' : ''}><span class="place-toggle-track"></span><span>${placeSvgIcon('bell')}<b>Alertas de entrada e saída</b><small>O círculo será avisado quando um membro atravessar esta área.</small></span></label>
            </div>

            <input id="place-lat-input" name="lat" type="hidden" value="${lat}" />
            <input id="place-lng-input" name="lng" type="hidden" value="${lng}" />
            <div class="place-form-actions">
              ${place ? '<button type="button" id="delete-place" class="btn danger">Eliminar</button>' : '<button type="button" id="cancel-place" class="btn light">Cancelar</button>'}
              <button id="save-place-btn" class="btn primary" type="submit">${place ? 'Guardar alterações' : 'Criar lugar'}</button>
            </div>
          </form>
        </section>

        <section class="place-editor-map-pane">
          <div class="place-map-topbar"><div><span>${placeSvgIcon('map')}</span><div><strong>Seleccione no mapa</strong><small>Toque ou arraste o balão para ajustar</small></div></div><span id="place-map-radius-badge">Área de ${formatDistance(radius)}</span></div>
          <div id="place-picker-map" aria-label="Mapa para seleccionar o lugar"></div>
          <button id="place-map-locate" class="place-map-locate" type="button" title="Usar localização actual">${placeSvgIcon('target')}</button>
          <div class="place-map-instruction">${placeSvgIcon('hand')}<span>Toque no mapa para mover o lugar. Arraste o balão para maior precisão.</span></div>
          <div id="place-map-unavailable" class="place-map-unavailable hidden"><strong>Mapa indisponível</strong><span>Ainda pode usar a localização actual ou as coordenadas guardadas.</span></div>
        </section>
      </div>
    </div>`, 'place-editor-modal');

    requestAnimationFrame(() => initializePlacePicker(lat, lng, radius));

    const searchInput = $('#place-search-input');
    searchInput.addEventListener('input', () => {
      clearTimeout(placeSearchTimer);
      const query = searchInput.value.trim();
      if (query.length < 3) return hidePlaceSearchResults();
      placeSearchTimer = setTimeout(() => searchPlaces(query), 450);
    });
    searchInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        searchPlaces(searchInput.value.trim());
      }
    });
    $('#place-search-btn').addEventListener('click', () => searchPlaces(searchInput.value.trim()));
    $('#place-current-location').addEventListener('click', useCurrentLocationForPlace);
    $('#place-map-locate').addEventListener('click', useCurrentLocationForPlace);
    $('#cancel-place')?.addEventListener('click', closeModal);

    const radiusRange = $('#place-radius-range');
    radiusRange.addEventListener('input', () => updatePlacePickerRadius(Number(radiusRange.value)));
    $$('[data-place-radius]').forEach(button => button.addEventListener('click', () => updatePlacePickerRadius(Number(button.dataset.placeRadius), true)));

    $('#place-form').addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const body = {
        name: data.get('name'),
        address: data.get('address'),
        lat: Number(data.get('lat')),
        lng: Number(data.get('lng')),
        radius: Number(data.get('radius')),
        icon: data.get('icon'),
        alerts: data.get('alerts') === 'on'
      };
      const button = $('#save-place-btn');
      setButtonBusy(button, true, place ? 'A guardar…' : 'A criar…');
      try {
        const url = place ? `/api/circles/${state.activeCircleId}/places/${place.id}` : `/api/circles/${state.activeCircleId}/places`;
        await api(url, { method: place ? 'PATCH' : 'POST', body });
        closeModal();
        toast(place ? 'Lugar actualizado.' : 'Lugar criado com sucesso.', 'success');
      } catch (error) {
        setButtonBusy(button, false);
        toast(error.message, 'danger');
      }
    });

    $('#delete-place')?.addEventListener('click', async () => {
      if (!confirm(`Eliminar o lugar “${place.name}”?`)) return;
      try {
        await api(`/api/circles/${state.activeCircleId}/places/${place.id}`, { method: 'DELETE' });
        closeModal();
        toast('Lugar eliminado.', 'success');
      } catch (error) { toast(error.message, 'danger'); }
    });

    if (!place?.address) reverseGeocodePlace(lat, lng, false);
  }

  function initializePlacePicker(lat, lng, radius) {
    const container = $('#place-picker-map');
    if (!container || !window.L) {
      $('#place-map-unavailable')?.classList.remove('hidden');
      return;
    }
    placePickerMap = L.map(container, { zoomControl: false, attributionControl: true, preferCanvas: true }).setView([lat, lng], 16);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(placePickerMap);
    L.control.zoom({ position: 'bottomright' }).addTo(placePickerMap);
    const profileColor = /^#[0-9a-f]{6}$/i.test(state.profile?.color || '') ? state.profile.color : '#0f6fff';
    const icon = L.divIcon({
      className: 'c360-place-picker-icon',
      html: `<div class="c360-place-picker-balloon" style="--place-color:${profileColor}">${placeSvgIcon('pinSolid')}</div>`,
      iconSize: [52, 64],
      iconAnchor: [26, 58]
    });
    placePickerMarker = L.marker([lat, lng], { icon, draggable: true, keyboard: true, title: 'Local seleccionado' }).addTo(placePickerMap);
    placePickerRadius = L.circle([lat, lng], {
      radius,
      color: profileColor,
      weight: 2,
      opacity: .9,
      fillColor: profileColor,
      fillOpacity: .12
    }).addTo(placePickerMap);
    placePickerMarker.on('dragend', event => {
      const point = event.target.getLatLng();
      setPlacePickerPoint(point.lat, point.lng, { reverse: true, recenter: false });
    });
    placePickerMap.on('click', event => setPlacePickerPoint(event.latlng.lat, event.latlng.lng, { reverse: true, recenter: false }));
    setTimeout(() => {
      if (!placePickerMap) return;
      placePickerMap.invalidateSize();
      fitPlacePickerArea();
    }, 140);
  }

  function destroyPlacePicker() {
    clearTimeout(placeSearchTimer);
    placeSearchTimer = null;
    placeSearchSequence += 1;
    placeReverseSequence += 1;
    if (placePickerMap) {
      try { placePickerMap.remove(); } catch (_) {}
    }
    placePickerMap = null;
    placePickerMarker = null;
    placePickerRadius = null;
  }

  function setPlacePickerPoint(lat, lng, options = {}) {
    lat = Number(lat);
    lng = Number(lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    $('#place-lat-input').value = lat;
    $('#place-lng-input').value = lng;
    $('#place-selected-coordinates').textContent = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    placePickerMarker?.setLatLng([lat, lng]);
    placePickerRadius?.setLatLng([lat, lng]);
    if (options.recenter !== false && placePickerMap) placePickerMap.setView([lat, lng], Math.max(placePickerMap.getZoom(), 16), { animate: true });
    if (options.address) applySelectedPlaceAddress(options.address, options.name);
    if (options.reverse) reverseGeocodePlace(lat, lng, true);
  }

  function updatePlacePickerRadius(value, fit = false) {
    const radius = Math.min(5000, Math.max(50, Math.round(Number(value) || 300)));
    const range = $('#place-radius-range');
    if (range) range.value = radius;
    $('#place-radius-value').textContent = formatDistance(radius);
    $('#place-map-radius-badge').textContent = `Área de ${formatDistance(radius)}`;
    placePickerRadius?.setRadius(radius);
    $$('[data-place-radius]').forEach(button => button.classList.toggle('active', Number(button.dataset.placeRadius) === radius));
    if (fit) fitPlacePickerArea();
  }

  function fitPlacePickerArea() {
    if (!placePickerMap || !placePickerRadius) return;
    placePickerMap.fitBounds(placePickerRadius.getBounds(), { padding: [46, 46], maxZoom: 17, animate: true });
  }

  async function searchPlaces(query) {
    query = String(query || '').trim();
    if (query.length < 3) {
      toast('Digite pelo menos três caracteres para pesquisar.', 'danger');
      return;
    }
    const resultsBox = $('#place-search-results');
    if (!resultsBox) return;
    const sequence = ++placeSearchSequence;
    resultsBox.classList.remove('hidden');
    resultsBox.innerHTML = `<div class="place-search-state"><span class="place-loading-ring"></span><div><strong>A pesquisar…</strong><small>A procurar locais correspondentes</small></div></div>`;
    const lat = Number($('#place-lat-input')?.value);
    const lng = Number($('#place-lng-input')?.value);
    try {
      const params = new URLSearchParams({ q: query });
      if (Number.isFinite(lat) && Number.isFinite(lng)) { params.set('lat', lat); params.set('lng', lng); }
      const payload = await api(`/api/geocoding/search?${params}`);
      if (sequence !== placeSearchSequence) return;
      renderPlaceSearchResults(payload.results || []);
    } catch (error) {
      if (sequence !== placeSearchSequence) return;
      resultsBox.innerHTML = `<div class="place-search-state error">${placeSvgIcon('warning')}<div><strong>Pesquisa indisponível</strong><small>${escapeHtml(error.message)}</small></div></div>`;
    }
  }

  function renderPlaceSearchResults(results) {
    const box = $('#place-search-results');
    if (!box) return;
    if (!results.length) {
      box.innerHTML = `<div class="place-search-state">${placeSvgIcon('search')}<div><strong>Nenhum local encontrado</strong><small>Tente incluir o bairro, cidade ou uma referência.</small></div></div>`;
      return;
    }
    box.innerHTML = results.map((result, index) => `<button type="button" class="place-search-result" data-place-result="${index}">
      <span>${placeSvgIcon(placeSearchIconName(result.category, result.type))}</span>
      <div><strong>${escapeHtml(result.name || 'Local encontrado')}</strong><small>${escapeHtml(result.displayName || result.address || '')}</small></div><i>›</i>
    </button>`).join('');
    $$('[data-place-result]').forEach(button => button.addEventListener('click', () => {
      const result = results[Number(button.dataset.placeResult)];
      if (!result) return;
      setPlacePickerPoint(result.lat, result.lng, { address: result.address || result.displayName, name: result.name, recenter: true });
      if (placePickerMap) placePickerMap.setZoom(17);
      const nameInput = $('#place-form [name="name"]');
      if (nameInput && !nameInput.value.trim() && result.name && result.name !== 'Local seleccionado') nameInput.value = result.name;
      $('#place-search-input').value = result.name || '';
      hidePlaceSearchResults();
      toast('Local seleccionado no mapa.', 'success');
    }));
  }

  function hidePlaceSearchResults() {
    placeSearchSequence += 1;
    const box = $('#place-search-results');
    if (!box) return;
    box.classList.add('hidden');
    box.innerHTML = '';
  }

  async function reverseGeocodePlace(lat, lng, showLoading = true) {
    const sequence = ++placeReverseSequence;
    const selected = $('#place-selected-address');
    if (showLoading && selected) selected.textContent = 'A identificar o endereço…';
    try {
      const payload = await api(`/api/geocoding/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
      if (sequence !== placeReverseSequence || !payload.result) return;
      applySelectedPlaceAddress(payload.result.address || payload.result.displayName, payload.result.name);
    } catch (_) {
      if (sequence !== placeReverseSequence) return;
      if (selected) selected.textContent = 'Ponto seleccionado no mapa';
    }
  }

  function applySelectedPlaceAddress(address, suggestedName = '') {
    const cleanAddress = String(address || '').trim();
    const selected = $('#place-selected-address');
    const addressInput = $('#place-address-input');
    if (selected) selected.textContent = cleanAddress || 'Ponto seleccionado no mapa';
    if (addressInput && cleanAddress) addressInput.value = cleanAddress.slice(0, 120);
    const nameInput = $('#place-form [name="name"]');
    if (nameInput && !nameInput.value.trim() && suggestedName && suggestedName !== 'Local seleccionado') nameInput.placeholder = `Ex.: ${suggestedName}`;
  }

  async function useCurrentLocationForPlace() {
    const button = $('#place-current-location');
    const helper = $('#place-current-helper');
    const setBusy = busy => {
      if (!button) return;
      button.disabled = busy;
      button.classList.toggle('is-loading', busy);
      if (helper && busy) helper.textContent = 'A obter localização precisa…';
    };
    const usePoint = (lat, lng, accuracy) => {
      setBusy(false);
      if (helper) helper.textContent = accuracy ? `Precisão aproximada de ${Math.round(accuracy)} m` : 'Localização deste dispositivo seleccionada';
      setPlacePickerPoint(lat, lng, { reverse: true, recenter: true });
      if (placePickerMap) placePickerMap.setZoom(17);
      toast('Localização actual seleccionada.', 'success');
    };
    setBusy(true);
    if (IS_NATIVE_APP) {
      try {
        const geo = getNativePlugin('Geolocation');
        await geo?.requestPermissions?.({ permissions: ['location', 'coarseLocation'] });
        const position = await geo?.getCurrentPosition?.({ enableHighAccuracy: true, timeout: 15000, maximumAge: 3000 });
        if (!position) throw new Error('GPS indisponível');
        return usePoint(position.coords.latitude, position.coords.longitude, position.coords.accuracy);
      } catch (_) {
        const self = currentMember();
        if (hasCoordinates(self)) return usePoint(self.lat, self.lng, self.accuracy);
        setBusy(false);
        if (helper) helper.textContent = 'Autorize a localização nas definições da aplicação';
        toast('Não foi possível obter a localização actual.', 'danger');
        return;
      }
    }
    if (!navigator.geolocation) {
      const self = currentMember();
      if (hasCoordinates(self)) return usePoint(self.lat, self.lng, self.accuracy);
      setBusy(false);
      toast('Este dispositivo não disponibiliza geolocalização.', 'danger');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      position => usePoint(position.coords.latitude, position.coords.longitude, position.coords.accuracy),
      () => {
        const self = currentMember();
        if (hasCoordinates(self)) return usePoint(self.lat, self.lng, self.accuracy);
        setBusy(false);
        if (helper) helper.textContent = 'Autorize o GPS nas definições do navegador';
        toast('Não foi possível obter a localização actual.', 'danger');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 3000 }
    );
  }

  function placeSearchIconName(category = '', type = '') {
    const value = `${category} ${type}`.toLowerCase();
    if (/school|college|university|education/.test(value)) return 'school';
    if (/hospital|clinic|pharmacy|health/.test(value)) return 'health';
    if (/house|residential|apartment|building/.test(value)) return 'home';
    if (/office|commercial|company|work/.test(value)) return 'work';
    if (/restaurant|cafe|shop|market/.test(value)) return 'shop';
    return 'pin';
  }

  function placeSvgIcon(name) {
    const icons = {
      search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>',
      arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
      target: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
      selected: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>',
      pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>',
      pinSolid: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-7.1 8-13a8 8 0 1 0-16 0c0 5.9 8 13 8 13Z"/><circle cx="12" cy="9" r="3"/></svg>',
      map: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 6 5-3 8 3 5-3v15l-5 3-8-3-5 3Z"/><path d="M8 3v15M16 6v15"/></svg>',
      hand: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 11V6a2 2 0 0 1 4 0v5-7a2 2 0 0 1 4 0v7-5a2 2 0 0 1 4 0v8c0 5-3 8-8 8h-1c-3 0-5-2-7-5l-2-3a2 2 0 0 1 3-2l3 3"/></svg>',
      bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z"/><path d="M10 21h4"/></svg>',
      home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 9-8 9 8"/><path d="M5 10v11h14V10M9 21v-7h6v7"/></svg>',
      work: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3M3 12h18M10 12v2h4v-2"/></svg>',
      school: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m2 9 10-5 10 5-10 5Z"/><path d="M6 11v5c3 3 9 3 12 0v-5M22 9v7"/></svg>',
      health: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3h8v5h5v8h-5v5H8v-5H3V8h5Z"/></svg>',
      star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z"/></svg>',
      shop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v11h16V10M3 10l2-7h14l2 7"/><path d="M3 10c1 2 3 2 4 0 1 2 3 2 5 0 1 2 3 2 5 0 1 2 3 2 4 0"/></svg>',
      warning: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 21h20Z"/><path d="M12 9v5M12 18h.01"/></svg>'
    };
    return `<span class="place-svg-icon">${icons[name] || icons.pin}</span>`;
  }


  function openEditProfileModal() {
    const profile = state.profile;
    openModal(`<span class="eyebrow">EDITAR PERFIL</span><h2>Dados pessoais</h2><form id="edit-profile-form" class="modal-form"><label>Nome<input name="name" required value="${escapeHtml(profile.name)}"></label><label>Telefone<input name="phone" required value="${escapeHtml(profile.phone || '')}"></label><label>Cor<input name="color" type="color" value="${profile.color}"></label><button class="btn primary wide">Guardar perfil</button></form>`);
    $('#edit-profile-form').addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      try {
        const result = await api('/api/me', { method: 'PATCH', body: { name: data.get('name'), phone: data.get('phone'), color: data.get('color') } });
        state.profile = result.user;
        closeModal();
        renderAll();
        toast('Perfil actualizado.', 'success');
      } catch (error) { toast(error.message, 'danger'); }
    });
  }

  function openPasswordModal() {
    openModal(`<span class="eyebrow">SEGURANÇA</span><h2>Alterar senha</h2><form id="password-form" class="modal-form"><label>Senha actual<input name="currentPassword" type="password" required autocomplete="current-password"></label><label>Nova senha<input name="newPassword" type="password" minlength="6" required autocomplete="new-password"></label><button class="btn primary wide">Alterar senha</button></form>`);
    $('#password-form').addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      try {
        await api('/api/me/password', { method: 'PATCH', body: { currentPassword: data.get('currentPassword'), newPassword: data.get('newPassword') } });
        closeModal();
        toast('Senha alterada.', 'success');
      } catch (error) { toast(error.message, 'danger'); }
    });
  }

  async function toggleSetting(key) {
    if (key === 'browserNotifications' && !state.settings[key]) {
      if (!('Notification' in window)) return toast('Este navegador não suporta notificações.', 'danger');
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return toast('Permissão de notificações não concedida.', 'danger');
    }
    const next = !state.settings[key];
    try {
      const result = await api('/api/me/settings', { method: 'PATCH', body: { [key]: next } });
      state.settings = { ...state.settings, ...result.settings };
      state.profile.settings = state.settings;
      if (key === 'dataSaver' && state.membership?.sharing !== false) {
        stopGeolocation();
        startGeolocationWatch();
      }
      renderAlerts();
      renderSettings();
    } catch (error) { toast(error.message, 'danger'); }
  }

  function copyCircleCode() {
    const code = state.circle?.code;
    if (!code) return;
    navigator.clipboard?.writeText(code).then(() => toast(`Código ${code} copiado.`, 'success')).catch(() => prompt('Copie o código:', code));
  }

  function openRoute() {
    const members = state.members.filter(member => member.id !== state.profile?.id && hasCoordinates(member));
    const lastPoint = sessionStorage.getItem('c360-last-map-point');
    const saved = lastPoint ? JSON.parse(lastPoint) : null;
    openModal(`<span class="eyebrow">ROTAS</span><h2>Escolha o destino</h2><p>A rota começa na sua localização actual e pode terminar num membro ou num ponto escolhido no mapa.</p><form id="route-form" class="modal-form"><label>Membro do círculo<select name="memberId"><option value="">Escolher ponto no mapa</option>${members.map(member => `<option value="${member.id}">${escapeHtml(member.name)} — ${escapeHtml(member.status || '')}</option>`).join('')}</select></label>${saved ? `<label class="consent"><input name="useSaved" type="checkbox"> <span>Usar último ponto tocado no mapa (${saved.lat.toFixed(5)}, ${saved.lng.toFixed(5)})</span></label>` : ''}<button class="btn primary wide">Calcular melhor caminho</button><button id="choose-map-point" type="button" class="btn outline wide">Escolher destino directamente no mapa</button></form>`);
    $('#choose-map-point').addEventListener('click', () => {
      routeSelectionMode = true;
      closeModal();
      switchView('map');
      toast('Toque no ponto de destino no mapa.', 'success');
    });
    $('#route-form').addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const memberId = data.get('memberId');
      const useSaved = data.get('useSaved') === 'on';
      closeModal();
      if (memberId) return calculateRoute({ memberId, label: state.members.find(item => item.id === memberId)?.name });
      if (useSaved && saved) return calculateRoute({ to: saved, label: 'Ponto escolhido' });
      routeSelectionMode = true;
      switchView('map');
      toast('Toque no ponto de destino no mapa.', 'success');
    });
  }

  async function calculateRoute({ memberId = null, to = null, label = 'Destino' }) {
    const me = currentMember();
    if (!hasCoordinates(me) && !lastLocation) throw new Error('A sua localização ainda não está disponível. Active o GPS primeiro.');
    const body = { from: hasCoordinates(me) ? { lat: me.lat, lng: me.lng } : lastLocation };
    if (memberId) body.memberId = memberId;
    else body.to = to;
    updateSyncLabel('A calcular a melhor rota…');
    const result = await api(`/api/circles/${state.activeCircleId}/route`, { method: 'POST', body });
    drawRoutes(result.routes || [], label);
    switchView('map');
    updateSyncLabel(`Rota calculada por ${result.provider}`);
    showRouteChoices(result.routes || [], label);
  }

  function drawRoutes(routes, label) {
    clearMapLayers(routeLayers);
    routes.forEach((route, index) => {
      if (!route.geometry?.length) return;
      const layer = L.polyline(route.geometry, {
        color: '#0f6fff',
        weight: index === 0 ? 7 : 5,
        opacity: index === 0 ? .95 : .38,
        dashArray: index === 0 ? null : '8 10',
        lineCap: 'round'
      }).addTo(map);
      layer.bindTooltip(`${index === 0 ? 'Melhor rota' : `Alternativa ${index + 1}`} para ${escapeHtml(label)} • ${formatDistance(route.distanceMeters)} • ${formatDuration(route.durationSeconds)}`);
      routeLayers.push(layer);
    });
    const primary = routeLayers[0];
    if (primary) map.fitBounds(primary.getBounds(), { padding: [45, 45], maxZoom: 17 });
  }

  function showRouteChoices(routes, label) {
    if (!routes.length) return;
    openModal(`<span class="eyebrow">CAMINHOS ENCONTRADOS</span><h2>Rota para ${escapeHtml(label)}</h2><div class="route-options">${routes.map((route, index) => `<button class="route-option ${index === 0 ? 'recommended' : ''}" data-route-index="${index}"><strong>${index === 0 ? 'Melhor rota' : `Alternativa ${index + 1}`}</strong><span>${formatDistance(route.distanceMeters)} • ${formatDuration(route.durationSeconds)}</span><small>${route.steps?.slice(0, 3).map(step => escapeHtml(step.name)).filter(Boolean).join(' → ') || 'Percurso calculado pela rede viária'}</small></button>`).join('')}</div><button id="clear-route" class="btn outline wide">Limpar rota</button>`);
    $$('.route-option').forEach(button => button.addEventListener('click', () => {
      const index = Number(button.dataset.routeIndex);
      routeLayers.forEach((layer, layerIndex) => layer.setStyle({ weight: layerIndex === index ? 7 : 5, opacity: layerIndex === index ? .95 : .3, dashArray: layerIndex === index ? null : '8 10' }));
      map.fitBounds(routeLayers[index].getBounds(), { padding: [45, 45], maxZoom: 17 });
      closeModal();
    }));
    $('#clear-route').addEventListener('click', () => { clearMapLayers(routeLayers); closeModal(); });
  }

  function renderTrips() {
    const select = $('#trip-member-filter');
    const list = $('#trips-list');
    const activeList = $('#active-trips-list');
    if (!select || !list || !activeList) return;
    const currentValue = select.value || '';
    select.innerHTML = `<option value="">Todos os membros</option>${state.members.map(member => `<option value="${member.id}">${escapeHtml(member.name)}${member.id === state.profile?.id ? ' (Você)' : ''}</option>`).join('')}`;
    select.value = state.members.some(member => member.id === currentValue) ? currentValue : '';
    if (!select.dataset.bound) {
      select.dataset.bound = '1';
      select.addEventListener('change', renderTrips);
    }
    const filterId = select.value;
    const activeTrips = (state.activeTrips || []).filter(trip => !filterId || trip.userId === filterId);
    activeList.innerHTML = activeTrips.map(trip => tripCard(trip, true)).join('') || '<div class="empty-state">Nenhuma viagem está em curso.</div>';
    const completed = (state.trips || []).filter(trip => trip.status !== 'active' && (!filterId || trip.userId === filterId));
    list.innerHTML = completed.map(trip => tripCard(trip, false)).join('') || '<div class="empty-state">Ainda não existem viagens concluídas para este filtro.</div>';
    $$('[data-trip-id]').forEach(button => button.addEventListener('click', () => openTrip(button.dataset.tripId)));
  }

  function tripCard(trip, active) {
    const member = state.members.find(item => item.id === trip.userId);
    return `<button class="trip-card ${active ? 'active-trip' : ''}" data-trip-id="${trip.id}"><div class="trip-icon">${active ? '●' : '↗'}</div><div><strong>${escapeHtml(member?.name || 'Membro')} ${active ? 'está em viagem' : `• ${escapeHtml(trip.startLabel || 'Origem')} → ${escapeHtml(trip.endLabel || 'Destino')}`}</strong><span>${formatDistance(trip.distanceMeters)} • ${formatDuration(trip.durationSeconds)} • ${Math.round(trip.maxSpeed || 0)} km/h máx.</span><small>${formatDateTime(trip.startedAt)}${trip.endedAt ? ` — ${formatTime(trip.endedAt)}` : ' • em tempo real'}</small></div><b>›</b></button>`;
  }

  async function openTrip(tripId) {
    let trip = state.activeTrips.find(item => item.id === tripId);
    if (!trip) {
      const result = await api(`/api/circles/${state.activeCircleId}/trips/${tripId}?match=true`);
      trip = result.trip;
    }
    if (!trip) return;
    state.selectedTrip = trip;
    drawSelectedTrip(trip, true);
    switchView('map');
    const member = state.members.find(item => item.id === trip.userId);
    toast(`Percurso de ${member?.name || 'membro'} mostrado no mapa.`, 'success');
  }

  function drawSelectedTrip(trip, fit = true) {
    if (!map || !trip) return;
    if (selectedTripLayer && map.hasLayer(selectedTripLayer)) map.removeLayer(selectedTripLayer);
    const coordinates = trip.matchedGeometry?.length >= 2 ? trip.matchedGeometry : (trip.points || []).map(point => [point.lat, point.lng]);
    if (coordinates.length < 2) return;
    selectedTripLayer = L.polyline(coordinates, { color: '#0f6fff', weight: 8, opacity: .9, lineCap: 'round', lineJoin: 'round' }).addTo(map);
    const start = L.circleMarker(coordinates[0], { radius: 7, color: '#fff', weight: 3, fillColor: '#16a36a', fillOpacity: 1 }).addTo(map);
    const end = L.circleMarker(coordinates.at(-1), { radius: 7, color: '#fff', weight: 3, fillColor: trip.status === 'active' ? '#0f6fff' : '#e11d48', fillOpacity: 1 }).addTo(map);
    tripLayers.push(start, end);
    if (fit) map.fitBounds(selectedTripLayer.getBounds(), { padding: [45, 45], maxZoom: 18 });
  }

  async function exportJson() {
    try {
      const response = await fetch(serverUrl('/api/account/export'), { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw await responseError(response);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `circulo360-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast('Cópia JSON descarregada.', 'success');
    } catch (error) { toast(error.message, 'danger'); }
  }

  function deleteAccount() {
    openModal(`<span class="eyebrow">ELIMINAR CONTA</span><h2>Confirmação necessária</h2><p>Esta operação é permanente. Informe a sua senha para continuar.</p><form id="delete-account-form" class="modal-form"><label>Senha<input name="password" type="password" required autocomplete="current-password"></label><button class="btn danger wide">Eliminar definitivamente</button></form>`);
    $('#delete-account-form').addEventListener('submit', async event => {
      event.preventDefault();
      if (!confirm('Tem a certeza de que deseja eliminar definitivamente a conta?')) return;
      const password = new FormData(event.currentTarget).get('password');
      try {
        await api('/api/account', { method: 'DELETE', body: { password } });
        logout(false);
      } catch (error) { toast(error.message, 'danger'); }
    });
  }

  function logout(confirmFirst = true) {
    if (confirmFirst && !confirm('Terminar a sessão neste dispositivo?')) return;
    void revokeNativeTrackingToken();
    stopRealtimeServices();
    token = '';
    localStorage.removeItem(TOKEN_KEY);
    state = emptyState();
    showAuth('login');
    closeModal();
  }

  function setToken(value) {
    token = value;
    localStorage.setItem(TOKEN_KEY, token);
  }

  async function api(url, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (options.auth !== false && token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(serverUrl(url), {
        method: options.method || 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        cache: 'no-store'
      });
    } catch (_) {
      const error = new Error('Não foi possível ligar ao servidor.');
      error.status = 0;
      throw error;
    }
    if (!response.ok) {
      const error = await responseError(response);
      if (response.status === 401 && options.auth !== false) handleSessionError(error);
      throw error;
    }
    if (response.status === 204) return null;
    return response.json();
  }

  async function responseError(response) {
    let message = `Erro ${response.status}.`;
    try { message = (await response.json()).error || message; } catch (_) {}
    const error = new Error(message);
    error.status = response.status;
    return error;
  }

  function handleSessionError(error) {
    if (error?.status === 401) {
      token = '';
      localStorage.removeItem(TOKEN_KEY);
      stopRealtimeServices();
      showAuth('login');
      toast('A sessão expirou. Entre novamente.', 'danger');
    } else {
      throw error;
    }
  }

  function openModal(html, modifier = '') {
    const modal = $('#modal');
    modal.className = `modal${modifier ? ` ${modifier}` : ''}`;
    $('#modal-content').innerHTML = html;
    $('#modal-backdrop').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    destroyPlacePicker();
    $('#modal-backdrop').classList.add('hidden');
    $('#modal-content').innerHTML = '';
    $('#modal').className = 'modal';
    document.body.style.overflow = '';
  }
  function toast(message, type = '') {
    const element = document.createElement('div');
    element.className = `toast ${type}`;
    element.textContent = message;
    $('#toast-stack').appendChild(element);
    setTimeout(() => element.remove(), 3800);
  }
  function updateSyncLabel(message = 'Sincronizado com o servidor') {
    const label = $('#sync-status');
    if (label) label.textContent = message;
  }
  function setButtonBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      button.dataset.originalText = button.textContent;
      button.textContent = label;
      button.disabled = true;
    } else {
      button.textContent = button.dataset.originalText || button.textContent;
      button.disabled = false;
    }
  }
  function notifyBrowser(title, body) {
    if (state.settings.browserNotifications && 'Notification' in window && Notification.permission === 'granted') new Notification(title, { body, icon: 'assets/icon.svg' });
  }
  function currentMember() { return state.members.find(member => member.id === state.profile?.id); }
  function isCurrentUserManager() { return Boolean(state.circle && state.membership && (state.circle.ownerId === state.profile?.id || state.membership.role === 'Administrador')); }
  function hasCoordinates(member) { return Boolean(member && Number.isFinite(member.lat) && Number.isFinite(member.lng)); }
  function countMembersInsidePlaces() {
    return state.members.filter(member => hasCoordinates(member) && state.places.some(place => distanceMeters(member.lat, member.lng, place.lat, place.lng) <= place.radius)).length;
  }
  function historyDistance(points) {
    let total = 0;
    for (let index = 1; index < points.length; index += 1) total += distanceMeters(points[index - 1].lat, points[index - 1].lng, points[index].lat, points[index].lng);
    return total / 1000;
  }
  function distanceMeters(lat1, lng1, lat2, lng2) {
    const R = 6371e3;
    const p1 = lat1 * Math.PI / 180, p2 = lat2 * Math.PI / 180;
    const dp = (lat2 - lat1) * Math.PI / 180, dl = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  function formatDistance(meters) { return meters >= 1000 ? `${(meters / 1000).toFixed(meters >= 10000 ? 0 : 1)} km` : `${Math.round(meters || 0)} m`; }
  function formatDuration(seconds) {
    const minutes = Math.max(0, Math.round((seconds || 0) / 60));
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    return `${hours} h${rest ? ` ${rest} min` : ''}`;
  }
  function timeAgo(date) {
    if (!date) return 'sem actualização';
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 1000));
    if (seconds < 60) return 'agora';
    if (seconds < 3600) return `há ${Math.floor(seconds / 60)} min`;
    if (seconds < 86400) return `há ${Math.floor(seconds / 3600)} h`;
    return `há ${Math.floor(seconds / 86400)} d`;
  }
  function formatDateTime(date) { return new Date(date).toLocaleString('pt-PT', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function formatTime(date) { return new Date(date).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' }); }
  function initials(name = '') { return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?'; }
  function batteryIcon(value) { return value >= 70 ? '▰' : value >= 35 ? '▱' : '▯'; }
  function alertIcon(type) { return ({ place: '⌂', battery: '▱', speed: '↯', sos: '!', checkin: '✓', trip: '↗', system: '◎' })[type] || '◇'; }
  function linkify(text) { return text.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline">$1</a>'); }
  function escapeHtml(value = '') { return String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]); }
})();
