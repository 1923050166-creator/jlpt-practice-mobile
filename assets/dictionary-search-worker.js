const dictionaryFiles = ['tu-dien-nhat-viet-1.csv', 'tu-dien-nhat-viet-2.csv'];
const databaseName = 'jlpt-ja-vi-dictionary';
const storeName = 'dictionary-files';
const cacheKeyPrefix = 'bunchaway-ja-vi-v2';
const readingIndexFile = 'dictionary-common-readings-3.6.2-v3.json';
const readingIndexCacheKey = 'jmdict-common-readings-3.6.2-v3';
let databasePromise;
let entries;
let loadPromise;
let latestRequest = 0;
let readingIndex = new Map();

function openDatabase() {
  if (!('indexedDB' in self)) return Promise.reject(new Error('IndexedDB is unavailable'));
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open IndexedDB'));
    });
  }
  return databasePromise;
}

async function readCachedDictionary(cacheKey) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(storeName, 'readonly').objectStore(storeName).get(cacheKey);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not read the offline dictionary'));
  });
}

async function saveCachedDictionary(blob, cacheKey) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, 'readwrite');
    transaction.objectStore(storeName).put(blob, cacheKey);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Could not save the offline dictionary'));
    transaction.onabort = () => reject(transaction.error || new Error('Offline dictionary storage was aborted'));
  });
}

function parseDictionary(text) {
  const rows = [];
  let fields = [], field = '', quoted = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      fields.push(field);
      field = '';
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && text[index + 1] === '\n') index++;
      fields.push(field);
      if (fields.length >= 2 && fields[0].trim()) {
        const japanese = fields[0].trim(), vietnamese = fields.slice(1).join(',').trim();
        const metadata = readingIndex.get(japanese);
        rows.push([
          japanese,
          vietnamese,
          normalize(japanese),
          removeVietnameseAccents(vietnamese.toLowerCase()),
          metadata ? metadata.readings : [],
          metadata ? metadata.common : false,
          metadata ? metadata.partOfSpeech : []
        ]);
      }
      fields = [];
      field = '';
    } else {
      field += character;
    }
  }
  if (field || fields.length) {
    fields.push(field);
    if (fields.length >= 2 && fields[0].trim()) {
      const japanese = fields[0].trim(), vietnamese = fields.slice(1).join(',').trim();
      const metadata = readingIndex.get(japanese);
      rows.push([
        japanese,
        vietnamese,
        normalize(japanese),
        removeVietnameseAccents(vietnamese.toLowerCase()),
        metadata ? metadata.readings : [],
        metadata ? metadata.common : false,
        metadata ? metadata.partOfSpeech : []
      ]);
    }
  }
  if (quoted) throw new Error('The dictionary CSV has an unfinished quoted field');
  return rows;
}

