/* =========================================================
   Webinar MyFly — Painel local de inscrições
   - Planilha em tempo real via SSE (Supabase Realtime no servidor)
   - Dashboard por período, segmento, origem, cargo e empresa
   - Formulário de nova inscrição com as mesmas regras do site
   ========================================================= */

(function () {
  'use strict';

  var TZ = 'America/Sao_Paulo';
  var SEGMENTOS = ['Varejo', 'Contabilidade', 'Comércio', 'Outro'];
  var PAGE_SIZE = 25;
  var MAX_CHART_DAYS = 62;
  var MSG_SPAM = 'Não foi possível enviar sua inscrição. Recarregue a página e tente novamente.';
  var MSG_GENERIC_ERROR = 'Não foi possível registrar sua inscrição agora. Tente novamente em instantes.';

  var PANEL_CONFIG = window.MYFLY_PANEL_CONFIG && typeof window.MYFLY_PANEL_CONFIG === 'object'
    ? window.MYFLY_PANEL_CONFIG
    : { mode: 'local' };
  var HOSTED = PANEL_CONFIG.mode === 'hosted';
  var EVENTO = String(PANEL_CONFIG.evento || 'webinar-myfly-2026-12-25');
  var SUPABASE_URL = String(PANEL_CONFIG.supabaseUrl || '').trim().replace(/\/+$/, '');
  var SUPABASE_KEY = String(PANEL_CONFIG.supabasePublishableKey || '').trim();
  var FUNCTION_NAME = String(PANEL_CONFIG.functionName || 'painel-inscricoes')
    .trim()
    .replace(/^\/+/, '');
  var HOSTED_PAGE_SIZE = 1000;

  var state = {
    registros: [],
    loaded: false,
    status: 'connecting',
    atualizadoEm: null,
    newIds: new Set(),
    activeTab: 'dashboard',
    dash: { period: 'all', segmento: '', origem: '', cargo: '', search: '' },
    sheet: { search: '', segmento: '', origem: '', sort: 'recent', page: 1 }
  };

  var els = {};
  var newRowTimers = new Map();
  var eventSource = null;
  var pollTimer = null;
  var refreshing = false;

  /* Modo hospedado (Supabase Auth + RLS + Realtime no navegador) */
  var hostedClient = null;
  var hostedChannel = null;
  var hostedChannelSubscribed = false;
  var hostedFallbackTimer = null;
  var hostedSnapshotInFlight = false;
  var hostedUserId = null;
  var hostedAuthInFlight = null;
  var loginBusy = false;
  var loginNoticePending = '';

  /* Formatação e utilitários */

  var fmtNumber = new Intl.NumberFormat('pt-BR');
  var fmtDateTime = new Intl.DateTimeFormat('pt-BR', {
    timeZone: TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  var fmtDateTimeSec = new Intl.DateTimeFormat('pt-BR', {
    timeZone: TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  var fmtTimeSec = new Intl.DateTimeFormat('pt-BR', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  var fmtDayKeyParts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  var fmtHourParts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour: '2-digit',
    hourCycle: 'h23'
  });

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function formatNumber(value) {
    return fmtNumber.format(Number(value) || 0);
  }

  function plural(count, singular, pluralForm) {
    return Number(count) === 1 ? singular : pluralForm;
  }

  function parseDate(value) {
    if (!value) return null;
    var date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatDateTime(value, withSeconds) {
    var date = parseDate(value);
    if (!date) return '—';
    return (withSeconds ? fmtDateTimeSec : fmtDateTime).format(date);
  }

  function dayKeyOf(date) {
    var parts = fmtDayKeyParts.formatToParts(date);
    var map = {};
    parts.forEach(function (part) {
      if (part.type !== 'literal') map[part.type] = part.value;
    });
    return map.year + '-' + map.month + '-' + map.day;
  }

  function registroDayKey(registro) {
    var date = parseDate(registro && registro.criado_em);
    return date ? dayKeyOf(date) : '';
  }

  function hourOf(date) {
    var parts = fmtHourParts.formatToParts(date);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].type === 'hour') {
        var value = Number(parts[i].value);
        return Number.isFinite(value) ? value % 24 : 0;
      }
    }
    return date.getHours();
  }

  function registroHour(registro) {
    var date = parseDate(registro && registro.criado_em);
    return date ? hourOf(date) : null;
  }

  function todayKey() {
    return dayKeyOf(new Date());
  }

  function addDaysToKey(key, days) {
    var parts = key.split('-').map(Number);
    var date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
    return date.toISOString().slice(0, 10);
  }

  function displayDayKey(key) {
    return key.slice(8, 10) + '/' + key.slice(5, 7) + '/' + key.slice(0, 4);
  }

  function shortDayKey(key) {
    return key.slice(8, 10) + '/' + key.slice(5, 7);
  }

  function normalizeText(value) {
    return String(value === null || value === undefined ? '' : value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function cleanText(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/\s+/g, ' ')
      .trim();
  }

  function whatsappDigits(value) {
    return String(value || '').replace(/\D/g, '');
  }

  function formatWhatsapp(value) {
    var digits = whatsappDigits(value);
    if (digits.length === 11) {
      return '(' + digits.slice(0, 2) + ') ' + digits.slice(2, 7) + '-' + digits.slice(7);
    }
    if (digits.length === 10) {
      return '(' + digits.slice(0, 2) + ') ' + digits.slice(2, 6) + '-' + digits.slice(6);
    }
    return value ? String(value) : '';
  }

  function maskWhatsapp(raw) {
    var digits = whatsappDigits(raw);
    if ((digits.length === 12 || digits.length === 13) && digits.indexOf('55') === 0) {
      digits = digits.slice(2);
    }
    digits = digits.slice(0, 11);
    if (!digits) return '';
    if (digits.length <= 2) return '(' + digits;
    var ddd = digits.slice(0, 2);
    var rest = digits.slice(2);
    var splitAt = digits.length > 10 ? 5 : 4;
    if (rest.length <= splitAt) return '(' + ddd + ') ' + rest;
    return '(' + ddd + ') ' + rest.slice(0, splitAt) + '-' + rest.slice(splitAt);
  }

  function origemLabel(origem) {
    if (origem === 'site') return 'Site';
    if (origem === 'mini_app') return 'Mini app';
    return origem || '—';
  }

  function makeBadge(text, className) {
    return el('span', 'badge ' + className, text);
  }

  function makeUuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    var bytes = new Uint8Array(16);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = Array.prototype.map.call(bytes, function (b) {
      return b.toString(16).padStart(2, '0');
    }).join('');
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20)
    ].join('-');
  }

  function registroHaystack(registro) {
    return normalizeText([
      registro.nome,
      registro.email,
      registro.empresa,
      registro.cargo,
      registro.segmento,
      registro.whatsapp,
      formatWhatsapp(registro.whatsapp),
      origemLabel(registro.origem)
    ].join(' '));
  }

  function matchesSearch(registro, tokens) {
    if (!tokens.length) return true;
    var haystack = registroHaystack(registro);
    return tokens.every(function (token) {
      return haystack.indexOf(token) !== -1;
    });
  }

  function searchTokens(value) {
    var normalized = normalizeText(value);
    return normalized ? normalized.split(/\s+/) : [];
  }

  function sortByRecent(rows) {
    return rows.slice().sort(function (a, b) {
      var dateA = parseDate(a.criado_em);
      var dateB = parseDate(b.criado_em);
      var diff = (dateB ? dateB.getTime() : 0) - (dateA ? dateA.getTime() : 0);
      if (diff !== 0) return diff;
      return String(b.id).localeCompare(String(a.id));
    });
  }

  /* ---------------------------------------------------------
     Toasts, status e carregamento
     --------------------------------------------------------- */

  function showToast(message, tone) {
    if (!els.toastRegion) return;
    var toast = el('div', 'toast toast--' + (tone || 'info'));
    toast.setAttribute('role', 'status');

    var dot = el('span', 'toast-dot');
    dot.setAttribute('aria-hidden', 'true');
    var text = el('p', 'toast-text', message);
    var close = el('button', 'toast-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Fechar aviso');

    var removing = false;
    function remove() {
      if (removing) return;
      removing = true;
      toast.classList.add('is-leaving');
      window.setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 220);
    }

    close.addEventListener('click', remove);
    toast.appendChild(dot);
    toast.appendChild(text);
    toast.appendChild(close);
    els.toastRegion.appendChild(toast);

    while (els.toastRegion.children.length > 3) {
      els.toastRegion.removeChild(els.toastRegion.firstElementChild);
    }
    window.setTimeout(remove, 5200);
  }

  function setStatus(status) {
    var known = ['connecting', 'online', 'reconnecting', 'offline'];
    var next = known.indexOf(status) !== -1 ? status : 'reconnecting';
    state.status = next;
    var labels = {
      connecting: 'Conectando...',
      online: 'Ao vivo',
      reconnecting: 'Reconectando...',
      offline: 'Sem conexão'
    };
    if (els.livePill) els.livePill.setAttribute('data-status', next);
    if (els.liveLabel) els.liveLabel.textContent = labels[next];
  }

  function updateFooterTime(value) {
    state.atualizadoEm = value || state.atualizadoEm;
    if (els.footerUpdated) {
      els.footerUpdated.textContent = state.atualizadoEm ? formatDateTime(state.atualizadoEm, true) : '—';
    }
  }

  function hideLoading() {
    if (els.loadingBanner) els.loadingBanner.hidden = true;
  }

  function showLoadingError() {
    if (!state.loaded && els.loadingBanner) {
      els.loadingBanner.hidden = false;
      if (els.loadingText) {
        els.loadingText.textContent = 'Não foi possível carregar as inscrições. Tentando novamente...';
      }
    }
  }

  /* ---------------------------------------------------------
     Modo hospedado: Supabase Auth + RLS + Realtime no navegador
     --------------------------------------------------------- */

  function isHostedAuthError(error) {
    if (!error) return false;
    if (error.status === 401 || error.code === 'PGRST301') return true;
    return /jwt|not authorized|unauthorized/i.test(String(error.message || ''));
  }

  function setLoginStatus(message, focus) {
    if (!els.loginStatus) return;
    if (!message) {
      els.loginStatus.textContent = '';
      els.loginStatus.hidden = true;
      return;
    }
    els.loginStatus.textContent = message;
    els.loginStatus.hidden = false;
    if (focus) els.loginStatus.focus({ preventScroll: true });
  }

  function setLoginBusy(active) {
    loginBusy = active;
    if (els.loginSubmit) {
      els.loginSubmit.disabled = active;
      els.loginSubmit.classList.toggle('is-loading', active);
    }
    if (els.loginSubmitLabel) {
      els.loginSubmitLabel.textContent = active ? 'Entrando...' : 'Entrar';
    }
    if (els.loginForm) els.loginForm.setAttribute('aria-busy', active ? 'true' : 'false');
  }

  function showLoginScreen(message) {
    document.documentElement.classList.remove('is-authenticated');
    if (els.loginScreen) els.loginScreen.hidden = false;
    if (els.userEmail) {
      els.userEmail.textContent = '';
      els.userEmail.hidden = true;
    }
    if (els.logoutBtn) els.logoutBtn.hidden = true;
    if (els.loadingBanner) els.loadingBanner.hidden = true;
    setLoginStatus(message || '', !!message);
  }

  function enterPanel(session) {
    document.documentElement.classList.add('is-authenticated');
    if (els.loginScreen) els.loginScreen.hidden = true;
    if (els.loginPassword) els.loginPassword.value = '';
    if (els.userEmail) {
      var email = session && session.user && session.user.email ? String(session.user.email) : '';
      els.userEmail.textContent = email;
      els.userEmail.title = email;
      els.userEmail.hidden = !email;
    }
    if (els.logoutBtn) els.logoutBtn.hidden = false;
    setLoginStatus('');
  }

  function resetHostedState() {
    sortedTimersClear();
    state.registros = [];
    state.loaded = false;
    state.status = 'connecting';
    state.atualizadoEm = null;
    state.newIds.clear();
    if (els.footerUpdated) els.footerUpdated.textContent = '—';
    setStatus('connecting');
    hideLoading();
    renderAll();
  }

  function sortedTimersClear() {
    newRowTimers.forEach(function (timerId) {
      window.clearTimeout(timerId);
    });
    newRowTimers.clear();
  }

  function teardownHostedData() {
    if (hostedFallbackTimer) {
      window.clearInterval(hostedFallbackTimer);
      hostedFallbackTimer = null;
    }
    if (hostedChannel && hostedClient) {
      var channel = hostedChannel;
      hostedChannel = null;
      hostedChannelSubscribed = false;
      try {
        hostedClient.removeChannel(channel);
      } catch (_error) {
        // canal já encerrado
      }
    }
    hostedSnapshotInFlight = false;
    resetHostedState();
  }

  function verifyHostedAdmin() {
    return hostedClient.rpc('is_painel_admin').then(function (result) {
      if (result && result.error) throw result.error;
      return !!result && result.data === true;
    });
  }

  function fetchHostedRows() {
    var rows = [];

    function fetchPage(from) {
      return hostedClient
        .from('inscricoes')
        .select('id,submission_id,criado_em,nome,email,empresa,segmento,cargo,whatsapp,consentimento_lgpd,origem,evento')
        .eq('evento', EVENTO)
        .order('criado_em', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + HOSTED_PAGE_SIZE - 1)
        .then(function (result) {
          if (result && result.error) throw result.error;
          var data = result && Array.isArray(result.data) ? result.data : [];
          rows.push.apply(rows, data);
          if (data.length < HOSTED_PAGE_SIZE) return rows;
          return fetchPage(from + HOSTED_PAGE_SIZE);
        });
    }

    return fetchPage(0);
  }

  function loadHostedSnapshot(reason) {
    if (!hostedClient || !hostedUserId) return Promise.resolve();
    if (hostedSnapshotInFlight) return Promise.resolve();
    hostedSnapshotInFlight = true;

    return fetchHostedRows()
      .then(function (rows) {
        if (!hostedUserId) return;
        state.registros = rows.slice();
        sortRegistros();
        state.loaded = true;
        state.atualizadoEm = new Date().toISOString();
        if (els.footerUpdated) {
          els.footerUpdated.textContent = formatDateTime(state.atualizadoEm, true);
        }
        if (reason === 'subscribed') {
          setStatus('online');
        } else if (reason === 'initial' && hostedChannelSubscribed) {
          setStatus('online');
        } else if (reason === 'manual' && hostedChannelSubscribed) {
          setStatus('online');
        }
        hideLoading();
        renderAll();
      })
      .catch(function (error) {
        if (isHostedAuthError(error) && hostedClient) {
          loginNoticePending = 'Sua sessão expirou. Entre novamente.';
          hostedClient.auth.signOut().catch(function () {
            handleHostedSignedOut();
          });
        } else {
          setStatus(state.loaded ? 'reconnecting' : 'offline');
          showLoadingError();
        }
        throw error;
      })
      .finally(function () {
        hostedSnapshotInFlight = false;
      });
  }

  function handleHostedRealtime(tipo, row) {
    if (!row || typeof row !== 'object') return;
    if (tipo === 'DELETE') {
      if (!row.id) return;
      if (row.evento && row.evento !== EVENTO) return;
      handleChange({ tipo: 'DELETE', id: row.id });
      return;
    }
    if (row.evento !== EVENTO) return;
    handleChange({ tipo: tipo === 'UPDATE' ? 'UPDATE' : 'INSERT', registro: row });
  }

  function ensureHostedFallback() {
    if (hostedFallbackTimer) return;
    hostedFallbackTimer = window.setInterval(function () {
      if (!hostedClient || !hostedUserId) return;
      if (state.status !== 'online') {
        loadHostedSnapshot('fallback').catch(function () {});
      }
    }, 10000);
  }

  function startHostedRealtime() {
    if (!hostedClient || hostedChannel) return;
    try {
      hostedChannel = hostedClient
        .channel('painel-inscricoes-' + EVENTO)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'inscricoes' },
          function (payload) {
            handleHostedRealtime('INSERT', payload && payload.new);
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'inscricoes' },
          function (payload) {
            handleHostedRealtime('UPDATE', payload && payload.new);
          }
        )
        .on(
          'postgres_changes',
          { event: 'DELETE', schema: 'public', table: 'inscricoes' },
          function (payload) {
            handleHostedRealtime('DELETE', payload && payload.old);
          }
        )
        .subscribe(function (status) {
          if (status === 'SUBSCRIBED') {
            hostedChannelSubscribed = true;
            setStatus('online');
            loadHostedSnapshot('subscribed').catch(function () {});
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            hostedChannelSubscribed = false;
            setStatus('reconnecting');
            showLoadingError();
          }
        });
    } catch (_error) {
      hostedChannelSubscribed = false;
      setStatus('reconnecting');
      showLoadingError();
    }
  }

  function startHostedData() {
    if (!hostedClient) return;
    if (!hostedChannel) {
      setStatus('connecting');
      loadHostedSnapshot('initial').catch(function () {});
      startHostedRealtime();
    }
    ensureHostedFallback();
  }

  function handleHostedSignedOut() {
    hostedUserId = null;
    hostedAuthInFlight = null;
    teardownHostedData();
    showLoginScreen(loginNoticePending);
    loginNoticePending = '';
    if (els.loginPassword) els.loginPassword.value = '';
  }

  function handleHostedSession(session) {
    if (!hostedClient) return;
    if (!session || !session.user || !session.user.id) {
      showLoginScreen('');
      return;
    }

    var userId = session.user.id;
    if (hostedUserId === userId && hostedChannel) {
      enterPanel(session);
      return;
    }
    if (hostedAuthInFlight === userId) return;

    hostedAuthInFlight = userId;
    verifyHostedAdmin()
      .then(function (isAdmin) {
        if (hostedAuthInFlight !== userId) return;
        if (!isAdmin) {
          loginNoticePending = 'Seu usuário não tem acesso ao painel.';
          return hostedClient.auth.signOut().catch(function () {
            handleHostedSignedOut();
          });
        }
        hostedUserId = userId;
        enterPanel(session);
        startHostedData();
      })
      .catch(function (error) {
        if (hostedAuthInFlight !== userId) return;
        if (isHostedAuthError(error)) {
          loginNoticePending = 'Sua sessão expirou. Entre novamente.';
          hostedClient.auth.signOut().catch(function () {
            handleHostedSignedOut();
          });
        } else {
          showLoginScreen('Não foi possível validar seu acesso agora. Tente novamente.');
        }
      })
      .finally(function () {
        if (hostedAuthInFlight === userId) hostedAuthInFlight = null;
      });
  }

  function handleHostedLogout() {
    if (!hostedClient) return;
    loginNoticePending = '';
    if (els.logoutBtn) els.logoutBtn.disabled = true;
    hostedClient.auth
      .signOut()
      .catch(function () {
        handleHostedSignedOut();
      })
      .finally(function () {
        if (els.logoutBtn) els.logoutBtn.disabled = false;
      });
  }

  function bindHostedLoginForm() {
    var form = $('login-form');
    if (!form || form.getAttribute('data-bound') === 'true') return;
    form.setAttribute('data-bound', 'true');

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (loginBusy || !hostedClient) return;

      var email = cleanText(els.loginEmail ? els.loginEmail.value : '').toLowerCase();
      var password = els.loginPassword ? els.loginPassword.value : '';

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        setLoginStatus('Digite um e-mail válido.', true);
        if (els.loginEmail) els.loginEmail.focus();
        return;
      }
      if (!password) {
        setLoginStatus('Digite sua senha.', true);
        if (els.loginPassword) els.loginPassword.focus();
        return;
      }

      setLoginStatus('');
      setLoginBusy(true);
      hostedClient.auth
        .signInWithPassword({ email: email, password: password })
        .then(function (result) {
          if (result && result.error) {
            var invalid = /invalid/i.test(String(result.error.message || '')) ||
              String(result.error.code || '') === 'invalid_credentials';
            var rateLimited = result.error.status === 429;
            setLoginStatus(
              invalid
                ? 'E-mail ou senha inválidos.'
                : rateLimited
                  ? 'Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente.'
                  : 'Não foi possível entrar agora. Tente novamente.',
              true
            );
            return;
          }
          var session = result && result.data ? result.data.session : null;
          if (!session) {
            setLoginStatus('Não foi possível entrar agora. Tente novamente.', true);
            return;
          }
          handleHostedSession(session);
        })
        .catch(function () {
          setLoginStatus('Não foi possível entrar agora. Verifique sua conexão e tente novamente.', true);
        })
        .finally(function () {
          setLoginBusy(false);
        });
    });
  }

  function initHosted() {
    if (!HOSTED) return;
    if (!SUPABASE_URL || !SUPABASE_KEY || !FUNCTION_NAME) {
      showLoginScreen('Configuração do painel incompleta. Avise a equipe responsável.');
      return;
    }
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      showLoginScreen('Não foi possível carregar a autenticação do painel. Recarregue a página.');
      return;
    }

    try {
      hostedClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false
        },
        realtime: { params: { eventsPerSecond: 10 } }
      });
    } catch (_error) {
      showLoginScreen('Não foi possível iniciar a autenticação do painel. Recarregue a página.');
      return;
    }

    bindHostedLoginForm();
    if (els.logoutBtn) els.logoutBtn.addEventListener('click', handleHostedLogout);

    hostedClient.auth.onAuthStateChange(function (event, session) {
      if (event === 'SIGNED_OUT') {
        window.setTimeout(handleHostedSignedOut, 0);
      } else if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        if (session) {
          window.setTimeout(function () {
            handleHostedSession(session);
          }, 0);
        }
      }
    });

    hostedClient.auth
      .getSession()
      .then(function (result) {
        var session = result && result.data ? result.data.session : null;
        if (session) handleHostedSession(session);
        else showLoginScreen('');
      })
      .catch(function () {
        showLoginScreen('Não foi possível verificar sua sessão agora. Recarregue a página.');
      });
  }

  /* ---------------------------------------------------------
     Filtros e agregações
     --------------------------------------------------------- */

  function hasActiveDashFilters() {
    var f = state.dash;
    return !!(
      f.period !== 'all' ||
      f.segmento ||
      f.origem ||
      f.cargo ||
      cleanText(f.search)
    );
  }

  function hasActiveSheetFilters() {
    var f = state.sheet;
    return !!(cleanText(f.search) || f.segmento || f.origem);
  }

  function inPeriod(registro, period, today) {
    if (period === 'all') return true;
    var key = registroDayKey(registro);
    if (!key) return false;
    if (period === 'today') return key === today;
    if (period === '7d') {
      var start7 = addDaysToKey(today, -6);
      return key >= start7 && key <= today;
    }
    if (period === '30d') {
      var start30 = addDaysToKey(today, -29);
      return key >= start30 && key <= today;
    }
    return true;
  }

  function getDashFiltered(today) {
    var f = state.dash;
    var tokens = searchTokens(f.search);
    return state.registros.filter(function (registro) {
      if (f.segmento && registro.segmento !== f.segmento) return false;
      if (f.origem && registro.origem !== f.origem) return false;
      if (f.cargo && registro.cargo !== f.cargo) return false;
      if (!matchesSearch(registro, tokens)) return false;
      return inPeriod(registro, f.period, today);
    });
  }

  function aggregateTop(rows, field, limit, restLabel, emptyLabel) {
    var map = new Map();
    rows.forEach(function (registro) {
      var raw = cleanText(registro[field]) || emptyLabel;
      var key = normalizeText(raw);
      var current = map.get(key);
      if (current) {
        current.value += 1;
      } else {
        map.set(key, { label: raw, value: 1 });
      }
    });
    var items = Array.from(map.values()).sort(function (a, b) {
      if (b.value !== a.value) return b.value - a.value;
      return a.label.localeCompare(b.label, 'pt-BR', { sensitivity: 'base' });
    });
    if (items.length > limit) {
      var rest = items.slice(limit).reduce(function (sum, item) {
        return sum + item.value;
      }, 0);
      items = items.slice(0, limit).concat([{ label: restLabel, value: rest, isRest: true }]);
    }
    return items;
  }

  function renderBarList(container, emptyEl, items, total) {
    clear(container);
    if (!items.length) {
      container.hidden = true;
      emptyEl.hidden = false;
      return;
    }
    container.hidden = false;
    emptyEl.hidden = true;

    var max = items.reduce(function (acc, item) {
      return Math.max(acc, item.value);
    }, 0) || 1;

    items.forEach(function (item) {
      var pct = total > 0 ? Math.round((item.value / total) * 100) : 0;
      var width = Math.max(4, Math.round((item.value / max) * 100));

      var row = el('div', 'bar-row');
      var head = el('div', 'bar-row-head');
      var label = el('span', 'bar-label', item.label);
      label.title = item.label + ': ' + formatNumber(item.value) + ' ' + plural(item.value, 'inscrição', 'inscrições');
      var value = el('span', 'bar-value', formatNumber(item.value));
      value.appendChild(el('span', 'bar-pct', pct + '%'));
      head.appendChild(label);
      head.appendChild(value);

      var track = el('div', 'bar-track');
      track.setAttribute('aria-hidden', 'true');
      var fill = el('span', 'bar-fill');
      fill.style.width = width + '%';
      track.appendChild(fill);

      row.appendChild(head);
      row.appendChild(track);
      container.appendChild(row);
    });
  }

  function buildTimelineDays(period, allRows, today) {
    if (period === 'today') {
      return { days: [today], label: 'Hoje' };
    }
    if (period === '7d') {
      return { days: rangeDays(addDaysToKey(today, -6), today), label: 'Últimos 7 dias' };
    }
    if (period === '30d') {
      return { days: rangeDays(addDaysToKey(today, -29), today), label: 'Últimos 30 dias' };
    }

    var keys = allRows.map(registroDayKey).filter(Boolean).sort();
    var earliest = keys.length ? keys[0] : today;
    var latest = keys.length ? keys[keys.length - 1] : today;
    var end = latest > today ? latest : today;
    var start = earliest < end ? earliest : end;

    var totalSpan = daysBetween(start, end);
    if (totalSpan > MAX_CHART_DAYS - 1) {
      start = addDaysToKey(end, -(MAX_CHART_DAYS - 1));
      return { days: rangeDays(start, end), label: 'Últimos ' + MAX_CHART_DAYS + ' dias' };
    }
    return { days: rangeDays(start, end), label: 'Todo o período' };
  }

  function daysBetween(startKey, endKey) {
    var a = Date.parse(startKey + 'T00:00:00Z');
    var b = Date.parse(endKey + 'T00:00:00Z');
    return Math.round((b - a) / 86400000);
  }

  function rangeDays(startKey, endKey) {
    var days = [];
    var cursor = startKey;
    var guard = 0;
    while (cursor <= endKey && guard < 500) {
      days.push(cursor);
      cursor = addDaysToKey(cursor, 1);
      guard += 1;
    }
    return days;
  }

  function renderTimeline(filtered, allRows, today) {
    var container = els.timelineChart;
    var emptyEl = els.timelineEmpty;
    var built = buildTimelineDays(state.dash.period, allRows, today);
    var days = built.days;

    var countByDay = {};
    filtered.forEach(function (registro) {
      var key = registroDayKey(registro);
      if (key) countByDay[key] = (countByDay[key] || 0) + 1;
    });

    var counts = days.map(function (key) {
      return countByDay[key] || 0;
    });
    var timelineTotal = counts.reduce(function (sum, value) {
      return sum + value;
    }, 0);

    els.timelineSubtitle.textContent = 'Evolução diária · ' + built.label;
    els.timelineTotalChip.textContent = formatNumber(timelineTotal) + ' no período';
    els.timelineChart.setAttribute(
      'aria-label',
      'Gráfico de inscrições por dia. ' + built.label + ': ' + formatNumber(timelineTotal) +
        ' ' + plural(timelineTotal, 'inscrição', 'inscrições') + ' em ' + days.length + ' ' +
        plural(days.length, 'dia', 'dias') + '.'
    );

    clear(container);
    if (timelineTotal === 0 || !days.length) {
      container.hidden = true;
      emptyEl.hidden = false;
      return;
    }
    container.hidden = false;
    emptyEl.hidden = true;

    var max = Math.max.apply(null, counts) || 1;
    var plot = el('div', 'timeline-plot' + (days.length <= 12 ? ' show-values' : ''));
    var bars = el('div', 'timeline-bars');
    var axis = el('div', 'timeline-axis');
    var labelStep = days.length <= 10 ? 1 : Math.ceil(days.length / 6);

    days.forEach(function (key, index) {
      var value = counts[index];
      var col = el('div', 'timeline-col');
      col.title = displayDayKey(key) + ': ' + formatNumber(value) + ' ' +
        plural(value, 'inscrição', 'inscrições');

      var bar = el('div', 'timeline-bar' + (value > 0 ? ' has-value' : ''));
      if (value > 0) {
        bar.style.height = Math.max(3, Math.round((value / max) * 100)) + '%';
        bar.appendChild(el('span', 'timeline-value', formatNumber(value)));
      } else {
        bar.style.height = '0%';
      }
      col.appendChild(bar);
      bars.appendChild(col);

      var showLabel = labelStep === 1 || index === 0 || index === days.length - 1 || index % labelStep === 0;
      axis.appendChild(el('span', '', showLabel ? shortDayKey(key) : ''));
    });

    plot.appendChild(bars);
    plot.appendChild(axis);
    container.appendChild(plot);
  }

  function renderHours(filtered) {
    var container = els.hourChart;
    var emptyEl = els.hourEmpty;
    var counts = new Array(24).fill(0);
    var timed = 0;

    filtered.forEach(function (registro) {
      var hour = registroHour(registro);
      if (hour === null) return;
      counts[hour] += 1;
      timed += 1;
    });

    els.hourTotalChip.textContent = formatNumber(timed) + ' no recorte';

    var peakHour = -1;
    var peakValue = 0;
    counts.forEach(function (value, hour) {
      if (value > peakValue) {
        peakValue = value;
        peakHour = hour;
      }
    });

    var peakText = peakHour >= 0
      ? ' Horário com mais inscrições: ' + pad2(peakHour) + 'h, com ' + formatNumber(peakValue) + '.'
      : '';
    els.hourChart.setAttribute(
      'aria-label',
      'Gráfico de inscrições por hora do dia, no horário de Brasília. ' + formatNumber(timed) +
        ' ' + plural(timed, 'inscrição', 'inscrições') + ' no recorte.' + peakText
    );

    clear(container);
    if (timed === 0) {
      container.hidden = true;
      emptyEl.hidden = false;
      return;
    }
    container.hidden = false;
    emptyEl.hidden = true;

    var max = peakValue || 1;
    var plot = el('div', 'timeline-plot');
    var bars = el('div', 'timeline-bars');
    var axis = el('div', 'timeline-axis');

    counts.forEach(function (value, hour) {
      var col = el('div', 'timeline-col');
      col.title = pad2(hour) + 'h: ' + formatNumber(value) + ' ' +
        plural(value, 'inscrição', 'inscrições');

      var bar = el('div', 'timeline-bar' + (value > 0 ? ' has-value' : ''));
      if (value > 0) {
        bar.style.height = Math.max(3, Math.round((value / max) * 100)) + '%';
        bar.appendChild(el('span', 'timeline-value', formatNumber(value)));
      } else {
        bar.style.height = '0%';
      }
      col.appendChild(bar);
      bars.appendChild(col);

      var showLabel = hour % 3 === 0;
      axis.appendChild(el('span', '', showLabel ? pad2(hour) + 'h' : ''));
    });

    plot.appendChild(bars);
    plot.appendChild(axis);
    container.appendChild(plot);
  }

  function renderOrigin(filtered) {
    var total = filtered.length;
    clear(els.originLegend);

    if (!total) {
      els.originChart.hidden = true;
      els.originEmpty.hidden = false;
      return;
    }
    els.originChart.hidden = false;
    els.originEmpty.hidden = true;

    var site = 0;
    var mini = 0;
    filtered.forEach(function (registro) {
      if (registro.origem === 'site') site += 1;
      else if (registro.origem === 'mini_app') mini += 1;
    });

    var siteRaw = (site / total) * 100;
    var sitePct = Math.round(siteRaw);
    var miniPct = 100 - sitePct;
    var siteLabel = siteRaw.toFixed(2) + '%';

    els.originDonutValue.textContent = formatNumber(total);
    if (site === total) {
      els.originDonut.style.background = 'conic-gradient(#E8502B 0% 100%)';
    } else if (site === 0) {
      els.originDonut.style.background = 'conic-gradient(#3A3B3D 0% 100%)';
    } else {
      els.originDonut.style.background =
        'conic-gradient(#E8502B 0% ' + siteLabel + ', #3A3B3D ' + siteLabel + ' 100%)';
    }
    els.originDonut.setAttribute(
      'aria-label',
      'Origem das inscrições: ' + formatNumber(site) + ' pelo site (' + sitePct + '%) e ' +
        formatNumber(mini) + ' pelo mini app (' + miniPct + '%).'
    );

    [
      { name: 'Site', value: site, pct: sitePct, dotClass: '' },
      { name: 'Mini app', value: mini, pct: miniPct, dotClass: 'legend-dot--mini' }
    ].forEach(function (item) {
      var row = el('div', 'legend-row');
      var dot = el('span', 'legend-dot ' + item.dotClass);
      dot.setAttribute('aria-hidden', 'true');
      row.appendChild(dot);
      row.appendChild(el('span', 'legend-name', item.name));
      var value = el('span', 'legend-value', formatNumber(item.value));
      value.appendChild(el('span', '', item.pct + '%'));
      row.appendChild(value);
      els.originLegend.appendChild(row);
    });
  }

  function renderRecent(filtered) {
    var body = els.recentBody;
    var emptyEl = els.recentEmpty;
    var table = els.recentTable;
    clear(body);

    if (!filtered.length) {
      table.hidden = true;
      emptyEl.hidden = false;
      els.recentEmptyText.textContent = state.registros.length
        ? 'Nenhuma inscrição encontrada com os filtros do dashboard.'
        : 'Nenhuma inscrição ainda. As novas inscrições aparecerão aqui automaticamente.';
      return;
    }

    table.hidden = false;
    emptyEl.hidden = true;

    sortByRecent(filtered).slice(0, 5).forEach(function (registro) {
      var tr = document.createElement('tr');

      var tdDate = el('td', 'cell-nowrap', formatDateTime(registro.criado_em, false));
      tr.appendChild(tdDate);
      tr.appendChild(el('td', 'cell-strong', registro.nome || '—'));
      tr.appendChild(el('td', 'cell-muted', registro.email || '—'));
      tr.appendChild(el('td', '', registro.empresa || '—'));

      var tdSegmento = document.createElement('td');
      tdSegmento.appendChild(makeBadge(registro.segmento || '—', 'badge--segmento'));
      tr.appendChild(tdSegmento);

      tr.appendChild(el('td', 'cell-nowrap', registro.whatsapp ? formatWhatsapp(registro.whatsapp) : '—'));

      var tdOrigem = document.createElement('td');
      tdOrigem.appendChild(
        makeBadge(origemLabel(registro.origem), registro.origem === 'site' ? 'badge--site' : 'badge--mini')
      );
      tr.appendChild(tdOrigem);

      body.appendChild(tr);
    });
  }

  function buildDashSummary(filtered, totalAll, today) {
    if (!hasActiveDashFilters()) {
      return 'Mostrando todas as inscrições (' + formatNumber(totalAll) + ').';
    }
    var parts = [];
    var periodLabels = {
      all: 'Todo o período',
      today: 'Hoje',
      '7d': 'Últimos 7 dias',
      '30d': 'Últimos 30 dias'
    };
    if (state.dash.period !== 'all') parts.push(periodLabels[state.dash.period]);
    if (state.dash.segmento) parts.push('Segmento: ' + state.dash.segmento);
    if (state.dash.origem) parts.push('Origem: ' + origemLabel(state.dash.origem));
    if (state.dash.cargo) parts.push('Cargo: ' + state.dash.cargo);
    if (cleanText(state.dash.search)) parts.push('Busca: “' + cleanText(state.dash.search) + '”');

    return 'Mostrando ' + formatNumber(filtered.length) + ' de ' + formatNumber(totalAll) +
      ' ' + plural(totalAll, 'inscrição', 'inscrições') + ' · ' + parts.join(' · ');
  }

  function renderDashboard() {
    var today = todayKey();
    var all = state.registros;
    var filtered = getDashFiltered(today);
    var total = filtered.length;
    var weekStart = addDaysToKey(today, -6);

    var hoje = 0;
    var semana = 0;
    var comWhats = 0;
    var doSite = 0;
    var empresas = new Set();

    filtered.forEach(function (registro) {
      var key = registroDayKey(registro);
      if (key === today) hoje += 1;
      if (key >= weekStart && key <= today) semana += 1;
      if (registro.whatsapp) comWhats += 1;
      if (registro.origem === 'site') doSite += 1;
      var empresaKey = normalizeText(registro.empresa);
      if (empresaKey) empresas.add(empresaKey);
    });

    var whatsPct = total ? Math.round((comWhats / total) * 100) : 0;
    var sitePct = total ? Math.round((doSite / total) * 100) : 0;

    els.kpiTotal.textContent = formatNumber(total);
    els.kpiTotalNote.textContent = hasActiveDashFilters() ? 'no recorte filtrado' : 'todas as inscrições';
    els.kpiHoje.textContent = formatNumber(hoje);
    els.kpi7d.textContent = formatNumber(semana);
    els.kpiEmpresas.textContent = formatNumber(empresas.size);
    els.kpiWhatsapp.textContent = whatsPct + '%';
    els.kpiWhatsappNote.textContent = formatNumber(comWhats) + ' de ' + formatNumber(total) +
      ' ' + plural(total, 'inscrição', 'inscrições');
    els.kpiSite.textContent = sitePct + '%';
    els.kpiSiteNote.textContent = formatNumber(doSite) + ' de ' + formatNumber(total) +
      ' ' + plural(total, 'inscrição', 'inscrições');

    els.dashFilterSummary.textContent = buildDashSummary(filtered, all.length, today);
    els.dashClear.disabled = !hasActiveDashFilters();

    renderTimeline(filtered, all, today);
    renderHours(filtered);

    var segmentItems = SEGMENTOS.map(function (segmento) {
      return {
        label: segmento,
        value: filtered.filter(function (registro) {
          return registro.segmento === segmento;
        }).length
      };
    }).filter(function (item) {
      return item.value > 0;
    });
    renderBarList(els.segmentChart, els.segmentEmpty, segmentItems, total);

    renderOrigin(filtered);

    renderBarList(
      els.cargoChart,
      els.cargoEmpty,
      aggregateTop(filtered, 'cargo', 6, 'Demais cargos', 'Não informado'),
      total
    );
    renderBarList(
      els.empresaChart,
      els.empresaEmpty,
      aggregateTop(filtered, 'empresa', 6, 'Demais empresas', 'Não informada'),
      total
    );

    renderRecent(filtered);
  }

  /* ---------------------------------------------------------
     Planilha em tempo real
     --------------------------------------------------------- */

  function getSheetFiltered() {
    var f = state.sheet;
    var tokens = searchTokens(f.search);
    var rows = state.registros.filter(function (registro) {
      if (f.segmento && registro.segmento !== f.segmento) return false;
      if (f.origem && registro.origem !== f.origem) return false;
      return matchesSearch(registro, tokens);
    });

    var comparators = {
      recent: function (a, b) {
        return sortByRecent([a, b])[0] === a ? -1 : 1;
      },
      oldest: function (a, b) {
        var dateA = parseDate(a.criado_em);
        var dateB = parseDate(b.criado_em);
        return (dateA ? dateA.getTime() : 0) - (dateB ? dateB.getTime() : 0);
      },
      nome: function (a, b) {
        return String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR', { sensitivity: 'base' });
      },
      empresa: function (a, b) {
        var byCompany = String(a.empresa || '').localeCompare(String(b.empresa || ''), 'pt-BR', { sensitivity: 'base' });
        if (byCompany !== 0) return byCompany;
        return String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR', { sensitivity: 'base' });
      }
    };

    rows.sort(comparators[f.sort] || comparators.recent);
    return rows;
  }

  function renderSheet() {
    var filtered = getSheetFiltered();
    var total = filtered.length;
    var totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.sheet.page > totalPages) state.sheet.page = totalPages;
    if (state.sheet.page < 1) state.sheet.page = 1;

    var start = (state.sheet.page - 1) * PAGE_SIZE;
    var pageRows = filtered.slice(start, start + PAGE_SIZE);
    var body = els.sheetBody;
    clear(body);

    var filtersActive = hasActiveSheetFilters();

    if (!state.loaded) {
      els.sheetCount.textContent = 'Carregando inscrições...';
    } else if (!total) {
      els.sheetCount.textContent = 'Nenhuma inscrição encontrada';
    } else {
      var shownStart = start + 1;
      var shownEnd = start + pageRows.length;
      var countText = 'Mostrando ' + formatNumber(shownStart) + '–' + formatNumber(shownEnd) +
        ' de ' + formatNumber(total) + ' ' + plural(total, 'inscrição', 'inscrições');
      if (filtersActive) countText += ' · ' + formatNumber(state.registros.length) + ' no total';
      els.sheetCount.textContent = countText;
    }

    els.sheetClear.disabled = !filtersActive;
    els.exportCsv.disabled = total === 0;

    if (!total) {
      els.sheetTable.hidden = true;
      els.sheetEmpty.hidden = false;
      els.sheetEmptyText.textContent = state.registros.length
        ? 'Nenhuma inscrição encontrada com esses filtros. Ajuste a busca ou limpe os filtros.'
        : 'Nenhuma inscrição ainda. Use a aba “Nova inscrição” ou envie pelo site para começar.';
    } else {
      els.sheetTable.hidden = false;
      els.sheetEmpty.hidden = true;
    }

    pageRows.forEach(function (registro) {
      var tr = document.createElement('tr');
      tr.dataset.id = registro.id;
      if (state.newIds.has(registro.id)) tr.className = 'is-new';

      tr.appendChild(el('td', 'cell-nowrap', formatDateTime(registro.criado_em, false)));
      tr.appendChild(el('td', 'cell-strong', registro.nome || '—'));
      tr.appendChild(el('td', 'cell-muted', registro.email || '—'));
      tr.appendChild(el('td', '', registro.empresa || '—'));

      var tdSegmento = document.createElement('td');
      tdSegmento.appendChild(makeBadge(registro.segmento || '—', 'badge--segmento'));
      tr.appendChild(tdSegmento);

      tr.appendChild(el('td', '', registro.cargo || '—'));
      tr.appendChild(el('td', 'cell-nowrap', registro.whatsapp ? formatWhatsapp(registro.whatsapp) : '—'));

      var tdOrigem = document.createElement('td');
      tdOrigem.appendChild(
        makeBadge(origemLabel(registro.origem), registro.origem === 'site' ? 'badge--site' : 'badge--mini')
      );
      tr.appendChild(tdOrigem);

      var tdLgpd = document.createElement('td');
      tdLgpd.appendChild(makeBadge(registro.consentimento_lgpd ? 'Sim' : 'Não', 'badge--ok'));
      tr.appendChild(tdLgpd);

      body.appendChild(tr);
    });

    els.sheetPagination.hidden = total === 0 || totalPages <= 1;
    els.sheetPageInfo.textContent = 'Página ' + formatNumber(state.sheet.page) + ' de ' + formatNumber(totalPages);
    els.sheetPrev.disabled = state.sheet.page <= 1;
    els.sheetNext.disabled = state.sheet.page >= totalPages;
  }

  /* ---------------------------------------------------------
     Opções dinâmicas e renderização geral
     --------------------------------------------------------- */

  function setSelectOptions(select, values, placeholder, selected) {
    var signature = values.join('\u0001');
    if (select.dataset.optionsSignature !== signature) {
      clear(select);
      var first = document.createElement('option');
      first.value = '';
      first.textContent = placeholder;
      select.appendChild(first);
      values.forEach(function (value) {
        var option = document.createElement('option');
        option.value = value;
        option.textContent = value;
        select.appendChild(option);
      });
      select.dataset.optionsSignature = signature;
    }

    if (selected && values.indexOf(selected) === -1) {
      select.value = '';
      return '';
    }
    select.value = selected || '';
    return selected || '';
  }

  function refreshDynamicOptions() {
    var cargosMap = new Map();
    state.registros.forEach(function (registro) {
      var cargo = cleanText(registro.cargo);
      if (!cargo) return;
      var key = normalizeText(cargo);
      if (!cargosMap.has(key)) cargosMap.set(key, cargo);
    });
    var cargos = Array.from(cargosMap.values()).sort(function (a, b) {
      return a.localeCompare(b, 'pt-BR', { sensitivity: 'base' });
    });

    state.dash.cargo = setSelectOptions(els.dashCargo, cargos, 'Todos os cargos', state.dash.cargo);
  }

  function renderAll() {
    refreshDynamicOptions();
    els.countPlanilha.textContent = formatNumber(state.registros.length);
    renderDashboard();
    renderSheet();
    updateFooterTime(state.atualizadoEm);
  }

  /* ---------------------------------------------------------
     Abas
     --------------------------------------------------------- */

  function switchTab(tabName, focusTab) {
    var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"][data-tab]'));
    var target = tabs.filter(function (tab) {
      return tab.getAttribute('data-tab') === tabName;
    })[0];
    if (!target) return;

    state.activeTab = tabName;
    tabs.forEach(function (tab) {
      var active = tab === target;
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('[data-panel]').forEach(function (panel) {
      panel.hidden = panel.getAttribute('data-panel') !== tabName;
    });

    try {
      window.history.replaceState(null, '', '#' + tabName);
    } catch (_error) {
      // file:// ou ambientes restritos: a troca de aba continua funcionando
    }

    if (focusTab) target.focus();
  }

  function initTabs() {
    var tablist = document.querySelector('[role="tablist"]');
    var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"][data-tab]'));

    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () {
        switchTab(tab.getAttribute('data-tab'), false);
      });
      tab.addEventListener('keydown', function (event) {
        var nextIndex = null;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = tabs.length - 1;
        if (nextIndex === null) return;
        event.preventDefault();
        switchTab(tabs[nextIndex].getAttribute('data-tab'), true);
      });
    });

    if (tablist) {
      tablist.addEventListener('keydown', function (event) {
        // Evita que a página role horizontalmente durante a navegação por setas nas abas.
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') event.stopPropagation();
      });
    }

    document.querySelectorAll('[data-goto]').forEach(function (button) {
      button.addEventListener('click', function () {
        var destination = button.getAttribute('data-goto');
        switchTab(destination, true);
        window.scrollTo({
          top: 0,
          behavior: window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
        });
      });
    });

    var initial = String(window.location.hash || '').replace(/^#/, '');
    switchTab(['dashboard', 'planilha', 'nova'].indexOf(initial) !== -1 ? initial : 'dashboard', false);
  }

  /* ---------------------------------------------------------
     Filtros da interface
     --------------------------------------------------------- */

  function bindDashFilters() {
    els.dashPeriod.addEventListener('change', function () {
      state.dash.period = els.dashPeriod.value;
      renderDashboard();
    });
    els.dashSegmento.addEventListener('change', function () {
      state.dash.segmento = els.dashSegmento.value;
      renderDashboard();
    });
    els.dashOrigem.addEventListener('change', function () {
      state.dash.origem = els.dashOrigem.value;
      renderDashboard();
    });
    els.dashCargo.addEventListener('change', function () {
      state.dash.cargo = els.dashCargo.value;
      renderDashboard();
    });
    els.dashSearch.addEventListener('input', function () {
      state.dash.search = els.dashSearch.value;
      renderDashboard();
    });
    els.dashClear.addEventListener('click', function () {
      state.dash = { period: 'all', segmento: '', origem: '', cargo: '', search: '' };
      els.dashPeriod.value = 'all';
      els.dashSegmento.value = '';
      els.dashOrigem.value = '';
      els.dashCargo.value = '';
      els.dashSearch.value = '';
      renderDashboard();
      els.dashPeriod.focus();
    });
  }

  function bindSheetFilters() {
    els.sheetSearch.addEventListener('input', function () {
      state.sheet.search = els.sheetSearch.value;
      state.sheet.page = 1;
      renderSheet();
    });
    els.sheetSegmento.addEventListener('change', function () {
      state.sheet.segmento = els.sheetSegmento.value;
      state.sheet.page = 1;
      renderSheet();
    });
    els.sheetOrigem.addEventListener('change', function () {
      state.sheet.origem = els.sheetOrigem.value;
      state.sheet.page = 1;
      renderSheet();
    });
    els.sheetSort.addEventListener('change', function () {
      state.sheet.sort = els.sheetSort.value;
      state.sheet.page = 1;
      renderSheet();
    });
    els.sheetClear.addEventListener('click', function () {
      state.sheet.search = '';
      state.sheet.segmento = '';
      state.sheet.origem = '';
      state.sheet.page = 1;
      els.sheetSearch.value = '';
      els.sheetSegmento.value = '';
      els.sheetOrigem.value = '';
      renderSheet();
      els.sheetSearch.focus();
    });
    els.sheetPrev.addEventListener('click', function () {
      if (state.sheet.page > 1) {
        state.sheet.page -= 1;
        renderSheet();
      }
    });
    els.sheetNext.addEventListener('click', function () {
      state.sheet.page += 1;
      renderSheet();
    });
  }

  /* ---------------------------------------------------------
     Exportação CSV
     --------------------------------------------------------- */

  function csvCell(value) {
    var text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@]/.test(text)) text = "'" + text;
    if (/[";\r\n]/.test(text)) {
      text = '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
  }

  function buildCsv(rows) {
    var header = [
      'Data/Hora',
      'Nome',
      'E-mail',
      'Empresa',
      'Segmento',
      'Cargo',
      'WhatsApp',
      'Origem',
      'Consentimento LGPD'
    ];
    var lines = [header.map(csvCell).join(';')];
    rows.forEach(function (registro) {
      lines.push([
        formatDateTime(registro.criado_em, true),
        registro.nome || '',
        registro.email || '',
        registro.empresa || '',
        registro.segmento || '',
        registro.cargo || '',
        registro.whatsapp ? formatWhatsapp(registro.whatsapp) : '',
        origemLabel(registro.origem),
        registro.consentimento_lgpd ? 'Sim' : 'Não'
      ].map(csvCell).join(';'));
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function exportCsv() {
    var rows = getSheetFiltered();
    if (!rows.length) {
      showToast('Não há inscrições para exportar com os filtros atuais.', 'info');
      return;
    }
    var csv = buildCsv(rows);
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = 'inscricoes-webinar-myfly-' + todayKey() + '.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1500);
    showToast(formatNumber(rows.length) + ' ' + plural(rows.length, 'inscrição exportada', 'inscrições exportadas') + ' em CSV.', 'success');
  }

  /* ---------------------------------------------------------
     Dados em tempo real
     --------------------------------------------------------- */

  function sortRegistros() {
    state.registros.sort(function (a, b) {
      var dateA = parseDate(a.criado_em);
      var dateB = parseDate(b.criado_em);
      var diff = (dateA ? dateA.getTime() : 0) - (dateB ? dateB.getTime() : 0);
      if (diff !== 0) return diff;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  function applySnapshot(payload) {
    var rows = payload && Array.isArray(payload.registros) ? payload.registros : [];
    state.registros = rows.slice();
    sortRegistros();
    state.loaded = true;
    state.atualizadoEm = payload && payload.atualizadoEm ? payload.atualizadoEm : new Date().toISOString();
    setStatus(payload && payload.status ? payload.status : 'connecting');
    hideLoading();
    renderAll();
  }

  function handleChange(change) {
    if (!change || !change.tipo) return;

    if (change.tipo === 'DELETE') {
      var before = state.registros.length;
      state.registros = state.registros.filter(function (registro) {
        return registro.id !== change.id;
      });
      if (state.registros.length === before) return;
      state.newIds.delete(change.id);
      updateFooterTime(new Date().toISOString());
      renderAll();
      return;
    }

    var registro = change.registro;
    if (!registro || !registro.id) return;

    var index = state.registros.findIndex(function (item) {
      return item.id === registro.id;
    });
    var isNew = index === -1;

    if (isNew) {
      state.registros.push(registro);
    } else {
      state.registros[index] = registro;
    }
    sortRegistros();
    updateFooterTime(new Date().toISOString());

    if (isNew && change.tipo === 'INSERT') {
      state.newIds.add(registro.id);
      showToast('Nova inscrição: ' + registro.nome + ' · ' + registro.empresa, 'success');
      if (newRowTimers.has(registro.id)) window.clearTimeout(newRowTimers.get(registro.id));
      var timerId = window.setTimeout(function () {
        state.newIds.delete(registro.id);
        newRowTimers.delete(registro.id);
        renderSheet();
      }, 3600);
      newRowTimers.set(registro.id, timerId);
    }

    renderAll();
  }

  function bindEventSourceEvents(source) {
    source.addEventListener('snapshot', function (event) {
      try {
        applySnapshot(JSON.parse(event.data));
      } catch (_error) {
        showLoadingError();
      }
    });
    source.addEventListener('change', function (event) {
      try {
        handleChange(JSON.parse(event.data));
      } catch (_error) {
        // evento malformado: ignora e mantém os dados atuais
      }
    });
    source.addEventListener('status', function (event) {
      try {
        var payload = JSON.parse(event.data);
        setStatus(payload.status);
        if (payload.atualizadoEm) updateFooterTime(payload.atualizadoEm);
      } catch (_error) {
        // ignora
      }
    });
    source.onerror = function () {
      setStatus('reconnecting');
      showLoadingError();
    };
  }

  function startPollingFallback() {
    if (pollTimer) return;
    function poll() {
      fetch('/api/inscricoes', { cache: 'no-store' })
        .then(function (response) {
          if (!response.ok) throw new Error('http');
          return response.json();
        })
        .then(function (payload) {
          if (payload && payload.ok) {
            applySnapshot({
              registros: payload.registros,
              status: payload.status,
              atualizadoEm: payload.atualizadoEm
            });
          }
        })
        .catch(function () {
          setStatus('offline');
          showLoadingError();
        });
    }
    poll();
    pollTimer = window.setInterval(poll, 10000);
  }

  function connectEvents() {
    if (typeof window.EventSource !== 'function') {
      startPollingFallback();
      return;
    }
    try {
      eventSource = new EventSource('/api/events');
      bindEventSourceEvents(eventSource);
    } catch (_error) {
      startPollingFallback();
    }
  }

  function refreshData() {
    if (refreshing) return;
    refreshing = true;
    var originalLabel = els.refreshLabel.textContent;
    els.refreshBtn.disabled = true;
    els.refreshBtn.classList.add('is-loading');
    els.refreshLabel.textContent = 'Atualizando...';

    var request;
    if (HOSTED) {
      request = loadHostedSnapshot('manual');
    } else {
      request = fetch('/api/sync', { method: 'POST', headers: { 'Accept': 'application/json' } })
        .then(function (response) {
          return response.json().then(function (payload) {
            if (!response.ok || !payload || !payload.ok) throw new Error('sync');
            return payload;
          });
        });
    }

    request
      .then(function () {
        showToast('Inscrições atualizadas com o banco de dados.', 'info');
      })
      .catch(function () {
        if (!HOSTED || hostedUserId) {
          showToast('Não foi possível atualizar agora. Verifique a conexão e tente novamente.', 'error');
        }
      })
      .finally(function () {
        refreshing = false;
        els.refreshBtn.disabled = false;
        els.refreshBtn.classList.remove('is-loading');
        els.refreshLabel.textContent = originalLabel;
      });
  }

  /* ---------------------------------------------------------
     Formulário de nova inscrição
     --------------------------------------------------------- */

  function initForm() {
    var form = $('mini-form');
    if (!form) return;

    var submitBtn = $('mini-submit');
    var submitLabel = $('mini-submit-label');
    var statusBox = $('form-status');
    var successPanel = $('form-success');
    var successText = $('form-success-text');

    var fields = {
      nome: form.elements.namedItem('nome'),
      email: form.elements.namedItem('email'),
      empresa: form.elements.namedItem('empresa'),
      segmento: form.elements.namedItem('segmento'),
      cargo: form.elements.namedItem('cargo'),
      whatsapp: form.elements.namedItem('whatsapp'),
      consentimento: form.elements.namedItem('consentimento'),
      website: form.elements.namedItem('website')
    };

    if (!fields.nome || !fields.email || !submitBtn || !statusBox || !successPanel) return;

    var FIELD_NAMES = ['nome', 'email', 'empresa', 'segmento', 'cargo', 'whatsapp', 'consentimento'];
    var startedAt = Date.now();
    var isSubmitting = false;
    var submissionId = makeUuid();

    var validators = {
      nome: function (value) {
        var v = cleanText(value);
        if (!v) return 'Informe seu nome.';
        if (v.length < 2) return 'Informe seu nome completo.';
        return '';
      },
      email: function (value) {
        var v = cleanText(value);
        if (!v) return 'Informe seu e-mail.';
        if (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
          return 'Digite um e-mail válido, como nome@empresa.com.br.';
        }
        return '';
      },
      empresa: function (value) {
        var v = cleanText(value);
        if (v.length < 2) return 'Informe o nome da sua empresa.';
        return '';
      },
      segmento: function (value) {
        if (SEGMENTOS.indexOf(String(value || '')) === -1) {
          return 'Selecione o segmento da sua empresa.';
        }
        return '';
      },
      cargo: function (value) {
        var v = cleanText(value);
        if (v.length < 2) return 'Informe seu cargo.';
        return '';
      },
      whatsapp: function (value) {
        var v = cleanText(value);
        if (!v) return '';
        var digits = whatsappDigits(v);
        var ddd = Number(digits.slice(0, 2));
        if ((digits.length !== 10 && digits.length !== 11) || ddd < 11 || ddd > 99) {
          return 'Digite um WhatsApp válido com DDD, por exemplo (11) 91234-5678.';
        }
        return '';
      },
      consentimento: function (_value, input) {
        if (!input || !input.checked) {
          return 'É necessário aceitar a Política de Privacidade para continuar.';
        }
        return '';
      }
    };

    function wrapperFor(name) {
      return form.querySelector('[data-field="' + name + '"]');
    }

    function errorElFor(name) {
      return $('m-erro-' + name);
    }

    function setFieldError(name, message) {
      var wrapper = wrapperFor(name);
      var input = fields[name];
      var errorEl = errorElFor(name);
      if (!wrapper || !input || !errorEl) return;

      if (message) {
        wrapper.classList.add('has-error');
        input.setAttribute('aria-invalid', 'true');
        errorEl.textContent = message;
        errorEl.hidden = false;
      } else {
        wrapper.classList.remove('has-error');
        input.removeAttribute('aria-invalid');
        errorEl.textContent = '';
        errorEl.hidden = true;
      }
    }

    function validateField(name) {
      var input = fields[name];
      var validator = validators[name];
      if (!input || !validator) return '';
      var message = validator(input.value, input);
      setFieldError(name, message);
      return message;
    }

    function validateAll() {
      var firstInvalid = null;
      FIELD_NAMES.forEach(function (name) {
        var message = validateField(name);
        if (message && !firstInvalid) firstInvalid = fields[name];
      });
      return firstInvalid;
    }

    function clearFormStatus() {
      statusBox.textContent = '';
      statusBox.hidden = true;
    }

    function showFormStatus(message, shouldFocus) {
      statusBox.textContent = message;
      statusBox.hidden = false;
      if (shouldFocus) {
        statusBox.focus({ preventScroll: true });
        statusBox.scrollIntoView({
          behavior: window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'center'
        });
      }
    }

    function setSubmitting(active) {
      isSubmitting = active;
      submitBtn.disabled = active;
      submitBtn.classList.toggle('is-loading', active);
      form.setAttribute('aria-busy', active ? 'true' : 'false');
      if (submitLabel) submitLabel.textContent = active ? 'Registrando inscrição...' : 'Registrar inscrição';
    }

    function handleServerError(data) {
      if (data && data.fields && typeof data.fields === 'object') {
        var firstInvalid = null;
        Object.keys(data.fields).forEach(function (name) {
          if (Object.prototype.hasOwnProperty.call(fields, name) && typeof data.fields[name] === 'string') {
            setFieldError(name, String(data.fields[name]).slice(0, 240));
            if (!firstInvalid && fields[name]) firstInvalid = fields[name];
          }
        });
        var summary = (typeof data.message === 'string' && data.message.trim())
          ? data.message.trim()
          : 'Revise os campos destacados e tente novamente.';
        showFormStatus(summary, !firstInvalid);
        if (firstInvalid) firstInvalid.focus();
        return;
      }

      if (data && data.code === 'DUPLICATE' && fields.email) {
        var duplicateMessage = (typeof data.message === 'string' && data.message.trim())
          ? data.message.trim()
          : 'Este e-mail já está inscrito no webinar.';
        setFieldError('email', duplicateMessage);
        showFormStatus(duplicateMessage, false);
        fields.email.focus();
        return;
      }

      var message = (data && typeof data.message === 'string' && data.message.trim())
        ? data.message.trim()
        : 'Não foi possível registrar sua inscrição agora. Tente novamente em instantes.';
      showFormStatus(message, true);
    }

    function parseRegistrationResponse(response) {
      return response.text().then(function (text) {
        var data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (_error) {
          data = null;
        }

        if (!response.ok) {
          if (data && typeof data.message === 'string') return data;
          return {
            ok: false,
            code: 'HTTP_ERROR',
            message: 'Não foi possível registrar sua inscrição agora. Tente novamente em instantes.'
          };
        }

        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          return {
            ok: false,
            code: 'INVALID_RESPONSE',
            message: 'Não foi possível confirmar sua inscrição. Tente novamente em instantes.'
          };
        }
        return data;
      });
    }

    function sendHostedRegistration(payload) {
      if (!hostedClient) {
        return Promise.resolve({
          ok: false,
          code: 'UNAUTHENTICATED',
          message: 'Sua sessão expirou. Entre novamente.'
        });
      }

      return hostedClient.auth.getSession().then(function (result) {
        var session = result && result.data ? result.data.session : null;
        if (!session || !session.access_token) {
          return {
            ok: false,
            code: 'UNAUTHENTICATED',
            message: 'Sua sessão expirou. Entre novamente.'
          };
        }

        var controller = new AbortController();
        var timeoutId = window.setTimeout(function () {
          controller.abort();
        }, 20000);
        var endpoint = SUPABASE_URL + '/functions/v1/' + FUNCTION_NAME;

        return fetch(endpoint, {
          method: 'POST',
          mode: 'cors',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            'apikey': SUPABASE_KEY,
            'Authorization': 'Bearer ' + session.access_token
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        })
          .then(parseRegistrationResponse)
          .finally(function () {
            window.clearTimeout(timeoutId);
          });
      });
    }

    function sendRegistration(payload) {
      if (HOSTED) return sendHostedRegistration(payload);

      var controller = new AbortController();
      var timeoutId = window.setTimeout(function () {
        controller.abort();
      }, 20000);

      return fetch('/api/inscricoes', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      })
        .then(parseRegistrationResponse)
        .finally(function () {
          window.clearTimeout(timeoutId);
        });
    }

    function showSuccess(nome) {
      var cleanName = cleanText(nome);
      if (successText) {
        successText.textContent = cleanName
          ? 'Inscrição de ' + cleanName + ' registrada com sucesso. Ela já aparece na planilha e no dashboard.'
          : 'Inscrição registrada com sucesso. Ela já aparece na planilha e no dashboard.';
      }
      successPanel.hidden = false;
      successPanel.focus({ preventScroll: true });

      form.reset();
      FIELD_NAMES.forEach(function (name) {
        setFieldError(name, '');
      });
      clearFormStatus();
      startedAt = Date.now();
      submissionId = makeUuid();
    }

    /* Máscara do WhatsApp */
    if (fields.whatsapp) {
      fields.whatsapp.addEventListener('input', function () {
        var masked = maskWhatsapp(fields.whatsapp.value);
        if (fields.whatsapp.value !== masked) fields.whatsapp.value = masked;
        var wrapper = wrapperFor('whatsapp');
        if (wrapper && wrapper.classList.contains('has-error')) validateField('whatsapp');
      });
    }

    /* Validação ao sair do campo / alterar seleção */
    FIELD_NAMES.forEach(function (name) {
      var input = fields[name];
      if (!input) return;
      var wrapper = wrapperFor(name);
      var isChoice = input.tagName === 'SELECT' || input.type === 'checkbox';

      if (isChoice) {
        input.addEventListener('change', function () {
          validateField(name);
        });
      } else {
        input.addEventListener('blur', function () {
          validateField(name);
        });
        input.addEventListener('input', function () {
          if (wrapper && wrapper.classList.contains('has-error')) validateField(name);
        });
      }
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (isSubmitting) return;

      clearFormStatus();
      successPanel.hidden = true;

      var firstInvalid = validateAll();
      if (firstInvalid) {
        showFormStatus('Confira os campos destacados para continuar.', false);
        firstInvalid.focus();
        return;
      }

      if (fields.website && fields.website.value.trim() !== '') {
        showFormStatus(MSG_SPAM, true);
        return;
      }

      var elapsedMs = Date.now() - startedAt;
      if (elapsedMs < 2500) {
        showFormStatus('Aguarde um instante e tente novamente.', true);
        return;
      }

      var payload = {
        nome: cleanText(fields.nome.value),
        email: cleanText(fields.email.value).toLowerCase(),
        empresa: cleanText(fields.empresa.value),
        segmento: String(fields.segmento.value || ''),
        cargo: cleanText(fields.cargo.value),
        whatsapp: fields.whatsapp ? cleanText(fields.whatsapp.value) : '',
        consentimento: !!(fields.consentimento && fields.consentimento.checked),
        website: fields.website ? fields.website.value : '',
        elapsedMs: elapsedMs,
        submissionId: submissionId
      };

      setSubmitting(true);

      sendRegistration(payload)
        .then(function (result) {
          var confirmed = !!(
            result &&
            result.ok === true &&
            typeof result.id === 'string' &&
            result.id.trim() !== ''
          );
          if (confirmed) {
            showSuccess(payload.nome);
          } else {
            handleServerError(result);
          }
        })
        .catch(function (error) {
          if (error && error.name === 'AbortError') {
            showFormStatus(
              HOSTED
                ? 'O envio demorou mais que o esperado. Verifique sua conexão e tente novamente.'
                : 'O envio demorou mais que o esperado. Verifique se o painel local está aberto e tente novamente.',
              true
            );
          } else {
            showFormStatus(MSG_GENERIC_ERROR, true);
          }
        })
        .finally(function () {
          setSubmitting(false);
        });
    });
  }

  /* ---------------------------------------------------------
     Inicialização
     --------------------------------------------------------- */

  function cacheElements() {
    function byId(id) {
      return document.getElementById(id);
    }

    els.loginScreen = byId('login-screen');
    els.loginForm = byId('login-form');
    els.loginStatus = byId('login-status');
    els.loginEmail = byId('login-email');
    els.loginPassword = byId('login-password');
    els.loginSubmit = byId('login-submit');
    els.loginSubmitLabel = byId('login-submit-label');
    els.userEmail = byId('user-email');
    els.logoutBtn = byId('logout-btn');
    els.livePill = byId('live-pill');
    els.liveLabel = byId('live-label');
    els.refreshBtn = byId('refresh-btn');
    els.refreshLabel = byId('refresh-label');
    els.loadingBanner = byId('loading-banner');
    els.loadingText = byId('loading-text');
    els.countPlanilha = byId('count-planilha');
    els.footerUpdated = byId('footer-updated');

    els.dashPeriod = byId('dash-period');
    els.dashSegmento = byId('dash-segmento');
    els.dashOrigem = byId('dash-origem');
    els.dashCargo = byId('dash-cargo');
    els.dashSearch = byId('dash-search');
    els.dashClear = byId('dash-clear');
    els.dashFilterSummary = byId('dash-filter-summary');

    els.kpiTotal = byId('kpi-total');
    els.kpiTotalNote = byId('kpi-total-note');
    els.kpiHoje = byId('kpi-hoje');
    els.kpi7d = byId('kpi-7d');
    els.kpiEmpresas = byId('kpi-empresas');
    els.kpiWhatsapp = byId('kpi-whatsapp');
    els.kpiWhatsappNote = byId('kpi-whatsapp-note');
    els.kpiSite = byId('kpi-site');
    els.kpiSiteNote = byId('kpi-site-note');

    els.timelineChart = byId('timeline-chart');
    els.timelineEmpty = byId('timeline-empty');
    els.timelineSubtitle = byId('timeline-subtitle');
    els.timelineTotalChip = byId('timeline-total-chip');
    els.hourChart = byId('hour-chart');
    els.hourEmpty = byId('hour-empty');
    els.hourTotalChip = byId('hour-total-chip');
    els.segmentChart = byId('segment-chart');
    els.segmentEmpty = byId('segment-empty');
    els.originChart = byId('origin-chart');
    els.originEmpty = byId('origin-empty');
    els.originDonut = byId('origin-donut');
    els.originDonutValue = byId('origin-donut-value');
    els.originLegend = byId('origin-legend');
    els.cargoChart = byId('cargo-chart');
    els.cargoEmpty = byId('cargo-empty');
    els.empresaChart = byId('empresa-chart');
    els.empresaEmpty = byId('empresa-empty');

    els.recentBody = byId('recent-body');
    els.recentEmpty = byId('recent-empty');
    els.recentEmptyText = byId('recent-empty-text');
    els.recentTable = document.querySelector('.table-shell--recent .data-table');

    els.sheetSearch = byId('sheet-search');
    els.sheetSegmento = byId('sheet-segmento');
    els.sheetOrigem = byId('sheet-origem');
    els.sheetSort = byId('sheet-sort');
    els.sheetClear = byId('sheet-clear');
    els.sheetCount = byId('sheet-count');
    els.sheetTable = byId('sheet-table');
    els.sheetBody = byId('sheet-body');
    els.sheetEmpty = byId('sheet-empty');
    els.sheetEmptyText = byId('sheet-empty-text');
    els.sheetPagination = byId('sheet-pagination');
    els.sheetPageInfo = byId('sheet-page-info');
    els.sheetPrev = byId('sheet-prev');
    els.sheetNext = byId('sheet-next');
    els.exportCsv = byId('export-csv');
    els.toastRegion = byId('toast-region');
  }

  function init() {
    cacheElements();
    initTabs();
    bindDashFilters();
    bindSheetFilters();
    els.exportCsv.addEventListener('click', exportCsv);
    els.refreshBtn.addEventListener('click', refreshData);
    initForm();

    if (HOSTED) {
      initHosted();
      return;
    }

    document.documentElement.classList.add('is-authenticated');
    setStatus('connecting');
    renderAll();
    connectEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
