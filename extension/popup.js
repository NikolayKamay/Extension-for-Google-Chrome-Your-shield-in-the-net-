/**
 * popup.js — логика попапа расширения «#КиберПраво - Твой щит в сети».
 */

(async function () {
  const toggleEl   = document.getElementById('toggle');
  const statusSub  = document.getElementById('status-sub');
  const statsBlock = document.getElementById('stats-block');
  const footerDate = document.getElementById('footer-date');

  // Запрашиваем статус у service worker
  let status = null;
  try {
    status = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
  } catch (e) {
    console.warn('Service worker не отвечает:', e);
  }

  // Переключатель включения/отключения
  if (status) {
    toggleEl.checked = status.enabled;
    updateStatusLabel(status.enabled);
  }

  toggleEl.addEventListener('change', async () => {
    const val = toggleEl.checked;
    updateStatusLabel(val);
    await chrome.runtime.sendMessage({ type: 'SET_ENABLED', value: val });
  });

  function updateStatusLabel(on) {
    statusSub.textContent = on ? 'Проверка активна' : 'Защита отключена';
    statusSub.style.color = on ? '#388e3c' : '#b71c1c';
  }

  // Статистика
  if (status && status.stats) {
    const s = status.stats;
    statsBlock.innerHTML = `
      <div class="stat-row">
        <span class="stat-label">Всего записей</span>
        <span class="stat-value">${s.total.toLocaleString('ru-RU')}</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">Заблокированных доменов</span>
        <span class="stat-value">${s.domains.toLocaleString('ru-RU')}</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">Страниц и профилей</span>
        <span class="stat-value">${s.paths.toLocaleString('ru-RU')}</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">Telegram-каналов (по ID)</span>
        <span class="stat-value">${s.telegram_ids.toLocaleString('ru-RU')}</span>
      </div>
    `;
  } else {
    statsBlock.innerHTML = '<div class="loading">Данные недоступны</div>';
  }

  // Дата генерации базы
  if (status && status.generated_at) {
    try {
      const dt = new Date(status.generated_at);
      const formatted = dt.toLocaleDateString('ru-RU', {
        day: 'numeric', month: 'long', year: 'numeric'
      });
      footerDate.textContent = `База обновлена: ${formatted}`;
    } catch {
      footerDate.textContent = `База обновлена: ${status.generated_at}`;
    }
  }
})();
