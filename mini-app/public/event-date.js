/* =========================================================
   Webinar AGR — data do evento
   - Guarda a data/hora padrão e valida a configuração salva no Supabase.
   - Formata apenas os trechos marcados com [data-evento] (ou
     [data-evento-tpl]) na página pública e no painel, sem recriar
     o restante do conteúdo.
   ========================================================= */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AGREvento = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_EVENTO = Object.freeze({
    data: '2027-01-06',
    hora: '17:00'
  });
  var MIN_YEAR = 2000;
  var MAX_YEAR = 2100;
  var DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
  var TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
  var DIAS_SEMANA = [
    'Domingo',
    'Segunda-feira',
    'Terça-feira',
    'Quarta-feira',
    'Quinta-feira',
    'Sexta-feira',
    'Sábado'
  ];
  var MESES = [
    'janeiro',
    'fevereiro',
    'março',
    'abril',
    'maio',
    'junho',
    'julho',
    'agosto',
    'setembro',
    'outubro',
    'novembro',
    'dezembro'
  ];
  var MESES_CURTOS = [
    'Jan',
    'Fev',
    'Mar',
    'Abr',
    'Mai',
    'Jun',
    'Jul',
    'Ago',
    'Set',
    'Out',
    'Nov',
    'Dez'
  ];

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function cleanText(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseDateParts(data) {
    var match = DATE_REGEX.exec(cleanText(data));
    if (!match) return null;
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    if (year < MIN_YEAR || year > MAX_YEAR) return null;
    var check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return null;
    }
    return {
      year: year,
      month: month,
      day: day,
      weekday: check.getUTCDay()
    };
  }

  function normalizeHora(value) {
    var match = TIME_REGEX.exec(cleanText(value));
    if (!match) return null;
    return match[1] + ':' + match[2];
  }

  function normalizeEvento(input) {
    if (!input || typeof input !== 'object') return null;
    var parts = parseDateParts(input.data);
    var hora = normalizeHora(input.hora);
    if (!parts || !hora) return null;
    return {
      data:
        matchDate(input.data) ||
        cleanText(input.data),
      hora: hora
    };
  }

  function matchDate(value) {
    var match = DATE_REGEX.exec(cleanText(value));
    if (!match) return null;
    return match[1] + '-' + match[2] + '-' + match[3];
  }

  function formatHora(hora) {
    var hours = Number(hora.slice(0, 2));
    var minutes = hora.slice(3, 5);
    return minutes === '00' ? hours + 'h' : hours + 'h' + minutes;
  }

  function formatEvento(input, formato) {
    var evento = normalizeEvento(input);
    if (!evento) return null;
    var parts = parseDateParts(evento.data);
    var dataCurta = pad2(parts.day) + '/' + pad2(parts.month) + '/' + parts.year;
    var horaCurta = formatHora(evento.hora);

    switch (formato) {
      case 'data-curta':
        return dataCurta;
      case 'hora':
        return horaCurta;
      case 'hora-completa':
        return horaCurta + ' (horário de Brasília)';
      case 'curto':
        return dataCurta + ' às ' + horaCurta;
      case 'data-hora':
        return dataCurta + ' às ' + horaCurta + ' (horário de Brasília)';
      case 'data-hora-virgula':
        return dataCurta + ', às ' + horaCurta + ' (horário de Brasília)';
      case 'data-hora-ponto':
        return dataCurta + ' · ' + horaCurta + ' (horário de Brasília)';
      case 'data-hora-meio':
        return dataCurta + ' · ' + horaCurta + ' (horário de Brasília)';
      case 'data-longa':
        return DIAS_SEMANA[parts.weekday] + ', ' + parts.day + ' de ' + MESES[parts.month - 1] + ' de ' + parts.year;
      case 'data-longa-hora':
        return (
          DIAS_SEMANA[parts.weekday] +
          ', ' +
          parts.day +
          ' de ' +
          MESES[parts.month - 1] +
          ' de ' +
          parts.year +
          ', às ' +
          horaCurta +
          ' (horário de Brasília)'
        );
      case 'dia':
        return pad2(parts.day);
      case 'mes-curto':
        return MESES_CURTOS[parts.month - 1];
      case 'mes-longo':
        return MESES[parts.month - 1];
      case 'ano':
        return String(parts.year);
      default:
        return null;
    }
  }

  function getInicioIso(input) {
    var evento = normalizeEvento(input);
    if (!evento) return null;
    // Brasília não tem mais horário de verão: UTC-03:00 o ano todo.
    return evento.data + 'T' + evento.hora + ':00-03:00';
  }

  function renderTemplate(template, evento) {
    return String(template).replace(/\{([a-z0-9-]+)\}/gi, function (whole, token) {
      var value = formatEvento(evento, token);
      return value === null ? whole : value;
    });
  }

  function applyEvento(root, input) {
    var evento = normalizeEvento(input);
    if (!evento) return false;
    var scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    var nodes = scope.querySelectorAll('[data-evento]');
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      var formato = node.getAttribute('data-evento');
      var value = formatEvento(evento, formato);
      if (value !== null) node.textContent = value;
    }

    var templates = scope.querySelectorAll('[data-evento-tpl]');
    for (var j = 0; j < templates.length; j += 1) {
      var item = templates[j];
      var template = item.getAttribute('data-evento-tpl');
      if (!template) continue;
      var rendered = renderTemplate(template, evento);
      var attr = item.getAttribute('data-evento-attr');
      if (attr) item.setAttribute(attr, rendered);
      else item.textContent = rendered;
    }
    return true;
  }

  return {
    DEFAULT_EVENTO: DEFAULT_EVENTO,
    normalizeEvento: normalizeEvento,
    formatEvento: formatEvento,
    getInicioIso: getInicioIso,
    applyEvento: applyEvento
  };
});
