/* =========================================================
   Webinar AGR — interações da landing page
   - Contagem regressiva para a data configurada do evento (America/Sao_Paulo)
   - Validação e envio do formulário de inscrição
   - Modal da Política de Privacidade e rolagem da chamada final
   - Movimento: barra de progresso, revelações ao rolar e pulso dos segundos
   ========================================================= */

(function () {
  'use strict';

  var CONFIG = {
    // Supabase público: a chave publishable pode ficar no front-end; a gravação
    // acontece pela Edge Function "inscricoes", que valida e usa a chave secreta
    // somente no servidor.
    supabaseUrl: 'https://yudokjlfsgodovcmxexo.supabase.co',
    supabasePublishableKey: 'sb_publishable_eCVGiltHlmG7ohOxeKwHLg_fnPvNXgj',
    functionName: 'inscricoes',
    // Opcional: URL completa do endpoint (ou atributo data-endpoint no <form>)
    // para testes locais. Quando vazio, usa a Edge Function acima.
    endpoint: '',
    minFillMs: 2500,
    requestTimeoutMs: 20000,
    evento: 'webinar-myfly-2026-12-25',
    eventStart: '2027-01-06T17:00:00-03:00'
  };

  var setCountdownTarget = null;

  var SEGMENTOS = ['Varejo', 'Contabilidade', 'Comércio', 'Outro'];
  var ORIGENS_INFORMADAS = [
    'Instagram',
    'WhatsApp',
    'Indicação de alguém',
    'Google',
    'LinkedIn',
    'Facebook',
    'YouTube',
    'Outro'
  ];
  var FIELD_NAMES = ['nome', 'email', 'empresa', 'segmento', 'cargo', 'whatsapp', 'origemInformada', 'consentimento'];
  var MSG_SPAM = 'Não foi possível enviar sua inscrição. Recarregue a página e tente novamente.';
  var MSG_GENERIC_ERROR = 'Não foi possível enviar sua inscrição. Verifique sua conexão e tente novamente.';
  var ORIGEM_LEAD_MAX = 80;
  var ORIGEM_LEAD_STORAGE_KEY = 'myfly_origem_lead';
  // Links curtos servidos pela Vercel (rewrites em vercel.json): o caminho
  // amigável é lido aqui e vira a origem automática do lead.
  var ORIGEM_PATH_ALIASES = {
    '/w': 'whatsapp',
    '/whatsapp': 'whatsapp',
    '/zap': 'whatsapp',
    '/i': 'instagram',
    '/instagram': 'instagram',
    '/in': 'linkedin',
    '/l': 'linkedin',
    '/linkedin': 'linkedin',
    '/f': 'facebook',
    '/facebook': 'facebook',
    '/y': 'youtube',
    '/youtube': 'youtube',
    '/g': 'google',
    '/google': 'google',
    '/r': 'indicacao',
    '/indicacao': 'indicacao',
    '/p': 'painel',
    '/painel': 'painel'
  };
  var ORIGEM_QUERY_KEYS = ['origem', 'utm_source', 'ref', 'source'];
  var ORIGEM_HOST_LABELS = {
    'instagram.com': 'Instagram',
    'l.instagram.com': 'Instagram',
    'facebook.com': 'Facebook',
    'l.facebook.com': 'Facebook',
    'm.facebook.com': 'Facebook',
    'whatsapp.com': 'WhatsApp',
    'wa.me': 'WhatsApp',
    'linkedin.com': 'LinkedIn',
    'lnkd.in': 'LinkedIn',
    'youtube.com': 'YouTube',
    'youtu.be': 'YouTube',
    'tiktok.com': 'TikTok',
    'bing.com': 'Bing',
    'duckduckgo.com': 'DuckDuckGo'
  };

  var prefersReducedMotion = !!(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  /* ---------------------------------------------------------
     Tela de abertura
     --------------------------------------------------------- */
  function initIntro() {
    var screen = document.getElementById('intro-screen');
    if (!screen) return;

    if (prefersReducedMotion) {
      if (screen.parentNode) screen.parentNode.removeChild(screen);
      return;
    }

    var root = document.documentElement;
    var finished = false;
    var skipped = false;
    var fallbackId = null;

    root.classList.add('intro-lock');

    function onKey(event) {
      if (event.key === 'Escape') skip();
    }

    function cleanup() {
      document.removeEventListener('keydown', onKey);
      screen.removeEventListener('click', skip);
      screen.removeEventListener('animationend', onAnimationEnd);
      window.clearTimeout(fallbackId);
      root.classList.remove('intro-lock');
      if (screen.parentNode) screen.parentNode.removeChild(screen);
    }

    function finish() {
      if (finished) return;
      finished = true;
      cleanup();
    }

    function onAnimationEnd(event) {
      if (event.target === screen && event.animationName === 'introOut') {
        finish();
      }
    }

    function skip() {
      if (finished || skipped) return;
      skipped = true;
      screen.classList.add('is-leaving');
      window.setTimeout(finish, 340);
    }

    screen.addEventListener('click', skip);
    screen.addEventListener('animationend', onAnimationEnd);
    document.addEventListener('keydown', onKey);
    fallbackId = window.setTimeout(finish, 2200);
  }

  /* ---------------------------------------------------------
     Contagem regressiva
     --------------------------------------------------------- */
  function initCountdown() {
    var root = document.getElementById('countdown');
    if (!root) return;

    var grid = document.getElementById('countdown-grid');
    var title = document.getElementById('countdown-title');
    var ended = document.getElementById('countdown-ended');
    var els = {
      days: document.getElementById('cd-days'),
      hours: document.getElementById('cd-hours'),
      minutes: document.getElementById('cd-minutes'),
      seconds: document.getElementById('cd-seconds')
    };
    var target = new Date(CONFIG.eventStart).getTime();
    var timerId = null;
    var previousSeconds = null;

    function pad(value) {
      return String(value).padStart(2, '0');
    }

    function showEnded() {
      if (grid) grid.hidden = true;
      if (title) title.hidden = true;
      if (ended) ended.hidden = false;
      root.setAttribute('aria-label', 'O Webinar AGR já começou.');
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    }

    function render() {
      var diff = target - Date.now();
      if (!Number.isFinite(target) || diff <= 0) {
        showEnded();
        return;
      }

      var totalSeconds = Math.floor(diff / 1000);
      var days = Math.floor(totalSeconds / 86400);
      var hours = Math.floor((totalSeconds % 86400) / 3600);
      var minutes = Math.floor((totalSeconds % 3600) / 60);
      var seconds = totalSeconds % 60;

      if (els.days) els.days.textContent = pad(days);
      if (els.hours) els.hours.textContent = pad(hours);
      if (els.minutes) els.minutes.textContent = pad(minutes);
      if (els.seconds) {
        els.seconds.textContent = pad(seconds);
        if (
          previousSeconds !== null &&
          previousSeconds !== seconds &&
          !prefersReducedMotion &&
          typeof els.seconds.animate === 'function'
        ) {
          els.seconds.animate(
            [
              { transform: 'scale(1)' },
              { transform: 'scale(1.16)' },
              { transform: 'scale(1)' }
            ],
            { duration: 360, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' }
          );
        }
        previousSeconds = seconds;
      }
    }

    setCountdownTarget = function (next) {
      var parsed = typeof next === 'number' ? next : new Date(next).getTime();
      if (!Number.isFinite(parsed)) {
        showEnded();
        return;
      }
      target = parsed;
      previousSeconds = null;
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
      if (grid) grid.hidden = false;
      if (title) title.hidden = false;
      if (ended) ended.hidden = true;
      root.setAttribute('aria-label', 'Contagem regressiva para o início do webinar');
      render();
      if (timerId === null && target > Date.now()) {
        timerId = window.setInterval(render, 1000);
      }
    };

    setCountdownTarget(target);
  }

  /* ---------------------------------------------------------
     Data do evento (configuração compartilhada no Supabase)
     --------------------------------------------------------- */
  function applyEventoConfig(input) {
    var modulo = window.AGREvento;
    if (!modulo || typeof modulo.normalizeEvento !== 'function') return false;
    var evento = modulo.normalizeEvento(input);
    if (!evento) return false;
    modulo.applyEvento(document, evento);
    var inicioIso = modulo.getInicioIso(evento);
    if (inicioIso && typeof setCountdownTarget === 'function') {
      setCountdownTarget(inicioIso);
    }
    return true;
  }

  function loadEventoConfig() {
    var modulo = window.AGREvento;
    if (!modulo || typeof modulo.applyEvento !== 'function') return;
    modulo.applyEvento(document, modulo.DEFAULT_EVENTO);

    if (typeof fetch !== 'function') return;
    var base = String(CONFIG.supabaseUrl || '').trim().replace(/\/+$/, '');
    var eventoSlug = String(CONFIG.evento || '').trim();
    if (!base || !eventoSlug) return;

    var url =
      base +
      '/rest/v1/evento_config?evento=eq.' +
      encodeURIComponent(eventoSlug) +
      '&select=evento,data,hora&limit=1';
    var headers = { 'Accept': 'application/json' };
    if (CONFIG.supabasePublishableKey) {
      headers.apikey = String(CONFIG.supabasePublishableKey);
    }

    var controller = null;
    var timeoutId = null;
    if (typeof AbortController === 'function') {
      controller = new AbortController();
      timeoutId = window.setTimeout(function () {
        controller.abort();
      }, 8000);
    }

    fetch(url, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      headers: headers,
      signal: controller ? controller.signal : undefined
    })
      .then(function (response) {
        if (!response.ok) throw new Error('http');
        return response.json();
      })
      .then(function (rows) {
        if (!Array.isArray(rows) || !rows.length) return;
        var evento = modulo.normalizeEvento(rows[0]);
        if (evento) applyEventoConfig(evento);
      })
      .catch(function () {
        // mantém a data padrão exibida na página
      })
      .finally(function () {
        if (timeoutId !== null) window.clearTimeout(timeoutId);
      });
  }

  /* ---------------------------------------------------------
     Formulário de inscrição
     --------------------------------------------------------- */
  function makeId() {
    var bytes;
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    bytes = new Uint8Array(16);
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      window.crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    // UUID v4 também no navegador sem randomUUID.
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

  function maskWhatsapp(raw) {
    var digits = String(raw || '').replace(/\D/g, '');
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

  function cleanOrigemLead(value) {
    return String(value || '')
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, ORIGEM_LEAD_MAX);
  }

  function origemFromQuery() {
    var search = '';
    try {
      search = window.location.search || '';
    } catch (_error) {
      search = '';
    }
    if (!search) return '';
    var params = new URLSearchParams(search);
    for (var i = 0; i < ORIGEM_QUERY_KEYS.length; i++) {
      var value = cleanOrigemLead(params.get(ORIGEM_QUERY_KEYS[i]));
      if (value) return value;
    }
    return '';
  }

  function origemFromPath() {
    var pathname = '';
    try {
      pathname = String(window.location.pathname || '').toLowerCase();
    } catch (_error) {
      pathname = '';
    }
    if (!pathname) return '';
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
    if (Object.prototype.hasOwnProperty.call(ORIGEM_PATH_ALIASES, pathname)) {
      return ORIGEM_PATH_ALIASES[pathname];
    }
    return '';
  }

  // Remove os parâmetros de rastreamento da barra de endereço depois de
  // capturá-los, sem perder outros parâmetros nem o caminho curto (/w etc.).
  function cleanTrackingUrl() {
    try {
      if (!window.history || typeof window.history.replaceState !== 'function') return;
      var url = new URL(window.location.href);
      var changed = false;
      for (var i = 0; i < ORIGEM_QUERY_KEYS.length; i++) {
        if (url.searchParams.has(ORIGEM_QUERY_KEYS[i])) {
          url.searchParams.delete(ORIGEM_QUERY_KEYS[i]);
          changed = true;
        }
      }
      if (changed) {
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } catch (_error) {
      // histórico indisponível: mantém a URL original
    }
  }

  function origemFromReferrer() {
    var referrer = '';
    try {
      referrer = document.referrer || '';
    } catch (_error) {
      referrer = '';
    }
    if (!referrer) return '';
    try {
      var url = new URL(referrer);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
      if (url.origin === window.location.origin) return '';
      var host = url.hostname.toLowerCase().replace(/^www\./, '');
      if (host === 'google.com' || host === 'google.com.br' || /^google\./.test(host)) return 'Google';
      if (Object.prototype.hasOwnProperty.call(ORIGEM_HOST_LABELS, host)) return ORIGEM_HOST_LABELS[host];
      return cleanOrigemLead(host);
    } catch (_error) {
      return '';
    }
  }

  function resolveOrigemLead() {
    var stored = '';
    try {
      stored = cleanOrigemLead(window.sessionStorage.getItem(ORIGEM_LEAD_STORAGE_KEY));
    } catch (_error) {
      stored = '';
    }
    var value = origemFromQuery() || origemFromPath() || origemFromReferrer() || stored || 'Direto';
    try {
      window.sessionStorage.setItem(ORIGEM_LEAD_STORAGE_KEY, value);
    } catch (_error) {
      // sessionStorage indisponível: segue apenas com o valor resolvido
    }
    cleanTrackingUrl();
    return value;
  }

  function initForm() {
    var form = document.getElementById('inscricao-form');
    if (!form) return;

    var submitBtn = document.getElementById('submit-btn');
    var btnLabel = submitBtn ? submitBtn.querySelector('.btn-label') : null;
    var statusBox = document.getElementById('form-status');
    var successPanel = document.getElementById('success-panel');
    var successGreeting = document.getElementById('success-greeting');
    var successEmail = document.getElementById('success-email');

    var fields = {
      nome: form.elements.namedItem('nome'),
      email: form.elements.namedItem('email'),
      empresa: form.elements.namedItem('empresa'),
      segmento: form.elements.namedItem('segmento'),
      cargo: form.elements.namedItem('cargo'),
      whatsapp: form.elements.namedItem('whatsapp'),
      origemInformada: form.elements.namedItem('origemInformada'),
      origemInformadaDetalhe: form.elements.namedItem('origemInformadaDetalhe'),
      consentimento: form.elements.namedItem('consentimento'),
      website: form.elements.namedItem('website')
    };

    if (!fields.nome || !fields.email || !submitBtn || !statusBox || !successPanel) return;

    if (!statusBox.hasAttribute('tabindex')) statusBox.setAttribute('tabindex', '-1');

    var startedAt = Date.now();
    var isSubmitting = false;
    var submissionId = makeId();
    var origemLead = resolveOrigemLead();

    var validators = {
      nome: function (value) {
        var v = String(value || '').replace(/\s+/g, ' ').trim();
        if (!v) return 'Informe seu nome.';
        if (v.length < 2) return 'Informe seu nome completo.';
        return '';
      },
      email: function (value) {
        var v = String(value || '').trim();
        if (!v) return 'Informe seu e-mail.';
        if (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
          return 'Digite um e-mail válido, como nome@empresa.com.br.';
        }
        return '';
      },
      empresa: function (value) {
        var v = String(value || '').trim();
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
        var v = String(value || '').trim();
        if (v.length < 2) return 'Informe seu cargo.';
        return '';
      },
      whatsapp: function (value) {
        var v = String(value || '').trim();
        if (!v) return '';
        var digits = v.replace(/\D/g, '');
        var ddd = Number(digits.slice(0, 2));
        if ((digits.length !== 10 && digits.length !== 11) || ddd < 11 || ddd > 99) {
          return 'Digite um WhatsApp válido com DDD, por exemplo (11) 91234-5678.';
        }
        return '';
      },
      origemInformada: function (value) {
        if (ORIGENS_INFORMADAS.indexOf(String(value || '')) === -1) {
          return 'Selecione como você ficou sabendo do webinar.';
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
      return document.getElementById('erro-' + name);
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
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
          block: 'center'
        });
      }
    }

    function setSubmitting(state) {
      isSubmitting = state;
      submitBtn.disabled = state;
      submitBtn.classList.toggle('is-loading', state);
      form.setAttribute('aria-busy', state ? 'true' : 'false');
      if (btnLabel) btnLabel.textContent = state ? 'Enviando inscrição...' : 'Quero minha vaga';
    }

    function showSuccess(nome, emailInfo) {
      form.hidden = true;
      var card = document.getElementById('inscricao');
      if (card) card.classList.add('is-success');
      var cleanName = String(nome || '').replace(/\s+/g, ' ').trim();
      var firstName = cleanName ? cleanName.split(' ')[0] : '';
      if (successGreeting) {
        successGreeting.textContent = firstName
          ? 'Tudo certo, ' + firstName + '! Sua vaga no Webinar AGR está garantida.'
          : 'Sua vaga no Webinar AGR está garantida.';
      }
      if (successEmail) {
        var confirmedEmail = emailInfo && emailInfo.enviado && typeof emailInfo.email === 'string'
          ? emailInfo.email.trim()
          : '';
        if (confirmedEmail) {
          successEmail.textContent = 'Enviamos um e-mail de confirmação para ' + confirmedEmail + '.';
          successEmail.hidden = false;
        } else {
          successEmail.textContent = '';
          successEmail.hidden = true;
        }
      }
      successPanel.hidden = false;
      successPanel.focus({ preventScroll: true });
      successPanel.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center'
      });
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

      var message = (data && typeof data.message === 'string' && data.message.trim())
        ? data.message.trim()
        : 'Não foi possível registrar sua inscrição agora. Tente novamente em instantes.';
      showFormStatus(message, true);
    }

    function resolveEndpoint() {
      var override = String(form.getAttribute('data-endpoint') || '').trim();
      if (override) return override;
      if (CONFIG.endpoint) return String(CONFIG.endpoint).trim();
      var base = String(CONFIG.supabaseUrl || '').replace(/\/+$/, '');
      var fn = String(CONFIG.functionName || '').replace(/^\/+/, '');
      return base && fn ? base + '/functions/v1/' + fn : '';
    }

    function sendRegistration(endpoint, payload) {
      var controller = new AbortController();
      var timeoutId = window.setTimeout(function () {
        controller.abort();
      }, CONFIG.requestTimeoutMs);

      // text/plain evita preflight desnecessário; o corpo continua sendo JSON.
      var headers = { 'Content-Type': 'text/plain;charset=utf-8' };
      if (CONFIG.supabasePublishableKey) {
        headers.apikey = CONFIG.supabasePublishableKey;
      }

      return fetch(endpoint, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        cache: 'no-store',
        headers: headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      }).then(function (response) {
        return response.text().then(function (text) {
          var data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch (parseError) {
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
      }).finally(function () {
        window.clearTimeout(timeoutId);
      });
    }

    /* Detalhe de "Outro" na origem informada */
    var origemDetalheField = wrapperFor('origemInformadaDetalhe');

    function syncOrigemInformadaDetalhe() {
      if (!origemDetalheField || !fields.origemInformada) return;
      var isOutro = fields.origemInformada.value === 'Outro';
      origemDetalheField.hidden = !isOutro;
      if (!isOutro && fields.origemInformadaDetalhe) {
        fields.origemInformadaDetalhe.value = '';
      }
    }

    if (fields.origemInformada) {
      fields.origemInformada.addEventListener('change', syncOrigemInformadaDetalhe);
    }
    syncOrigemInformadaDetalhe();

    /* Máscara do WhatsApp */
    if (fields.whatsapp) {
      fields.whatsapp.addEventListener('input', function () {
        var masked = maskWhatsapp(fields.whatsapp.value);
        if (fields.whatsapp.value !== masked) {
          fields.whatsapp.value = masked;
        }
        var wrapper = wrapperFor('whatsapp');
        if (wrapper && wrapper.classList.contains('has-error')) {
          validateField('whatsapp');
        }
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
          if (wrapper && wrapper.classList.contains('has-error')) {
            validateField(name);
          }
        });
      }
    });

    /* Envio */
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (isSubmitting) return;

      clearFormStatus();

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
      if (elapsedMs < CONFIG.minFillMs) {
        showFormStatus('Aguarde um instante e tente novamente.', true);
        return;
      }

      var endpoint = resolveEndpoint();
      if (!endpoint) {
        showFormStatus('As inscrições ainda não estão disponíveis. Tente novamente mais tarde.', true);
        if (window.console && console.warn) {
          console.warn('Webinar AGR: configure supabaseUrl, supabasePublishableKey e functionName em script.js.');
        }
        return;
      }

      var origemSelecionada = String(fields.origemInformada ? fields.origemInformada.value : '');
      var origemDetalhe = cleanOrigemLead(
        fields.origemInformadaDetalhe ? fields.origemInformadaDetalhe.value : ''
      );
      var origemInformada = origemSelecionada;
      if (origemSelecionada === 'Outro' && origemDetalhe) {
        origemInformada = 'Outro: ' + origemDetalhe;
      }
      origemInformada = cleanOrigemLead(origemInformada);

      var payload = {
        nome: String(fields.nome.value || '').replace(/\s+/g, ' ').trim(),
        email: String(fields.email.value || '').trim().toLowerCase(),
        empresa: String(fields.empresa.value || '').trim(),
        segmento: String(fields.segmento.value || ''),
        cargo: String(fields.cargo.value || '').trim(),
        whatsapp: fields.whatsapp ? String(fields.whatsapp.value || '').trim() : '',
        origemInformada: origemInformada,
        consentimento: !!(fields.consentimento && fields.consentimento.checked),
        website: fields.website ? fields.website.value : '',
        origemLead: origemLead,
        elapsedMs: elapsedMs,
        submissionId: submissionId
      };

      setSubmitting(true);

      sendRegistration(endpoint, payload).then(function (result) {
        var confirmed = !!(
          result &&
          result.ok === true &&
          typeof result.id === 'string' &&
          result.id.trim() !== ''
        );

        if (confirmed) {
          showSuccess(payload.nome, {
            email: payload.email,
            enviado: result.emailEnviado === true
          });
        } else {
          handleServerError(result);
        }
      }).catch(function (error) {
        if (error && error.name === 'AbortError') {
          showFormStatus('O envio demorou mais que o esperado. Verifique sua conexão e tente novamente.', true);
        } else {
          showFormStatus(MSG_GENERIC_ERROR, true);
        }
      }).finally(function () {
        setSubmitting(false);
      });
    });
  }

  /* ---------------------------------------------------------
     Modal da Política de Privacidade
     --------------------------------------------------------- */
  function initPrivacyDialog() {
    var dialog = document.getElementById('privacy-dialog');
    if (!dialog) return;

    var lastTrigger = null;

    function restoreFocus() {
      if (lastTrigger && typeof lastTrigger.focus === 'function') {
        lastTrigger.focus();
      }
    }

    function openDialog(trigger) {
      lastTrigger = trigger || null;
      if (typeof dialog.showModal === 'function') {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }

    function closeDialog() {
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
        restoreFocus();
      }
    }

    document.querySelectorAll('[data-open-privacy]').forEach(function (trigger) {
      trigger.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        openDialog(trigger);
      });
    });

    dialog.querySelectorAll('[data-close-privacy]').forEach(function (button) {
      button.addEventListener('click', closeDialog);
    });

    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) closeDialog();
    });

    dialog.addEventListener('close', restoreFocus);
  }

  /* ---------------------------------------------------------
     Chamada final -> rola até o formulário
     --------------------------------------------------------- */
  function initScrollToForm() {
    var triggers = document.querySelectorAll('[data-scroll-to-form]');
    if (!triggers.length) return;

    triggers.forEach(function (trigger) {
      trigger.addEventListener('click', function (event) {
        event.preventDefault();
        var card = document.getElementById('inscricao');
        if (!card) return;

        card.scrollIntoView({
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
          block: 'start'
        });

        window.setTimeout(function () {
          var form = document.getElementById('inscricao-form');
          var successPanel = document.getElementById('success-panel');
          if (form && !form.hidden) {
            var nome = document.getElementById('nome');
            if (nome) nome.focus({ preventScroll: true });
          } else if (successPanel && !successPanel.hidden) {
            successPanel.focus({ preventScroll: true });
          }
        }, prefersReducedMotion ? 0 : 450);
      });
    });
  }

  /* ---------------------------------------------------------
     Movimento: barra de progresso e revelação ao rolar
     --------------------------------------------------------- */
  function initScrollProgress() {
    var bar = document.getElementById('scroll-progress-bar');
    if (!bar) return;

    var ticking = false;

    function update() {
      ticking = false;
      var doc = document.documentElement;
      var max = doc.scrollHeight - window.innerHeight;
      var progress = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      bar.style.transform = 'scaleX(' + progress.toFixed(4) + ')';
    }

    function requestUpdate() {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(update);
    }

    window.addEventListener('scroll', requestUpdate, { passive: true });
    window.addEventListener('resize', requestUpdate);
    update();
  }

  function initReveal() {
    var items = Array.prototype.slice.call(document.querySelectorAll('[data-reveal]'));
    if (!items.length) return;

    if (
      prefersReducedMotion ||
      typeof IntersectionObserver !== 'function' ||
      !Element.prototype.animate
    ) {
      return;
    }

    // Agrupa itens irmãos para aplicar um pequeno escalonamento na entrada.
    var groups = new Map();
    items.forEach(function (el) {
      var parent = el.parentElement || document.body;
      var siblings = groups.get(parent);
      if (!siblings) {
        siblings = [];
        groups.set(parent, siblings);
      }
      siblings.push(el);
    });

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var el = entry.target;
        observer.unobserve(el);
        var siblings = groups.get(el.parentElement || document.body) || [el];
        var index = Math.max(0, siblings.indexOf(el));
        var delay = Math.min(index, 4) * 70;

        el.style.willChange = 'opacity, transform';
        var anim = el.animate(
          [
            { opacity: 0, transform: 'translate3d(0, 16px, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' }
          ],
          {
            duration: 480,
            delay: delay,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
            fill: 'both'
          }
        );
        function clearWillChange() {
          el.style.willChange = '';
          el.style.opacity = '';
          el.style.transform = '';
        }
        if (anim && typeof anim.finished === 'object' && anim.finished && typeof anim.finished.then === 'function') {
          anim.finished.then(clearWillChange, clearWillChange);
        } else {
          window.setTimeout(clearWillChange, 480 + delay + 60);
        }
      });
    }, {
      threshold: 0.1,
      rootMargin: '0px 0px -2% 0px'
    });

    items.forEach(function (el) {
      observer.observe(el);
    });
  }

  function init() {
    initIntro();
    initCountdown();
    loadEventoConfig();
    initForm();
    initPrivacyDialog();
    initScrollToForm();
    initScrollProgress();
    initReveal();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
