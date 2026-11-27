/* Beengo Study — счётчики посещений.
   Номера счётчиков вводятся в админке: «Редактор сайта» → «Настройки» (Яндекс Метрика, Google Analytics).
   Если номера не указаны, ничего не подключается. В редакторе и предпросмотре админки визиты не считаются. */
(() => {
  if (/[?&](edit|preview)=1/.test(location.search)) return;
  const S = (window.BEENGO_TEXTS && window.BEENGO_TEXTS.settings) || {};
  const ymId = /^\d{5,12}$/.test(S.metrika || '') ? +S.metrika : 0;
  const gaId = /^G-[A-Z0-9]{4,15}$/.test(S.ga || '') ? S.ga : '';
  if (ymId) {
    (function (m, e, t, r, i, k, a) {
      m[i] = m[i] || function () { (m[i].a = m[i].a || []).push(arguments); }; m[i].l = 1 * new Date();
      k = e.createElement(t); a = e.getElementsByTagName(t)[0]; k.async = 1; k.src = r; a.parentNode.insertBefore(k, a);
    })(window, document, 'script', 'https://mc.yandex.ru/metrika/tag.js', 'ym');
    window.ym(ymId, 'init', { clickmap: true, trackLinks: true, accurateTrackBounce: true, webvisor: true });
  }
  if (gaId) {
    const s = document.createElement('script'); s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + gaId;
    document.head.appendChild(s);
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date()); window.gtag('config', gaId);
  }
  // цель «заявка отправлена» — видна в отчётах Метрики (цель lead) и Google Analytics (generate_lead)
  window.beengoGoal = name => {
    if (ymId && window.ym) window.ym(ymId, 'reachGoal', name);
    if (gaId && window.gtag) window.gtag('event', name === 'lead' ? 'generate_lead' : name);
  };
})();
