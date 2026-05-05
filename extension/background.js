/**
 * background.js — Service Worker для расширения «#КиберПраво - Твой щит в сети»
 *
 * Перехватывает навигацию и проверяет URL по трём категориям из blocked.json:
 *   blocked_domains  — весь домен заблокирован
 *   blocked_paths    — конкретная страница/профиль
 *   telegram_ids     — числовой ID Telegram-канала (для web.telegram.org)
 */

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

let db = null;          // { blocked_domains, blocked_paths, telegram_ids, stats, generated_at }
let enabled = true;     // расширение можно отключить через попап
const bypassSet = new Set(); // URL, которые пользователь разрешил открыть один раз

// Promise загрузки БД — позволяет handleNavigation дождаться данных
// даже если service worker только что проснулся после приостановки Chrome
let dbReady = null;

// ---------------------------------------------------------------------------
// Загрузка данных
// ---------------------------------------------------------------------------

async function loadDatabase() {
  try {
    const url = chrome.runtime.getURL('data/blocked.json');
    const resp = await fetch(url);
    db = await resp.json();

    // Строим быстрые структуры поиска:
    // Map для точных совпадений O(1) — покрывает ~99% случаев
    db._domainsMap = new Map(Object.entries(db.blocked_domains));
    db._pathsMap   = new Map(Object.entries(db.blocked_paths));
    db._tgMap      = new Map(Object.entries(db.telegram_ids));

    // Отсортированный массив ключей нужен только для prefix-матчинга
    // (например, vk.com/club123/wall — подстраница заблокированного профиля)
    db._pathKeys = [...db._pathsMap.keys()].sort();

  } catch (e) {
    // Критическая ошибка — база не загружена, расширение не будет работать
  }
}

function ensureDb() {
  // Если загрузка ещё не запущена (service worker только проснулся) — запускаем
  if (!dbReady) dbReady = loadDatabase();
  return dbReady;
}

async function loadSettings() {
  const { shieldEnabled } = await chrome.storage.local.get({ shieldEnabled: true });
  enabled = shieldEnabled;
}

// ---------------------------------------------------------------------------
// Нормализация URL для матчинга
// ---------------------------------------------------------------------------

function normalizeForMatch(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    let host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'm.facebook.com' || host === 'mbasic.facebook.com') {
      host = 'facebook.com';
    }
    // Путь тоже приводим к нижнему регистру — в blocked.json все ключи строчные
    let path = parsed.pathname.toLowerCase().replace(/\/+$/, '');
    let query = '';
    // Facebook: ролик /watch?v=... или profile.php?id=...
    if (host === 'facebook.com') {
      if (path.startsWith('/watch') && parsed.searchParams.has('v')) {
        query = '?v=' + parsed.searchParams.get('v').toLowerCase();
      } else if (parsed.searchParams.has('id')) {
        query = '?id=' + parsed.searchParams.get('id').toLowerCase();
      }
    }
    // YouTube watch?v=...
    if ((host === 'youtube.com' || host === 'm.youtube.com') && path === '/watch' && parsed.searchParams.has('v')) {
      query = '?v=' + parsed.searchParams.get('v').toLowerCase();
    }
    // Google Play details?id=...
    if (host === 'play.google.com' && path === '/store/apps/details' && parsed.searchParams.has('id')) {
      query = '?id=' + parsed.searchParams.get('id').toLowerCase();
    }
    // OK.ru mobile deep-links
    if (host === 'm.ok.ru' && path === '/dk') {
      for (const key of ['st.groupid', 'st.friendid', 'st.profileid', 'st.groupId', 'st.friendId', 'st.profileId']) {
        if (parsed.searchParams.has(key)) {
          query = '?' + key.toLowerCase() + '=' + parsed.searchParams.get(key).toLowerCase();
          break;
        }
      }
    }
    // Viber invites: матчим по g2 (и lang при наличии)
    if (host === 'invite.viber.com' && path === '/') {
      if (parsed.searchParams.has('g2')) {
        query = '?g2=' + parsed.searchParams.get('g2').toLowerCase();
        if (parsed.searchParams.has('lang')) {
          query += '&lang=' + parsed.searchParams.get('lang').toLowerCase();
        }
      }
    }
    return { host, path, full: host + path + query, hash: parsed.hash };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Вспомогательные функции поиска
// ---------------------------------------------------------------------------

