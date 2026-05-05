/**
 * warning.js — логика страницы предупреждения.
 * Получает параметры из URL: ?url=...&match=...&court=...
 */

(function () {
  const params = new URLSearchParams(window.location.search);
  const originalUrl = params.get('url') || '';
  const match       = params.get('match') || '';
  const court       = params.get('court') || 'Решение не указано';

  // Показать оригинальный URL
  const urlEl = document.getElementById('blocked-url');
  if (urlEl) {
    urlEl.textContent = originalUrl || match;
  }

  // Показать решение суда
  const courtEl = document.getElementById('court-text');
  if (courtEl) {
    courtEl.textContent = court;
  }

  // Кнопка «Назад»
  document.getElementById('btn-back').addEventListener('click', () => {
    if (history.length > 1) {
      history.back();
    } else {
      // Нет истории (пользователь открыл URL напрямую) — открываем новую вкладку
      chrome.tabs.update({ url: 'chrome://newtab/' });
    }
  });

  // Кнопка «Всё равно перейти»
  document.getElementById('btn-proceed').addEventListener('click', () => {
    if (!originalUrl) return;
    const confirmed = window.confirm(
      'Вы собираетесь перейти на ресурс, внесённый в Республиканский список ' +
      'экстремистских материалов Беларуси.\n\nПродолжить?'
    );
    if (confirmed) {
      // Временно отключаем перехват для этой вкладки через сообщение background
      chrome.runtime.sendMessage({ type: 'BYPASS_ONCE', url: originalUrl }, () => {
        window.location.href = originalUrl;
      });
    }
  });
})();
