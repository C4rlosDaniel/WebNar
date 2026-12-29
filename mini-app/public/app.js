/* =========================================================
   Webinar AGR — Painel local de inscrições
   - Planilha em tempo real via SSE (Supabase Realtime no servidor)
   - Dashboard por período, segmento, de onde veio, como nos conheceu, cargo e empresa
   - Aba Formulário com o link da página pública de inscrição
   ========================================================= */

(function () {
  'use strict';

  var TZ = 'America/Sao_Paulo';
  var SEGMENTOS = ['Varejo', 'Contabilidade', 'Comércio', 'Outro'];
  var PAGE_SIZE = 25;
  var MAX_CHART_DAYS = 62;
  var ORIGEM_LEAD_MAX = 80;
  var LOCAL_FORM_URL = 'http://127.0.0.1:5500/';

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
  var FORM_URL = normalizeFormUrl(PANEL_CONFIG.formUrl || (HOSTED ? '' : LOCAL_FORM_URL));
  var HOSTED_PAGE_SIZE = 1000;
  var EventoModulo = window.AGREvento && typeof window.AGREvento === 'object'
    ? window.AGREvento
    : null;
  var DEFAULT_EVENTO = EventoModulo && EventoModulo.DEFAULT_EVENTO
    ? EventoModulo.DEFAULT_EVENTO
    : { data: '2027-01-06', hora: '17:00' };

  var state = {
    registros: [],
    loaded: false,
    status: 'connecting',
    atualizadoEm: null,
    eventoConfig: { data: DEFAULT_EVENTO.data, hora: DEFAULT_EVENTO.hora },
    newIds: new Set(),
    activeTab: 'dashboard',
    dash: { period: 'all', segmento: '', origemLead: '', origemInformada: '', cargo: '', search: '' },
    sheet: { search: '', segmento: '', origemLead: '', origemInformada: '', sort: 'recent', page: 1 }
  };

  var els = {};
  var newRowTimers = new Map();
  var eventSource = null;
  var pollTimer = null;
  var refreshing = false;
  var deleteInFlight = false;
  var pendingDelete = null;
  var deleteTrigger = null;
  var eventDateInFlight = false;
  var pendingEvento = null;
  var eventDateTrigger = null;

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

  function normalizeEventoConfig(input) {
    if (!EventoModulo || typeof EventoModulo.normalizeEvento !== 'function') return null;
    return EventoModulo.normalizeEvento(input);
  }

  function sameEventoConfig(a, b) {
    return !!(a && b && a.data === b.data && a.hora === b.hora);
  }

  function formatEvento(formato) {
    if (!EventoModulo || typeof EventoModulo.formatEvento !== 'function') return '';
    return EventoModulo.formatEvento(state.eventoConfig, formato) || '';
  }

  function updateEventFormValues() {
    if (els.eventDateInput) els.eventDateInput.value = state.eventoConfig.data;
    if (els.eventTimeInput) els.eventTimeInput.value = state.eventoConfig.hora;
  }

  function applyEventoConfig(input, options) {
    var normalized = normalizeEventoConfig(input);
    if (!normalized) return false;
    var changed = !sameEventoConfig(state.eventoConfig, normalized);
    state.eventoConfig = normalized;
    if (EventoModulo && typeof EventoModulo.applyEvento === 'function') {
      EventoModulo.applyEvento(document, normalized);
    }
    updateEventFormValues();
    if (changed && options && options.notify) {
      showToast('Data do evento atualizada para ' + formatEvento('curto') + '.', 'info');
    }
    return changed;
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

  function origemLeadLabel(value) {
    var text = cleanText(value);
    return text || '—';
  }

  function origemInformadaLabel(value) {
    var text = cleanText(value);
    return text || '—';
  }

  function emailStatusLabel(value) {
    var v = cleanText(value).toLowerCase();
    if (v === 'entregue') return 'Entregue';
    if (v === 'enviado') return 'Enviado';
    if (v === 'atrasado') return 'Atrasado';
    if (v === 'bounce') return 'Bounce';
    if (v === 'reclamado') return 'Reclamação';
    if (v === 'falhou') return 'Falhou';
    return '—';
  }

  function emailStatusBadge(value) {
    var v = cleanText(value).toLowerCase();
    var label = emailStatusLabel(v);
    if (!v) return document.createTextNode('—');
    var cls = 'badge ';
    if (v === 'entregue') cls += 'badge--ok';
    else if (v === 'enviado' || v === 'atrasado') cls += 'badge--warn';
    else if (v === 'bounce' || v === 'reclamado' || v === 'falhou') cls += 'badge--danger';
    else cls += 'badge--segmento';
    return el('span', cls, label);
  }

  function normalizeFormUrl(value) {
    var raw = cleanText(value);
    if (!raw) return '';
    try {
      var url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
      return url.toString();
    } catch (_error) {
      return '';
    }
  }

  function cleanOrigemLead(value) {
    return String(value || '')
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, ORIGEM_LEAD_MAX);
  }

  var SHORT_FORM_PATHS = {
    whatsapp: 'w',
    zap: 'w',
    instagram: 'i',
    insta: 'i',
    linkedin: 'in',
    facebook: 'f',
    youtube: 'y',
    google: 'g',
    indicacao: 'r',
    'indicacao de alguem': 'r',
    painel: 'p'
  };

  function normalizeOriginKey(value) {
    var text = cleanOrigemLead(value).toLowerCase();
    try {
      text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    } catch (_error) {
      // navegador sem normalize: mantém o texto original em minúsculas
    }
    return text.replace(/\s+/g, ' ');
  }

  function buildFormUrl(base, origem) {
    if (!base) return '';
    try {
      var url = new URL(base);
      var clean = cleanOrigemLead(origem);
      var shortPath = SHORT_FORM_PATHS[normalizeOriginKey(clean)];
      if (shortPath) {
        url.pathname = '/' + shortPath;
        url.search = '';
        url.hash = '';
        return url.toString();
      }
      if (clean) url.searchParams.set('origem', clean);
      else url.searchParams.delete('origem');
      return url.toString();
    } catch (_error) {
      return '';
    }
  }

  function makeBadge(text, className) {
    return el('span', 'badge ' + className, text);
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
      registro.origem_lead || '',
      registro.origem_informada || '',
      emailStatusLabel(registro.email_status)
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
        .select('id,submission_id,criado_em,nome,email,empresa,segmento,cargo,whatsapp,consentimento_lgpd,origem,origem_lead,origem_informada,evento,email_provedor_id,email_status,email_status_atualizado_em')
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

  function loadHostedEventoConfig() {
    if (!hostedClient || !hostedUserId) return Promise.resolve();
    var query = hostedClient
      .from('evento_config')
      .select('evento,data,hora')
      .eq('evento', EVENTO);
    return Promise.resolve(query).then(function (result) {
      if (!result || result.error) return;
      var rows = Array.isArray(result.data) ? result.data : result.data ? [result.data] : [];
      if (!rows.length) return;
      var normalized = normalizeEventoConfig(rows[0]);
      if (normalized) applyEventoConfig(normalized, { notify: false });
    });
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
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'evento_config' },
          function (payload) {
            var row = payload && (payload.new || payload.old);
            if (!row || row.evento !== EVENTO) return;
            var normalized = normalizeEventoConfig({ data: row.data, hora: row.hora });
            if (normalized) applyEventoConfig(normalized, { notify: !eventDateInFlight });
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
      loadHostedEventoConfig().catch(function () {});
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
      f.origemLead ||
      f.origemInformada ||
      f.cargo ||
      cleanText(f.search)
    );
  }

  function hasActiveSheetFilters() {
    var f = state.sheet;
    return !!(cleanText(f.search) || f.segmento || f.origemLead || f.origemInformada);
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
      if (f.origemLead && cleanText(registro.origem_lead) !== f.origemLead) return false;
      if (f.origemInformada && cleanText(registro.origem_informada) !== f.origemInformada) return false;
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
      tr.appendChild(el('td', '', origemLeadLabel(registro.origem_lead)));
      tr.appendChild(el('td', '', origemInformadaLabel(registro.origem_informada)));
      var tdEmailStatus = el('td', '');
      tdEmailStatus.appendChild(emailStatusBadge(registro.email_status));
      tr.appendChild(tdEmailStatus);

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
    if (state.dash.origemLead) parts.push('De onde veio: ' + state.dash.origemLead);
    if (state.dash.origemInformada) parts.push('Como nos conheceu: ' + state.dash.origemInformada);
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
    var empresas = new Set();

    filtered.forEach(function (registro) {
      var key = registroDayKey(registro);
      if (key === today) hoje += 1;
      if (key >= weekStart && key <= today) semana += 1;
      if (registro.whatsapp) comWhats += 1;
      var empresaKey = normalizeText(registro.empresa);
      if (empresaKey) empresas.add(empresaKey);
    });

    var whatsPct = total ? Math.round((comWhats / total) * 100) : 0;

    els.kpiTotal.textContent = formatNumber(total);
    els.kpiTotalNote.textContent = hasActiveDashFilters() ? 'no recorte filtrado' : 'todas as inscrições';
    els.kpiHoje.textContent = formatNumber(hoje);
    els.kpi7d.textContent = formatNumber(semana);
    els.kpiEmpresas.textContent = formatNumber(empresas.size);
    els.kpiWhatsapp.textContent = whatsPct + '%';
    els.kpiWhatsappNote.textContent = formatNumber(comWhats) + ' de ' + formatNumber(total) +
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

    renderBarList(
      els.originLeadChart,
      els.originLeadEmpty,
      aggregateTop(filtered, 'origem_lead', 6, 'Outras origens', 'Não informado'),
      total
    );

    renderBarList(
      els.origemInformadaChart,
      els.origemInformadaEmpty,
      aggregateTop(filtered, 'origem_informada', 6, 'Outras origens', 'Não informado'),
      total
    );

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
      if (f.origemLead && cleanText(registro.origem_lead) !== f.origemLead) return false;
      if (f.origemInformada && cleanText(registro.origem_informada) !== f.origemInformada) return false;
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
    els.exportXlsx.disabled = total === 0;

    if (!total) {
      els.sheetTable.hidden = true;
      els.sheetEmpty.hidden = false;
      els.sheetEmptyText.textContent = state.registros.length
        ? 'Nenhuma inscrição encontrada com esses filtros. Ajuste a busca ou limpe os filtros.'
        : 'Nenhuma inscrição ainda. Compartilhe o link da aba “Formulário” para começar.';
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
      tr.appendChild(el('td', '', origemLeadLabel(registro.origem_lead)));
      tr.appendChild(el('td', '', origemInformadaLabel(registro.origem_informada)));
      var tdEmailStatus = el('td', '');
      tdEmailStatus.appendChild(emailStatusBadge(registro.email_status));
      tr.appendChild(tdEmailStatus);

      var tdLgpd = document.createElement('td');
      tdLgpd.appendChild(makeBadge(registro.consentimento_lgpd ? 'Sim' : 'Não', 'badge--ok'));
      tr.appendChild(tdLgpd);

      var tdActions = el('td', 'cell-actions');
      tdActions.appendChild(createDeleteButton(registro));
      tr.appendChild(tdActions);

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

    var origensLeadMap = new Map();
    state.registros.forEach(function (registro) {
      var origemLead = cleanText(registro.origem_lead);
      if (!origemLead) return;
      var key = normalizeText(origemLead);
      if (!origensLeadMap.has(key)) origensLeadMap.set(key, origemLead);
    });
    var origensLead = Array.from(origensLeadMap.values()).sort(function (a, b) {
      return a.localeCompare(b, 'pt-BR', { sensitivity: 'base' });
    });
    state.dash.origemLead = setSelectOptions(
      els.dashOrigemLead,
      origensLead,
      'Todas as origens',
      state.dash.origemLead
    );
    state.sheet.origemLead = setSelectOptions(
      els.sheetOrigemLead,
      origensLead,
      'Todas',
      state.sheet.origemLead
    );

    var origensInformadasMap = new Map();
    state.registros.forEach(function (registro) {
      var origemInformada = cleanText(registro.origem_informada);
      if (!origemInformada) return;
      var key = normalizeText(origemInformada);
      if (!origensInformadasMap.has(key)) origensInformadasMap.set(key, origemInformada);
    });
    var origensInformadas = Array.from(origensInformadasMap.values()).sort(function (a, b) {
      return a.localeCompare(b, 'pt-BR', { sensitivity: 'base' });
    });
    state.dash.origemInformada = setSelectOptions(
      els.dashOrigemInformada,
      origensInformadas,
      'Todas as origens',
      state.dash.origemInformada
    );
    state.sheet.origemInformada = setSelectOptions(
      els.sheetOrigemInformada,
      origensInformadas,
      'Todas',
      state.sheet.origemInformada
    );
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
    if (initial === 'nova') initial = 'formulario';
    switchTab(['dashboard', 'planilha', 'formulario'].indexOf(initial) !== -1 ? initial : 'dashboard', false);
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
    els.dashOrigemLead.addEventListener('change', function () {
      state.dash.origemLead = els.dashOrigemLead.value;
      renderDashboard();
    });
    els.dashOrigemInformada.addEventListener('change', function () {
      state.dash.origemInformada = els.dashOrigemInformada.value;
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
      state.dash = { period: 'all', segmento: '', origemLead: '', origemInformada: '', cargo: '', search: '' };
      els.dashPeriod.value = 'all';
      els.dashSegmento.value = '';
      els.dashOrigemLead.value = '';
      els.dashOrigemInformada.value = '';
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
    els.sheetOrigemLead.addEventListener('change', function () {
      state.sheet.origemLead = els.sheetOrigemLead.value;
      state.sheet.page = 1;
      renderSheet();
    });
    els.sheetOrigemInformada.addEventListener('change', function () {
      state.sheet.origemInformada = els.sheetOrigemInformada.value;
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
      state.sheet.origemLead = '';
      state.sheet.origemInformada = '';
      state.sheet.page = 1;
      els.sheetSearch.value = '';
      els.sheetSegmento.value = '';
      els.sheetOrigemLead.value = '';
      els.sheetOrigemInformada.value = '';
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

  var EXPORT_HEADERS = [
    'Data/Hora',
    'Nome',
    'E-mail',
    'Empresa',
    'Segmento',
    'Cargo',
    'WhatsApp',
    'De onde veio',
    'Como nos conheceu',
    'Status e-mail confirmação',
    'Consentimento LGPD'
  ];

  function buildExportRows(rows) {
    return rows.map(function (registro) {
      return [
        formatDateTime(registro.criado_em, true),
        registro.nome || '',
        registro.email || '',
        registro.empresa || '',
        registro.segmento || '',
        registro.cargo || '',
        registro.whatsapp ? formatWhatsapp(registro.whatsapp) : '',
        registro.origem_lead || '',
        registro.origem_informada || '',
        emailStatusLabel(registro.email_status),
        registro.consentimento_lgpd ? 'Sim' : 'Não'
      ];
    });
  }

  function buildCsv(rows) {
    var lines = [EXPORT_HEADERS.map(csvCell).join(';')];
    buildExportRows(rows).forEach(function (row) {
      lines.push(row.map(csvCell).join(';'));
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1500);
  }

  function exportXlsx() {
    var rows = getSheetFiltered();
    if (!rows.length) {
      showToast('Não há inscrições para exportar com os filtros atuais.', 'info');
      return;
    }
    var xlsx = window.MyFlyXlsx;
    if (!xlsx || typeof xlsx.makeWorkbookBlob !== 'function') {
      showToast('Não foi possível gerar o arquivo Excel. Recarregue a página e tente novamente.', 'error');
      return;
    }
    var blob;
    try {
      blob = xlsx.makeWorkbookBlob('Inscrições', EXPORT_HEADERS, buildExportRows(rows));
    } catch (_error) {
      showToast('Não foi possível gerar o arquivo Excel. Tente novamente.', 'error');
      return;
    }
    downloadBlob(blob, 'inscricoes-webinar-agr-' + todayKey() + '.xlsx');
    showToast(formatNumber(rows.length) + ' ' + plural(rows.length, 'inscrição exportada', 'inscrições exportadas') + ' em Excel.', 'success');
  }

  function exportCsv() {
    var rows = getSheetFiltered();
    if (!rows.length) {
      showToast('Não há inscrições para exportar com os filtros atuais.', 'info');
      return;
    }
    var csv = buildCsv(rows);
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, 'inscricoes-webinar-agr-' + todayKey() + '.csv');
    showToast(formatNumber(rows.length) + ' ' + plural(rows.length, 'inscrição exportada', 'inscrições exportadas') + ' em CSV.', 'success');
  }

  /* ---------------------------------------------------------
     Exclusão de inscrição
     --------------------------------------------------------- */

  function createDeleteButton(registro) {
    var button = el('button', 'btn btn-danger btn-sm btn-delete');
    button.type = 'button';
    button.setAttribute('data-delete-id', registro.id);
    button.title = 'Excluir inscrição';
    button.setAttribute(
      'aria-label',
      registro.nome ? 'Excluir inscrição de ' + registro.nome : 'Excluir inscrição'
    );

    var icon = el('span', 'btn-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false">' +
      '<path d="M4 7h16"></path>' +
      '<path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>' +
      '<path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"></path>' +
      '<path d="M10 11v6M14 11v6"></path>' +
      '</svg>';
    button.appendChild(icon);
    button.appendChild(el('span', '', 'Excluir'));
    return button;
  }

  function setDeleteBusy(active) {
    deleteInFlight = active;
    if (els.deleteCancel) els.deleteCancel.disabled = active;
    if (els.deleteConfirm) {
      els.deleteConfirm.disabled = active;
      els.deleteConfirm.classList.toggle('is-loading', active);
    }
    if (els.deleteConfirmLabel) {
      els.deleteConfirmLabel.textContent = active ? 'Excluindo...' : 'Excluir inscrição';
    }
    if (els.deleteForm) els.deleteForm.setAttribute('aria-busy', active ? 'true' : 'false');
  }

  function showDeleteError(message) {
    if (!els.deleteError) return;
    els.deleteError.textContent = message || '';
    els.deleteError.hidden = !message;
  }

  function openDeleteDialog(registro, trigger) {
    if (!registro || deleteInFlight) return;
    if (!els.deleteDialog || typeof els.deleteDialog.showModal !== 'function') {
      if (window.confirm('Excluir permanentemente a inscrição de ' + (registro.nome || registro.email || 'inscrito') + '?')) {
        pendingDelete = registro;
        deleteTrigger = trigger || null;
        confirmDelete();
      }
      return;
    }

    if (els.deleteDialog.open) els.deleteDialog.close();
    pendingDelete = registro;
    deleteTrigger = trigger || null;
    if (els.deleteTargetName) els.deleteTargetName.textContent = registro.nome || 'Sem nome';
    if (els.deleteTargetEmail) els.deleteTargetEmail.textContent = registro.email || 'e-mail não informado';
    showDeleteError('');
    setDeleteBusy(false);
    els.deleteDialog.showModal();
    if (els.deleteCancel) els.deleteCancel.focus();
  }

  function closeDeleteDialog() {
    if (!els.deleteDialog) return;
    if (els.deleteDialog.open) els.deleteDialog.close();
  }

  function deleteLocalRegistro(id) {
    return fetch('/api/inscricoes/' + encodeURIComponent(id), {
      method: 'DELETE',
      headers: { 'Accept': 'application/json' }
    }).then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (payload) {
          if (!response.ok || !payload || !payload.ok) {
            var error = new Error((payload && payload.message) || 'Não foi possível excluir a inscrição.');
            error.code = payload && payload.code;
            error.status = response.status;
            throw error;
          }
          return payload;
        });
    });
  }

  function deleteHostedRegistro(id) {
    return hostedClient.auth.getSession().then(function (result) {
      var session = result && result.data ? result.data.session : null;
      if (!session || !session.access_token) {
        var authError = new Error('Sua sessão expirou. Entre novamente.');
        authError.code = 'UNAUTHENTICATED';
        authError.status = 401;
        throw authError;
      }
      return fetch(SUPABASE_URL + '/functions/v1/' + FUNCTION_NAME, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': SUPABASE_KEY,
          'Authorization': 'Bearer ' + session.access_token
        },
        body: JSON.stringify({ action: 'delete', id: id, evento: EVENTO })
      }).then(function (response) {
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (payload) {
            if (!response.ok || !payload || !payload.ok) {
              var error = new Error((payload && payload.message) || 'Não foi possível excluir a inscrição.');
              error.code = payload && payload.code;
              error.status = response.status;
              throw error;
            }
            return payload;
          });
      });
    });
  }

  function confirmDelete() {
    if (deleteInFlight || !pendingDelete) return;
    var registro = pendingDelete;
    var label = registro.nome || registro.email || 'inscrito';
    setDeleteBusy(true);
    showDeleteError('');

    var request = HOSTED ? deleteHostedRegistro(registro.id) : deleteLocalRegistro(registro.id);
    request
      .then(function () {
        setDeleteBusy(false);
        handleChange({ tipo: 'DELETE', id: registro.id });
        closeDeleteDialog();
        showToast('Inscrição de ' + label + ' excluída.', 'success');
      })
      .catch(function (error) {
        setDeleteBusy(false);
        if (error && error.code === 'NOT_FOUND') {
          handleChange({ tipo: 'DELETE', id: registro.id });
          closeDeleteDialog();
          showToast('Essa inscrição já havia sido removida.', 'info');
          return;
        }
        if (HOSTED && error && error.status === 401) {
          closeDeleteDialog();
          loginNoticePending = 'Sua sessão expirou. Entre novamente.';
          if (hostedClient) {
            hostedClient.auth.signOut().catch(function () {
              handleHostedSignedOut();
            });
          } else {
            handleHostedSignedOut();
          }
          return;
        }
        var message = error && error.message && (error.code || error.status)
          ? error.message
          : 'Não foi possível excluir a inscrição agora. Verifique sua conexão e tente novamente.';
        showDeleteError(message);
        if (els.deleteConfirm) els.deleteConfirm.focus();
      });
  }

  function bindDeleteDialog() {
    if (els.sheetBody && els.sheetBody.getAttribute('data-delete-bound') !== 'true') {
      els.sheetBody.setAttribute('data-delete-bound', 'true');
      els.sheetBody.addEventListener('click', function (event) {
        var target = event.target;
        var button = target && typeof target.closest === 'function' ? target.closest('[data-delete-id]') : null;
        if (!button || !els.sheetBody.contains(button)) return;
        var id = button.getAttribute('data-delete-id');
        var registro = state.registros.filter(function (item) {
          return item.id === id;
        })[0];
        if (registro) openDeleteDialog(registro, button);
      });
    }

    if (!els.deleteDialog || els.deleteDialog.getAttribute('data-bound') === 'true') return;
    els.deleteDialog.setAttribute('data-bound', 'true');

    if (els.deleteForm) {
      els.deleteForm.addEventListener('submit', function (event) {
        event.preventDefault();
        confirmDelete();
      });
    }
    if (els.deleteCancel) {
      els.deleteCancel.addEventListener('click', function () {
        if (!deleteInFlight) closeDeleteDialog();
      });
    }
    els.deleteDialog.addEventListener('cancel', function (event) {
      if (deleteInFlight) event.preventDefault();
    });
    els.deleteDialog.addEventListener('close', function () {
      var trigger = deleteTrigger;
      pendingDelete = null;
      deleteTrigger = null;
      setDeleteBusy(false);
      showDeleteError('');
      if (trigger && document.contains(trigger)) trigger.focus();
      else if (els.sheetSearch) els.sheetSearch.focus();
    });
  }

  /* ---------------------------------------------------------
     Data do evento
     --------------------------------------------------------- */

  function showEventDateInlineError(message) {
    if (!els.eventDateError) return;
    els.eventDateError.textContent = message || '';
    els.eventDateError.hidden = !message;
    if (els.eventDateInput) {
      if (message) els.eventDateInput.setAttribute('aria-invalid', 'true');
      else els.eventDateInput.removeAttribute('aria-invalid');
    }
  }

  function showEventDateDialogError(message) {
    if (!els.eventDateDialogError) return;
    els.eventDateDialogError.textContent = message || '';
    els.eventDateDialogError.hidden = !message;
  }

  function setEventDateBusy(active) {
    eventDateInFlight = active;
    if (els.eventDateCancel) els.eventDateCancel.disabled = active;
    if (els.eventDateConfirm) {
      els.eventDateConfirm.disabled = active;
      els.eventDateConfirm.classList.toggle('is-loading', active);
    }
    if (els.eventDateConfirmLabel) {
      els.eventDateConfirmLabel.textContent = active ? 'Salvando...' : 'Salvar nova data';
    }
    if (els.eventDateConfirmForm) {
      els.eventDateConfirmForm.setAttribute('aria-busy', active ? 'true' : 'false');
    }
    if (els.eventDateSave) {
      els.eventDateSave.disabled = active;
      els.eventDateSave.classList.toggle('is-loading', active);
    }
    if (els.eventDateSaveLabel) {
      els.eventDateSaveLabel.textContent = active ? 'Salvando...' : 'Salvar nova data';
    }
    if (els.eventDateForm) {
      els.eventDateForm.setAttribute('aria-busy', active ? 'true' : 'false');
    }
  }

  function closeEventDateDialog() {
    if (!els.eventDateDialog) return;
    if (els.eventDateDialog.open) els.eventDateDialog.close();
  }

  function openEventDateDialog(evento) {
    if (!evento || eventDateInFlight) return;
    if (!els.eventDateDialog || typeof els.eventDateDialog.showModal !== 'function') {
      var novoLabel = EventoModulo && EventoModulo.formatEvento
        ? EventoModulo.formatEvento(evento, 'curto')
        : '';
      if (window.confirm('Alterar a data do evento para ' + novoLabel + '?')) {
        pendingEvento = evento;
        eventDateTrigger = els.eventDateSave || null;
        confirmEventDateChange();
      }
      return;
    }

    if (els.eventDateDialog.open) els.eventDateDialog.close();
    pendingEvento = evento;
    eventDateTrigger = els.eventDateSave || null;
    if (els.eventDateOld) els.eventDateOld.textContent = formatEvento('curto');
    if (els.eventDateNew) {
      els.eventDateNew.textContent = EventoModulo && EventoModulo.formatEvento
        ? EventoModulo.formatEvento(evento, 'curto') || ''
        : '';
    }
    showEventDateDialogError('');
    setEventDateBusy(false);
    els.eventDateDialog.showModal();
    if (els.eventDateCancel) els.eventDateCancel.focus();
  }

  function saveLocalEvento(evento) {
    return fetch('/api/evento', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ data: evento.data, hora: evento.hora })
    }).then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (payload) {
          if (!response.ok || !payload || !payload.ok) {
            var error = new Error((payload && payload.message) || 'Não foi possível salvar a data do evento.');
            error.code = payload && payload.code;
            error.status = response.status;
            throw error;
          }
          return payload;
        });
    });
  }

  function saveHostedEvento(evento) {
    return hostedClient.auth.getSession().then(function (result) {
      var session = result && result.data ? result.data.session : null;
      if (!session || !session.access_token) {
        var authError = new Error('Sua sessão expirou. Entre novamente.');
        authError.code = 'UNAUTHENTICATED';
        authError.status = 401;
        throw authError;
      }
      return fetch(SUPABASE_URL + '/functions/v1/' + FUNCTION_NAME, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': SUPABASE_KEY,
          'Authorization': 'Bearer ' + session.access_token
        },
        body: JSON.stringify({
          action: 'update-evento',
          evento: EVENTO,
          data: evento.data,
          hora: evento.hora
        })
      }).then(function (response) {
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (payload) {
            if (!response.ok || !payload || !payload.ok) {
              var error = new Error((payload && payload.message) || 'Não foi possível salvar a data do evento.');
              error.code = payload && payload.code;
              error.status = response.status;
              throw error;
            }
            return payload;
          });
      });
    });
  }

  function confirmEventDateChange() {
    if (eventDateInFlight || !pendingEvento) return;
    var evento = pendingEvento;
    setEventDateBusy(true);
    showEventDateDialogError('');

    var request = HOSTED ? saveHostedEvento(evento) : saveLocalEvento(evento);
    request
      .then(function (payload) {
        setEventDateBusy(false);
        var saved = normalizeEventoConfig(payload && payload.evento ? payload.evento : evento) || evento;
        applyEventoConfig(saved, { notify: false });
        pendingEvento = null;
        closeEventDateDialog();
        showEventDateInlineError('');
        showToast('Data do evento atualizada para ' + formatEvento('curto') + '.', 'success');
      })
      .catch(function (error) {
        setEventDateBusy(false);
        if (HOSTED && error && error.status === 401) {
          closeEventDateDialog();
          loginNoticePending = 'Sua sessão expirou. Entre novamente.';
          if (hostedClient) {
            hostedClient.auth.signOut().catch(function () {
              handleHostedSignedOut();
            });
          } else {
            handleHostedSignedOut();
          }
          return;
        }
        var message = error && error.message && (error.code || error.status)
          ? error.message
          : 'Não foi possível salvar a data do evento agora. Verifique sua conexão e tente novamente.';
        if (els.eventDateDialog && els.eventDateDialog.open) {
          showEventDateDialogError(message);
          if (els.eventDateConfirm) els.eventDateConfirm.focus();
        } else {
          showToast(message, 'error');
        }
      });
  }

  function submitEventDateForm() {
    if (!els.eventDateInput || !els.eventTimeInput) return;
    var data = String(els.eventDateInput.value || '').trim();
    var hora = String(els.eventTimeInput.value || '').trim();

    showEventDateInlineError('');
    if (!data) {
      showEventDateInlineError('Informe a nova data do evento.');
      els.eventDateInput.focus();
      return;
    }
    if (!hora) {
      showEventDateInlineError('Informe o horário do evento.');
      els.eventTimeInput.focus();
      return;
    }
    var normalized = normalizeEventoConfig({ data: data, hora: hora });
    if (!normalized) {
      showEventDateInlineError('Informe uma data e um horário válidos.');
      els.eventDateInput.focus();
      return;
    }
    if (sameEventoConfig(normalized, state.eventoConfig)) {
      showEventDateInlineError('A data informada já é a data atual do evento.');
      els.eventDateInput.focus();
      return;
    }
    openEventDateDialog(normalized);
  }

  function bindEventDateControls() {
    var form = els.eventDateForm;
    if (form && form.getAttribute('data-bound') !== 'true') {
      form.setAttribute('data-bound', 'true');
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        submitEventDateForm();
      });
    }
    if (els.eventDateInput && els.eventDateInput.getAttribute('data-clear-bound') !== 'true') {
      els.eventDateInput.setAttribute('data-clear-bound', 'true');
      els.eventDateInput.addEventListener('input', function () {
        if (els.eventDateError && !els.eventDateError.hidden) showEventDateInlineError('');
      });
    }
    if (els.eventTimeInput && els.eventTimeInput.getAttribute('data-clear-bound') !== 'true') {
      els.eventTimeInput.setAttribute('data-clear-bound', 'true');
      els.eventTimeInput.addEventListener('input', function () {
        if (els.eventDateError && !els.eventDateError.hidden) showEventDateInlineError('');
      });
    }

    if (!els.eventDateDialog || els.eventDateDialog.getAttribute('data-bound') === 'true') return;
    els.eventDateDialog.setAttribute('data-bound', 'true');

    if (els.eventDateConfirmForm) {
      els.eventDateConfirmForm.addEventListener('submit', function (event) {
        event.preventDefault();
        confirmEventDateChange();
      });
    }
    if (els.eventDateCancel) {
      els.eventDateCancel.addEventListener('click', function () {
        if (!eventDateInFlight) closeEventDateDialog();
      });
    }
    els.eventDateDialog.addEventListener('cancel', function (event) {
      if (eventDateInFlight) event.preventDefault();
    });
    els.eventDateDialog.addEventListener('close', function () {
      var trigger = eventDateTrigger;
      pendingEvento = null;
      eventDateTrigger = null;
      setEventDateBusy(false);
      showEventDateDialogError('');
      if (trigger && document.contains(trigger)) trigger.focus();
      else if (els.eventDateInput) els.eventDateInput.focus();
    });
  }

  function initEventDate() {
    applyEventoConfig(state.eventoConfig, { notify: false });
    bindEventDateControls();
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
    if (payload && payload.evento) applyEventoConfig(payload.evento, { notify: false });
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
    source.addEventListener('evento', function (event) {
      try {
        var payload = JSON.parse(event.data);
        var config = payload && payload.evento ? payload.evento : payload;
        applyEventoConfig(config, { notify: false });
      } catch (_error) {
        // evento malformado: mantém a data atual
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
              atualizadoEm: payload.atualizadoEm,
              evento: payload.evento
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
      request = Promise.all([
        loadHostedSnapshot('manual'),
        loadHostedEventoConfig().catch(function () {})
      ]);
    } else {
      request = fetch('/api/sync', { method: 'POST', headers: { 'Accept': 'application/json' } })
        .then(function (response) {
          return response.json().then(function (payload) {
            if (!response.ok || !payload || !payload.ok) throw new Error('sync');
            if (payload.evento) applyEventoConfig(payload.evento, { notify: false });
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
     Formulário online (link)
     --------------------------------------------------------- */

  function initFormLink() {
    var linkBox = $('form-online-link');
    var openBtn = $('form-open-btn');
    var copyBtn = $('form-copy-btn');
    var copyLabel = $('form-copy-label');
    var urlLabel = $('form-online-url');
    var originInput = $('form-origin-input');
    var statusBox = $('form-link-status');
    if (!linkBox || !openBtn || !copyBtn || !urlLabel) return;

    var copyTimer = null;

    function showLinkStatus(message) {
      if (!statusBox) return;
      statusBox.textContent = message || '';
      statusBox.hidden = !message;
    }

    function disableLink(message) {
      linkBox.removeAttribute('href');
      linkBox.setAttribute('aria-disabled', 'true');
      linkBox.classList.add('is-disabled');
      openBtn.removeAttribute('href');
      openBtn.setAttribute('aria-disabled', 'true');
      openBtn.classList.add('is-disabled');
      copyBtn.disabled = true;
      urlLabel.textContent = 'Link não configurado';
      showLinkStatus(message);
    }

    if (!FORM_URL) {
      disableLink(HOSTED
        ? 'Link do formulário não configurado. Defina PAINEL_FORM_URL no build do painel.'
        : 'Não foi possível carregar o endereço do formulário.');
      return;
    }

    function currentUrl() {
      return buildFormUrl(FORM_URL, originInput ? originInput.value : '');
    }

    function updateLink() {
      var fullUrl = currentUrl();
      if (!fullUrl) {
        disableLink('Não foi possível montar o link do formulário. Verifique o endereço configurado.');
        return;
      }
      showLinkStatus('');
      linkBox.removeAttribute('aria-disabled');
      linkBox.classList.remove('is-disabled');
      openBtn.removeAttribute('aria-disabled');
      openBtn.classList.remove('is-disabled');
      copyBtn.disabled = false;
      linkBox.href = fullUrl;
      openBtn.href = fullUrl;
      urlLabel.textContent = fullUrl;
    }

    if (originInput) {
      originInput.addEventListener('input', updateLink);
    }
    updateLink();

    copyBtn.addEventListener('click', function () {
      var fullUrl = currentUrl();
      if (!fullUrl) return;
      var done = function () {
        if (copyLabel) copyLabel.textContent = 'Link copiado!';
        if (copyTimer) window.clearTimeout(copyTimer);
        copyTimer = window.setTimeout(function () {
          if (copyLabel) copyLabel.textContent = 'Copiar link';
        }, 2200);
      };
      var fallbackCopy = function () {
        var area = document.createElement('textarea');
        area.value = fullUrl;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        var ok = false;
        try {
          ok = document.execCommand('copy');
        } catch (_error) {
          ok = false;
        }
        document.body.removeChild(area);
        if (ok) done();
        else showLinkStatus('Não foi possível copiar o link. Selecione o endereço acima e copie manualmente.');
      };
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(fullUrl).then(done).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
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
    els.dashOrigemLead = byId('dash-origem-lead');
    els.dashOrigemInformada = byId('dash-origem-informada');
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

    els.timelineChart = byId('timeline-chart');
    els.timelineEmpty = byId('timeline-empty');
    els.timelineSubtitle = byId('timeline-subtitle');
    els.timelineTotalChip = byId('timeline-total-chip');
    els.hourChart = byId('hour-chart');
    els.hourEmpty = byId('hour-empty');
    els.hourTotalChip = byId('hour-total-chip');
    els.segmentChart = byId('segment-chart');
    els.segmentEmpty = byId('segment-empty');
    els.originLeadChart = byId('origin-lead-chart');
    els.originLeadEmpty = byId('origin-lead-empty');
    els.origemInformadaChart = byId('origem-informada-chart');
    els.origemInformadaEmpty = byId('origem-informada-empty');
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
    els.sheetOrigemLead = byId('sheet-origem-lead');
    els.sheetOrigemInformada = byId('sheet-origem-informada');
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
    els.exportXlsx = byId('export-xlsx');
    els.deleteDialog = byId('delete-dialog');
    els.deleteForm = byId('delete-form');
    els.deleteTargetName = byId('delete-target-name');
    els.deleteTargetEmail = byId('delete-target-email');
    els.deleteError = byId('delete-error');
    els.deleteCancel = byId('delete-cancel');
    els.deleteConfirm = byId('delete-confirm');
    els.deleteConfirmLabel = byId('delete-confirm-label');

    els.eventDateForm = byId('event-date-form');
    els.eventDateInput = byId('event-date-input');
    els.eventTimeInput = byId('event-time-input');
    els.eventDateError = byId('event-date-error');
    els.eventDateSave = byId('event-date-save');
    els.eventDateSaveLabel = byId('event-date-save-label');
    els.eventDateDialog = byId('event-date-dialog');
    els.eventDateConfirmForm = byId('event-date-confirm-form');
    els.eventDateOld = byId('event-date-old');
    els.eventDateNew = byId('event-date-new');
    els.eventDateDialogError = byId('event-date-dialog-error');
    els.eventDateCancel = byId('event-date-cancel');
    els.eventDateConfirm = byId('event-date-confirm');
    els.eventDateConfirmLabel = byId('event-date-confirm-label');
    els.toastRegion = byId('toast-region');
  }

  function init() {
    cacheElements();
    initTabs();
    bindDashFilters();
    bindSheetFilters();
    els.exportCsv.addEventListener('click', exportCsv);
    els.exportXlsx.addEventListener('click', exportXlsx);
    els.refreshBtn.addEventListener('click', refreshData);
    bindDeleteDialog();
    initEventDate();
    initFormLink();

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