/**
 * Бинарный поиск: ищет в отсортированном массиве паттерн,
 * который является префиксом строки `str` (т.е. str начинается с pattern + '/' или '?').
 * Возвращает найденный паттерн или null.
 */
function findPrefix(sortedKeys, str) {
  let lo = 0, hi = sortedKeys.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const key = sortedKeys[mid];
    if (str === key || str.startsWith(key + '/') || str.startsWith(key + '?')) {
      return key;
    }
    if (str < key) hi = mid - 1;
    else lo = mid + 1;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Логика проверки
// ---------------------------------------------------------------------------

function checkUrl(rawUrl) {
  if (!db || !enabled) return null;

  const parsed = normalizeForMatch(rawUrl);
  if (!parsed) return null;

  const { host, full, hash } = parsed;

  // 1. Весь домен заблокирован — O(1)
  const domainCourt = db._domainsMap.get(host);
  if (domainCourt) return { match: host, court: domainCourt };

  // telegram.me → t.me алиас
  const fullAlt = full.replace(/^telegram\.me\//, 't.me/');

  // 2. Точное совпадение пути — O(1)
  const exactCourt = db._pathsMap.get(full) ?? db._pathsMap.get(fullAlt);
  if (exactCourt) return { match: full, court: exactCourt };

  // 3. Prefix-матчинг — нужен только для подстраниц заблокированных профилей
  //    (vk.com/nexta_live/photos → заблокирован vk.com/nexta_live)
  //    Бинарный поиск в отсортированном массиве — O(log n)
  const prefixMatch = findPrefix(db._pathKeys, full) ?? findPrefix(db._pathKeys, fullAlt);
  if (prefixMatch) return { match: prefixMatch, court: db._pathsMap.get(prefixMatch) };

  // 4. Telegram Web: числовой ID из хэша #-1001234567890 — O(1)
  if (host === 'web.telegram.org' && hash) {
    const m = hash.match(/#-?100(\d+)/);
    if (m) {
      const court = db._tgMap.get(m[1]);
      if (court) return { match: `telegram_id:${m[1]}`, court };
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Перехват навигации
// ---------------------------------------------------------------------------

async function handleNavigation({ tabId, url, frameId }) {
  // Проверяем только главный фрейм, пропускаем собственные страницы расширения
  if (frameId !== 0) return;
  if (!url || url.startsWith('chrome') || url.startsWith(chrome.runtime.getURL(''))) return;
  // Проверяем только обычные web-страницы; локальные файлы (file://) и прочие схемы игнорируем
  try {
    const protocol = new URL(url).protocol;
    if (protocol !== 'http:' && protocol !== 'https:') return;
  } catch {
    return;
  }

  // Ждём загрузки БД (актуально при пробуждении service worker после паузы Chrome)
  await ensureDb();

  // Пользователь явно разрешил перейти — пропускаем один раз
  if (bypassSet.has(url)) {
    bypassSet.delete(url);
    return;
  }

  const result = checkUrl(url);
  if (!result) return;

  // Редирект на страницу предупреждения
  const warningUrl = chrome.runtime.getURL('warning.html')
    + '?url=' + encodeURIComponent(url)
    + '&match=' + encodeURIComponent(result.match)
    + '&court=' + encodeURIComponent(result.court);

  chrome.tabs.update(tabId, { url: warningUrl });
}

chrome.webNavigation.onBeforeNavigate.addListener(handleNavigation);

// Также слушаем onCommitted для защиты от History API навигации (SPA)
chrome.webNavigation.onHistoryStateUpdated.addListener(handleNavigation);

// ---------------------------------------------------------------------------
// Сообщения от попапа
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'GET_STATUS') {
    sendResponse({
      enabled,
      stats: db ? db.stats : null,
      generated_at: db ? db.generated_at : null,
    });
    return true;
  }

  if (msg.type === 'SET_ENABLED') {
    enabled = msg.value;
    chrome.storage.local.set({ shieldEnabled: enabled });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'BYPASS_ONCE') {
    if (msg.url) bypassSet.add(msg.url);
    sendResponse({ ok: true });
    return true;
  }
});

// ---------------------------------------------------------------------------
// Инициализация
// ---------------------------------------------------------------------------

(async () => {
  await loadSettings();
  dbReady = loadDatabase();   // запускаем загрузку; ensureDb() переиспользует этот promise
  await dbReady;
})();