async function loadDictionary() {
  let cached = true, offlineSaved = true;
  let readingBlob = null, readingIndexCached = false;
  try {
    readingBlob = await readCachedDictionary(readingIndexCacheKey);
    readingIndexCached = Boolean(readingBlob);
  } catch (error) {
    self.postMessage({ type: 'status', message: 'Không đọc được dữ liệu cách đọc offline; đang thử tải từ mạng…' });
    console.error('Could not read the cached JMdict reading index.', error);
  }
  if (!readingBlob) {
    cached = false;
    self.postMessage({ type: 'status', message: 'Đang tải chỉ mục cách đọc và từ thông dụng…' });
    const response = await fetch(new URL(readingIndexFile, self.location.href));
    if (!response.ok) throw new Error('HTTP ' + response.status + ' while loading the JMdict reading index');
    readingBlob = await response.blob();
    try {
      await saveCachedDictionary(readingBlob, readingIndexCacheKey);
    } catch (error) {
      offlineSaved = false;
      self.postMessage({ type: 'status', message: 'Đã tải chỉ mục cách đọc nhưng không thể lưu để dùng offline.' });
      console.error('Could not cache the JMdict reading index for offline use.', error);
    }
  }
  const indexData = JSON.parse(await readingBlob.text());
  if (!Array.isArray(indexData.entries) || indexData.version !== '3.6.2') {
    throw new Error('The JMdict reading index has an unsupported format or version');
  }
  readingIndex = new Map(indexData.entries.map(([word, readings, common, partOfSpeech]) => [
    word,
    { readings: readings.map(normalize), common: common === 1, partOfSpeech }
  ]));
  entries = [];
  for (let index = 0; index < dictionaryFiles.length; index++) {
    const cacheKey = cacheKeyPrefix + '-' + (index + 1);
    let blob = null, partCached = false, partOfflineSaved = false;
    try {
      blob = await readCachedDictionary(cacheKey);
      partCached = Boolean(blob);
      partOfflineSaved = partCached;
    } catch (error) {
      self.postMessage({ type: 'status', message: 'Không đọc được bộ nhớ offline; đang thử tải từ điển từ mạng…' });
      console.error('Could not read a cached Japanese-Vietnamese dictionary part.', error);
    }
    if (!blob) {
      cached = false;
      self.postMessage({ type: 'status', message: 'Đang tải phần ' + (index + 1) + ' / ' + dictionaryFiles.length + ' của từ điển…' });
      const response = await fetch(new URL(dictionaryFiles[index], self.location.href));
      if (!response.ok) throw new Error('HTTP ' + response.status + ' while loading part ' + (index + 1));
      blob = await response.blob();
      try {
        await saveCachedDictionary(blob, cacheKey);
        partOfflineSaved = true;
      } catch (error) {
        self.postMessage({ type: 'status', message: 'Đã tải từ điển, nhưng thiết bị không cho phép lưu toàn bộ bản offline.' });
        console.error('Could not cache a Japanese-Vietnamese dictionary part for offline use.', error);
      }
    }
    if (!partOfflineSaved) offlineSaved = false;
    self.postMessage({ type: 'status', message: partCached ? 'Đang đọc phần ' + (index + 1) + ' đã lưu trên thiết bị…' : 'Đang xử lý phần ' + (index + 1) + ' của từ điển…' });
    const parsed = parseDictionary(await blob.text());
    for (const row of parsed) entries.push(row);
  }
  self.postMessage({ type: 'ready', count: entries.length, cached: cached && readingIndexCached, offlineSaved });
}

function ensureDictionaryLoaded() {
  if (entries) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = loadDictionary().catch(error => {
      loadPromise = null;
      throw error;
    });
  }
  return loadPromise;
}

function normalize(value) {
  return value.normalize('NFKC').toLowerCase();
}

function removeVietnameseAccents(value) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd');
}

function matchScore(value, query) {
  if (value === query) return 0;
  if (value.startsWith(query)) return 1;
  if (value.includes(query)) return 2;
  return -1;
}

function search(query, exclude, request) {
  const normalizedQuery = normalize(query);
  const plainQuery = removeVietnameseAccents(normalizedQuery);
  const excludedWords = new Set(exclude || []);
  const limit = 15, best = [];
  let count = 0;
  for (const [japanese, vietnamese, japaneseSearch, vietnameseSearch, readings, common, partOfSpeech] of entries) {
    if (excludedWords.has(japanese)) continue;
    const japaneseScore = matchScore(japaneseSearch, normalizedQuery);
    const vietnameseScore = matchScore(vietnameseSearch, plainQuery);
    const directScore = Math.min(
      japaneseScore < 0 ? 99 : japaneseScore,
      vietnameseScore < 0 ? 99 : vietnameseScore + 3
    );
    let score = directScore < 99 ? directScore : -1;
    let matchedReading = '';
    for (const reading of readings) {
      const readingScore = matchScore(reading, normalizedQuery);
      if (readingScore >= 0 && (score < 0 || readingScore < score)) {
        score = readingScore;
        matchedReading = reading;
      }
    }
    if (score < 0) continue;
    count++;
    const rank = score * 10 + (common ? 0 : 1);
    let position = 0;
    while (position < best.length && best[position].rank <= rank) position++;
    if (position < limit) {
      best.splice(position, 0, {
        jp: japanese,
        vi: vietnamese,
        reading: matchedReading || readings[0] || '',
        common,
        partOfSpeech,
        rank
      });
      if (best.length > limit) best.pop();
    }
  }
  self.postMessage({
    type: 'results',
    request,
    count,
    matches: best.map(({ jp, vi, reading, common, partOfSpeech }) => ({
      jp,
      vi,
      reading,
      common,
      partOfSpeech
    }))
  });
}

self.onmessage = event => {
  const message = event.data;
  if (message.type !== 'search') return;
  latestRequest = message.request;
  ensureDictionaryLoaded()
    .then(() => {
      if (message.request === latestRequest) search(message.query, message.exclude, message.request);
    })
    .catch(error => {
      if (message.request === latestRequest) {
        self.postMessage({ type: 'error', request: message.request, message: error.message || 'Lỗi không xác định' });
      }
    });
};
