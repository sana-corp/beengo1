/* Beengo Study — формат номера телефона в формах.
   Цифры сами разбиваются пробелами по формату страны (для +7: 777 777 77 77), лишние цифры не вводятся.
   Страна берётся из поля кода рядом (assets/phone-country.js). Если вставили номер с кодом страны
   (+7 701…, 8 701…), код убирается. Для стран без своего формата — группы по 3 цифры, до 12 цифр. */
(() => {
  // группы цифр и пример номера; min — сколько цифр нужно, чтобы номер считался полным
  const F = {
    KZ: [[3, 3, 2, 2], '777 777 77 77'], RU: [[3, 3, 2, 2], '777 777 77 77'],
    UZ: [[2, 3, 2, 2], '90 123 45 67'], KG: [[3, 3, 3], '700 123 456'], BY: [[2, 3, 2, 2], '29 123 45 67'],
    AZ: [[2, 3, 2, 2], '50 123 45 67'], TJ: [[2, 3, 2, 2], '93 123 45 67'], TM: [[2, 2, 2, 2], '65 12 34 56'],
    AM: [[2, 3, 3], '77 123 456'], GE: [[3, 3, 3], '555 123 456'], MD: [[2, 3, 3], '69 123 456'],
    UA: [[2, 3, 2, 2], '50 123 45 67'], CN: [[3, 4, 4], '131 2345 6789'],
  };
  const DEF = [[3, 3, 3, 3], '123 456 789'];
  const fmt = (d, g) => { const out = []; let i = 0; for (const n of g) { if (i >= d.length) break; out.push(d.slice(i, i + n)); i += n; } return out.join(' '); };
  function setup(input, sel) {
    const conf = () => {
      const o = sel.selectedOptions[0], iso = (o && o.dataset.iso) || '';
      const [g, ex] = F[iso] || DEF, max = g.reduce((a, b) => a + b, 0);
      return { g, ex, max, min: F[iso] ? max : 6, code: (sel.value || '').replace(/\D/g, ''), iso };
    };
    const apply = (keepCaret, delBack, bulk) => {
      const c = conf();
      const raw = input.value, caret = input.selectionStart == null ? raw.length : input.selectionStart;
      let before = raw.slice(0, caret).replace(/\D/g, '').length;
      let d = raw.replace(/\D/g, '');
      // стёрли пробел — стираем цифру перед ним
      if (delBack && d === input.dataset.d && before > 0) { d = d.slice(0, before - 1) + d.slice(before); before--; }
      // вставили (не набрали по цифре) номер вместе с кодом страны или с 8 в начале; лишняя набранная цифра просто не встаёт
      if (bulk && d.length > c.max) {
        if (c.code && d.startsWith(c.code) && d.length - c.code.length <= c.max) { before = Math.max(0, before - c.code.length); d = d.slice(c.code.length); }
        else if ((c.iso === 'RU' || c.iso === 'KZ') && d[0] === '8' && d.length === c.max + 1) { before = Math.max(0, before - 1); d = d.slice(1); }
      }
      d = d.slice(0, c.max); before = Math.min(before, d.length);
      const v = fmt(d, c.g);
      input.value = v; input.dataset.d = d;
      input.placeholder = c.ex;
      input.dataset.min = String(c.min);
      if (keepCaret && document.activeElement === input) {
        let pos = 0, n = 0; while (pos < v.length && n < before) { if (/\d/.test(v[pos])) n++; pos++; }
        input.setSelectionRange(pos, pos);
      }
    };
    input.addEventListener('input', e => apply(true, e.inputType === 'deleteContentBackward', !e.inputType || /Paste|Drop|Replacement/.test(e.inputType) || (e.data || '').length > 1));
    sel.addEventListener('change', () => apply(false));
    apply(false, false, true);
  }
  document.querySelectorAll('input[type=tel]').forEach(input => {
    const box = input.closest('.tel-row, .field, form');
    const sel = box && box.querySelector('select.tel-code, #dlCode');
    if (sel) setup(input, sel);
  });
  // номер полный? (для проверки перед отправкой формы)
  window.beengoPhoneOk = input => input.value.replace(/\D/g, '').length >= (+input.dataset.min || 6);
})();
