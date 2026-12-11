import { createServer } from 'node:http';
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { validReplay } from './drawing-replay.mjs';

const rooms = new Map();
const expiredRoomCodes = new Map();
const sessions = new Map();
const albumExports = new Map();
const exportTimes = new Map();
const botToken = process.env.BOT_TOKEN;
let botUsername = process.env.BOT_USERNAME?.replace(/^@/, '');
const inlineGifEnabled = process.env.BOT_INLINE_ENABLED === 'true';
const roomCodeAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const roomCodePattern = /^[A-Z0-9]{4}$/;
const port = Number(process.env.PORT || 3000);
const defaultRules = { seconds: 90, turns: 0, animate: true, mode: 'auto', speech: false, order: 'forward' };
const playerPresence = 60000;
const hostPresence = 120000;
const reconnectGrace = 2500;
const minimumVotePlayers = 4;
const albumFrameDuration = 4000;
const albumEndDuration = 30000;
const deadlineGrace = 2000;
const soloRoomTimeout = 30 * 60 * 1000;
const roomExpiredMessage = 'Время ожидания вышло. Создайте или зайдите в новую комнату';
const preferencesFile = process.env.CHAT_PREFERENCES_FILE || join(homedir(), '.broken-phone', 'chat-preferences.json');
const chatPreferences = new Map();
if (botToken) {
  try {
    for (const id of JSON.parse(await readFile(preferencesFile, 'utf8'))) {
      if (typeof id === 'string' && /^tg:\d+$/.test(id)) chatPreferences.set(id, false);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Не удалось прочитать настройки чата.');
  }
}
let savingPreferences = Promise.resolve();

function saveChatPreference(id, enabled) {
  const save = savingPreferences.then(async () => {
    const disabled = new Set(chatPreferences.keys());
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    await mkdir(dirname(preferencesFile), { recursive: true });
    await writeFile(preferencesFile + '.tmp', JSON.stringify([...disabled]), { mode: 0o600 });
    await rename(preferencesFile + '.tmp', preferencesFile);
    if (enabled) chatPreferences.delete(id);
    else chatPreferences.set(id, false);
  });
  savingPreferences = save.catch(() => {});
  return save;
}
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/drawing-replay.mjs', ['drawing-replay.mjs', 'text/javascript']],
  ['/album-gif.mjs', ['album-gif.mjs', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/rubik-black-cyrillic.woff2', ['rubik-black-cyrillic.woff2', 'font/woff2']],
  ['/rubik-cyrillic.woff2', ['rubik-cyrillic.woff2', 'font/woff2']],
  ['/rubik-latin.woff2', ['rubik-latin.woff2', 'font/woff2']],
  ['/rules-chat.png', ['rules-chat.png', 'image/png']],
  ['/rules-phrase.png', ['rules-phrase.png', 'image/png']],
  ['/rules-draw.png', ['rules-draw.png', 'image/png']],
  ['/rules-caption.png', ['rules-caption.png', 'image/png']],
  ['/rules-album.png', ['rules-album.png', 'image/png']],
]);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function telegramUser(initData) {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  params.delete('hash');
  params.sort();
  const check = [...params].map(([key, value]) => key + '=' + value).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  const age = Date.now() / 1000 - Number(params.get('auth_date'));
  if (!/^[a-f0-9]{64}$/.test(hash ?? '') ||
      !timingSafeEqual(expected, Buffer.from(hash, 'hex')) ||
      !Number.isFinite(age) || age < -60 || age > 86400) {
    fail(401, 'Открой игру заново из Telegram.');
  }
  const profile = JSON.parse(params.get('user') || 'null');
  if (!Number.isSafeInteger(profile?.id)) fail(401, 'Telegram не передал профиль.');
  const fullName = [profile.first_name, profile.last_name].filter(Boolean).join(' ');
  return {
    id: 'tg:' + profile.id,
    name: fullName || (profile.username ? '@' + profile.username : 'Игрок'),
    photo: typeof profile.photo_url === 'string' && /^https:\/\//i.test(profile.photo_url) ? profile.photo_url : null,
    startCode: (params.get('start_param') || '').toUpperCase(),
  };
}

function createRoomCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => roomCodeAlphabet[randomInt(roomCodeAlphabet.length)]).join('');
  } while (rooms.has(code) || expiredRoomCodes.has(code) || !/[A-Z]/.test(code) || !/[0-9]/.test(code));
  return code;
}

function findRoom(code) {
  const room = rooms.get(code);
  if (room) return room;
  if (expiredRoomCodes.has(code)) fail(410, roomExpiredMessage);
  fail(404, 'Комната не найдена.');
}

async function botLink() {
  if (!botToken) return null;
  if (!botUsername) {
    try {
      const response = await fetch('https://api.telegram.org/bot' + botToken + '/getMe',
        { signal: AbortSignal.timeout(2500) });
      const data = await response.json();
      if (data.ok) botUsername = data.result.username;
    } catch {
      return null;
    }
  }
  return /^[A-Za-z0-9_]+$/.test(botUsername || '') ? 'https://t.me/' + botUsername + '?startapp' : null;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) fail(413, 'Рисунок слишком большой.');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  fail(400, 'Не удалось прочитать запрос.');
}

async function prepareAlbumExport(req, code, query) {
  const user = sessions.get(req.headers.authorization?.slice(7));
  if (!botToken || !user?.id.startsWith('tg:')) fail(401, 'Открой игру в Telegram.');
  const room = findRoom(code);
  if (!updateRoom(room)) fail(410, roomExpiredMessage);
  if (!isPlayer(room, user.id) && !room.spectators.has(user.id)) fail(403, 'Эта комната недоступна.');
  const index = Number(query.get('album'));
  if (!room.album || query.get('game') !== String(room.game) ||
      !Number.isInteger(index) || index < 0 || index >= room.chains.length ||
      presentationStep(room) < index * roundCount(room)) {
    fail(409, 'Этот альбом ещё не открыли.');
  }
  const author = room.chains[index][0].author;
  let origin;
  try { origin = new URL(req.headers.origin); } catch { fail(400, 'Адрес Mini App недоступен.'); }
  const tunneled = /\.(?:2na\.am|tuna\.am|tuna\.free|trycloudflare\.com)$/.test(origin.hostname);
  if (origin.protocol !== 'https:' || (!tunneled && origin.origin !== process.env.PUBLIC_URL)) {
    fail(400, 'Для отправки GIF нужен публичный HTTPS-адрес игры.');
  }
  if (req.headers['content-type'] !== 'image/gif') fail(400, 'Ожидается GIF.');
  const mode = query.get('mode');
  const now = Date.now();
  for (const [key, until] of exportTimes) if (until <= now) exportTimes.delete(key);
  const limitKey = user.id + ':' + (mode === 'download' ? 'download' : mode === 'inline' ? 'inline' : 'share');
  if (exportTimes.has(limitKey)) fail(429, 'Подожди несколько секунд перед следующей отправкой.');
  exportTimes.set(limitKey, now + 5000);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_500_000) fail(413, 'GIF слишком большой.');
    chunks.push(chunk);
  }
  const gif = Buffer.concat(chunks);
  if (gif.length < 14 || !/^GIF8[79]a$/.test(gif.toString('ascii', 0, 6)) || gif.at(-1) !== 59) {
    fail(400, 'Не удалось прочитать GIF.');
  }
  for (const [key, file] of albumExports) if (file.expiresAt <= now) albumExports.delete(key);
  if (albumExports.size >= 24) fail(429, 'Сейчас готовится много GIF. Попробуй чуть позже.');
  const id = randomBytes(24).toString('hex');
  const url = origin.origin + '/album-export/' + id + '.gif';
  const filename = 'album-' + (index + 1) + '.gif';
  const result = {
    type: 'gif', id, gif_url: url, gif_width: gif.readUInt16LE(6), gif_height: gif.readUInt16LE(8),
    thumbnail_url: url, thumbnail_mime_type: 'image/gif',
    title: 'Испорченный телефон', caption: 'Альбом · ' + author,
  };
  const telegramId = Number(user.id.slice(3));
  albumExports.set(id, { gif, filename, result, telegramId, expiresAt: now + 10 * 60 * 1000 });
  if (mode === 'download') return { url: url + '?download=1', filename };
  if (mode === 'inline' && inlineGifEnabled) return { inlineQuery: 'album_' + id };
  try {
    const response = await fetch('https://api.telegram.org/bot' + botToken + '/savePreparedInlineMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user_id: telegramId,
        allow_user_chats: true,
        allow_group_chats: true,
        result,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (data.ok && data.result?.id) return { id: data.result.id };
  } catch {}
  albumExports.delete(id);
  fail(502, 'Telegram не подготовил отправку. Можно скачать GIF и отправить файлом.');
}

async function telegramApi(method, body, timeout) {
  const response = await fetch('https://api.telegram.org/bot' + botToken + '/' + method, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
  const data = await response.json();
  if (!data.ok) throw new Error('Telegram API returned an error');
  return data.result;
}

async function pollTelegram() {
  let offset = 0;
  const allowedUpdates = inlineGifEnabled ? ['message', 'inline_query'] : ['message'];
  while (true) {
    try {
      const updates = await telegramApi('getUpdates', { offset, timeout: 22, allowed_updates: allowedUpdates }, 27000);
      for (const update of updates) {
        offset = update.update_id + 1;
        const query = update.inline_query;
        const message = update.message;
        if (message?.chat?.type === 'private' && !message.from?.is_bot && typeof message.text === 'string') {
          const url = await botLink();
          if (url) {
            await telegramApi('sendMessage', {
              chat_id: message.chat.id,
              text: 'Открой игру, чтобы создать комнату или войти по коду.',
              reply_markup: { inline_keyboard: [[{ text: 'Открыть игру', url }]] },
            }, 10000);
          }
        }
        if (!query) continue;
        const id = /^album_([a-f0-9]{48})$/.exec(query.query)?.[1];
        const file = id && albumExports.get(id);
        const results = file && file.telegramId === query.from.id && file.expiresAt > Date.now()
          ? [file.result] : [];
        await telegramApi('answerInlineQuery', { inline_query_id: query.id, is_personal: true, cache_time: 0, results }, 10000);
      }
    } catch {
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
}

function chainIndex(room, seat) {
  return (seat - room.round + room.players.length) % room.players.length;
}

function roundCount(room) {
  return Math.min(room.rules.turns || room.players.length, room.players.length);
}

function isPresent(room, id, now = Date.now()) {
  return now - (room.seen.get(id) ?? -Infinity) < (id === room.hostId ? hostPresence : playerPresence);
}

function touchPresence(room, id, tab, now) {
  let tabs = room.connections.get(id);
  if (!tabs) room.connections.set(id, tabs = new Map());
  for (const [key, seen] of tabs) if (now - Math.abs(seen) >= hostPresence) tabs.delete(key);
  if ((tabs.get(tab) ?? 0) < 0) return;
  tabs.set(tab, now);
  room.seen.set(id, now);
  room.closedAt.delete(id);
}

function closePresence(room, id, tab, now) {
  const tabs = room.connections.get(id);
  if ((tabs?.get(tab) ?? 0) <= 0) return;
  // Ignore requests already in flight from a document that has closed.
  tabs.set(tab, -now);
  const window = id === room.hostId ? hostPresence : playerPresence;
  if (![...tabs.values()].some(seen => now - seen < window)) room.closedAt.set(id, now);
}

function isPlayer(room, id) {
  return !room.retired.has(id) && room.players.some(player => player.id === id);
}

function hasLeft(room, id, now) {
  const closedAt = room.closedAt.get(id);
  return (closedAt !== undefined && now - closedAt >= reconnectGrace) || !isPresent(room, id, now);
}

function pruneLobby(room, now) {
  room.players = room.players.filter(player => {
    if (!hasLeft(room, player.id, now)) return true;
    room.disconnectedPlayers.add(player.id);
    room.votes.delete(player.id);
    return false;
  });
  if (!isPlayer(room, room.hostId)) room.hostId = room.players[0]?.id;
  room.votes.delete(room.hostId);
}

function enterRoom(room, user, tab, takeSeat = false) {
  const now = Date.now();
  if (!updateRoom(room, now)) fail(410, roomExpiredMessage);
  if ((room.connections.get(user.id)?.get(tab) ?? 0) < 0) return roomView(room, user);
  touchPresence(room, user.id, tab, now);
  room.disconnectedPlayers.delete(user.id);
  if (!room.chains.length && !room.startsAt) {
    if (takeSeat) room.stayingSpectator.delete(user.id);
    if (!room.stayingSpectator.has(user.id) && !isPlayer(room, user.id) &&
        room.players.length < 12) room.players.push(user);
    room.hostId ||= room.players[0]?.id;
    reconcileStart(room, now);
  }
  if (!isPlayer(room, user.id)) room.spectators.set(user.id, user);
  else room.spectators.delete(user.id);
  checkRoomLifetime(room, now);
  return roomView(room, user, true);
}

function hostOf(room) {
  return isPlayer(room, room.hostId) ? room.hostId : undefined;
}

function liveSpectators(room, user) {
  return [...room.spectators.values()]
    .filter(user => isPresent(room, user.id))
    .map(({ id, name, photo }) => ({ name, photo, self: id === user.id }));
}

function votesNeeded(room) {
  const eligible = room.players.length - Number(Boolean(room.hostId));
  return Math.floor(eligible * 7 / 10) + 1;
}

function reconcileStart(room, now) {
  if (room.players.length < minimumVotePlayers) room.votes.clear();
  const approved = room.votes.size >= votesNeeded(room);
  if ((room.startMode === 'vote' && !approved) || (room.startsAt && room.players.length === 0)) {
    room.startsAt = room.startMode = null;
  }
  if (!room.startsAt && approved) {
    room.startMode = 'vote';
    room.startsAt = now + 10000;
  }
}

function skippedCount(room) {
  return [...room.retired].filter(id => !room.moves.has(id)).length;
}

function submittedCount(room) {
  return room.moves.size - room.editing.size;
}

function retirePlayer(room, player) {
  const draft = room.drafts.get(player.id);
  if (draft?.value) room.moves.set(player.id, draft);
  room.drafts.delete(player.id);
  room.editing.delete(player.id);
  room.retired.add(player.id);
  room.spectators.set(player.id, player);
}

function readMove(room, body) {
  const value = typeof body.value === 'string' ? body.value.trim() : '';
  if (!value) return { value };
  if (room.round % 2 === 0) {
    if (value.length > 240) fail(400, 'Пришли рисунок или текст задания.');
    return { value };
  }
  if (value.length > 1_500_000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    fail(400, 'Пришли рисунок или текст задания.');
  }
  const move = { value };
  const header = Buffer.from(value.slice(22, 54), 'base64');
  if (header.length >= 24 && header.toString('ascii', 12, 16) === 'IHDR') {
    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);
    if (width && height && width <= 4096 && height <= 4096) Object.assign(move, { width, height });
  }
  const replay = body.replay;
  if (validReplay(replay) && replay.width === move.width && replay.height === move.height) {
    move.replay = { width: replay.width, height: replay.height, commands: replay.commands };
  }
  return move;
}

function saveDraft(room, id, body) {
  if (room.moves.has(id) && !room.editing.has(id)) return { saved: false };
  const move = readMove(room, body);
  if (move.value || room.editing.has(id)) room.drafts.set(id, move);
  else room.drafts.delete(id);
  return { saved: true };
}

function saveLeavingDraft(room, id, body) {
  if (room.deadline !== null && body.game === room.game && body.round === room.round && typeof body.value === 'string') {
    saveDraft(room, id, body);
  }
}

function checkRoomLifetime(room, now) {
  const players = room.players.length - room.retired.size;
  if (players === 1 && !room.chains.length) room.soloSince ??= now;
  else room.soloSince = null;
  if (players > 0 && (room.startsAt || room.soloSince === null || now - room.soloSince < soloRoomTimeout)) return true;
  if (room.chains.length && [...room.spectators.keys()].some(id => !hasLeft(room, id, now))) return true;
  rooms.delete(room.code);
  // Reserve the old code briefly so clients can learn why the room closed.
  expiredRoomCodes.set(room.code, now + soloRoomTimeout);
  return false;
}

function updateRoom(room, now = Date.now()) {
  if (!room.chains.length) {
    pruneLobby(room, now);
    reconcileStart(room, now);
    if (!checkRoomLifetime(room, now)) return false;
    if (!room.startsAt || now < room.startsAt) return true;
    room.game++;
    room.chains = room.players.map(() => []);
    room.deadline = room.startsAt + room.rules.seconds * 1000;
    room.startsAt = room.startMode = null;
    room.votes.clear();
  }
  for (const player of room.players) {
    if (!isPlayer(room, player.id)) continue;
    if (hasLeft(room, player.id, now)) {
      retirePlayer(room, player);
    }
  }
  if (!isPlayer(room, room.hostId)) room.hostId = room.players.find(player => isPlayer(room, player.id))?.id;
  if (!checkRoomLifetime(room, now)) return false;
  while (room.deadline !== null && (now >= room.deadline + deadlineGrace || submittedCount(room) + skippedCount(room) === room.players.length)) {
    finishRound(room, now);
  }
  if (!room.hostId && room.album?.mode === 'manual' && room.album.finishedAt === null) {
    room.album.mode = 'auto';
    room.album.startedAt = now - room.album.step * albumFrameDuration;
  }
  const closesAt = albumClosesAt(room);
  if (closesAt !== null && now >= closesAt) resetLobby(room);
  return checkRoomLifetime(room, now);
}

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) updateRoom(room, now);
  for (const [code, until] of expiredRoomCodes) {
    if (now >= until) expiredRoomCodes.delete(code);
  }
}, 5000).unref();

function presentationStep(room) {
  const album = room.album;
  if (!album) return null;
  const total = room.players.length * roundCount(room);
  return album.mode === 'auto'
    ? Math.min(total - 1, Math.floor((Date.now() - album.startedAt) / albumFrameDuration))
    : album.step;
}

function albumClosesAt(room) {
  const album = room.album;
  if (!album) return null;
  const last = room.players.length * roundCount(room) - 1;
  if (album.mode === 'auto') return album.startedAt + last * albumFrameDuration + albumEndDuration;
  return album.finishedAt === null ? null : album.finishedAt + albumEndDuration;
}

function resetLobby(room) {
  room.players = room.players.filter(player => isPlayer(room, player.id));
  room.retired.clear();
  room.round = 0;
  room.chains = [];
  room.album = null;
  room.messages.length = 0;
  room.lastMessageAt.clear();
  room.chatGeneration++;
}

function finishRound(room, now) {
  for (const [seat, player] of room.players.entries()) {
    const submitted = room.moves.get(player.id);
    const draft = now >= room.deadline ? room.drafts.get(player.id) : undefined;
    const move = !submitted || room.editing.has(player.id) ? draft ?? submitted : submitted;
    room.chains[chainIndex(room, seat)].push({
      author: player.name,
      authorId: player.id,
      photo: player.photo,
      kind: room.round % 2 ? 'drawing' : 'text',
      value: move?.value || null,
      width: move?.width, height: move?.height,
      replay: move?.replay,
    });
  }
  room.moves.clear();
  room.drafts.clear();
  room.editing.clear();
  room.round++;
  room.deadline = room.round === roundCount(room) ? null : now + room.rules.seconds * 1000;
  if (room.deadline === null) {
    const { mode, speech, order } = room.rules;
    room.album = { mode, speech, order, step: 0, startedAt: now, reachedEnd: false,
      finishedAt: room.players.length * roundCount(room) === 1 ? now : null };
  }
}

function roomView(room, user, includeDraft = false) {
  const seat = room.players.findIndex(player => player.id === user.id);
  const complete = room.round === roundCount(room) && room.chains.length > 0;
  const active = room.deadline !== null;
  const host = hostOf(room);
  const step = presentationStep(room);
  const submitted = hasSubmitted(room, user.id);
  const currentChain = complete ? room.chains[Math.floor(step / roundCount(room))] : null;
  const frame = complete ? step % roundCount(room) : 0;
  const currentFrame = currentChain?.[room.album.order === 'reverse' ? currentChain.length - 1 - frame : frame];
  const chain = seat >= 0 ? room.chains[chainIndex(room, seat)] : null;
  return {
    code: room.code,
    players: room.players.map(player => player.name),
    roster: visiblePlayers(room, user),
    watchers: liveSpectators(room, user),
    chatGeneration: room.chatGeneration,
    rules: room.rules,
    rounds: roundCount(room),
    host: host === user.id,
    spectator: seat === -1 || room.retired.has(user.id),
    game: room.game,
    phase: complete ? 'results' : room.startsAt ? 'countdown' : active ? 'round' : 'lobby',
    startsAt: room.startsAt,
    startMode: room.startMode,
    voteCount: room.votes.size,
    votesNeeded: votesNeeded(room),
    voted: room.votes.has(user.id),
    album: room.album,
    step,
    canReset: complete && (room.album.reachedEnd || step === room.players.length * roundCount(room) - 1),
    albumClosesAt: complete && step === room.players.length * roundCount(room) - 1 ? albumClosesAt(room) : null,
    round: room.round,
    deadline: room.deadline,
    submitted,
    editDraft: includeDraft && room.editing.has(user.id) ? room.moves.get(user.id) : undefined,
    draft: includeDraft && active && !submitted ? room.drafts.get(user.id) : undefined,
    ready: room.players.filter(player => !room.retired.has(player.id) && hasSubmitted(room, player.id)).length,
    skipped: skippedCount(room),
    prompt: isPlayer(room, user.id) && active && room.round && !submitted
      ? publicMove(chain, chain.length - 1, user, true) : null,
    chains: complete ? room.chains.map(chain => chain.map((_, index) => publicMove(chain, index, user))) : null,
    replay: room.rules.animate ? currentFrame?.replay : undefined,
  };
}

function publicMove(chain, index, user, includeFallback = false) {
  const { authorId, replay, ...move } = chain[index];
  let fallback;
  let fallbackIndex;
  if (!move.value) {
    for (let i = index - 1; i >= 0; i--) {
      if (chain[i].kind === move.kind && chain[i].value) {
        fallbackIndex = i;
        if (includeFallback) fallback = publicMove(chain, i, user);
        break;
      }
    }
  }
  return { ...move, self: authorId === user.id, fallback, fallbackIndex };
}

function hasSubmitted(room, id) {
  return room.moves.has(id) && !room.editing.has(id);
}

function visiblePlayers(room, user) {
  const host = hostOf(room);
  return room.players.filter(player => !room.retired.has(player.id)).map(player => ({
    name: player.name, photo: player.photo, host: player.id === host, self: player.id === user.id,
    albumOwner: room.album ? room.players.indexOf(player) : undefined,
    voted: room.votes.has(player.id),
    turnSubmitted: room.deadline !== null ? hasSubmitted(room, player.id) : undefined,
    hostTarget: !room.chains.length && host === user.id && player.id !== host ? player.memberKey : undefined,
  }));
}

async function api(req, path, query) {
  if (req.method !== 'GET' && req.method !== 'POST') fail(405, 'Метод недоступен.');
  const body = req.method === 'POST' ? await readBody(req) : {};
  if (req.method === 'POST' && path === '/api/login') {
    if (!botToken || typeof body.initData !== 'string' || !body.initData) fail(401, 'Открой игру в Telegram.');
    const user = telegramUser(body.initData);
    const token = randomBytes(32).toString('hex');
    user.memberKey = randomBytes(12).toString('hex');
    sessions.set(token, user);
    return { token, name: user.name, chatToasts: chatPreferences.get(user.id) !== false,
      startCode: roomCodePattern.test(user.startCode) ? user.startCode : undefined,
      inlineGif: inlineGifEnabled, inviteLink: await botLink() };
  }
  const token = req.headers.authorization?.slice(7);
  const user = sessions.get(token);
  if (!user) fail(401, 'Войди в игру.');
  if (path === '/api/chat-preferences' && req.method === 'POST') {
    if (!user.id.startsWith('tg:') || typeof body.chatToasts !== 'boolean') fail(400, 'Настройка недоступна.');
    await saveChatPreference(user.id, body.chatToasts);
    return { chatToasts: body.chatToasts };
  }
  const headerTab = req.headers['x-game-tab'];
  const tab = typeof headerTab === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(headerTab) ? headerTab : token;
  if (req.method === 'POST' && path === '/api/rooms') {
    const code = createRoomCode();
    const room = { code, players: [user], hostId: user.id, round: 0, game: 0, soloSince: null,
      seen: new Map([[user.id, Date.now()]]), connections: new Map(), closedAt: new Map(),
      spectators: new Map(), disconnectedPlayers: new Set(), retired: new Set(), stayingSpectator: new Set(), chatGeneration: 0,
      deadline: null, startsAt: null, startMode: null, votes: new Set(), album: null, moves: new Map(), drafts: new Map(), editing: new Set(), chains: [],
      rules: { ...defaultRules }, messages: [], lastMessageAt: new Map(), messageId: 0 };
    rooms.set(code, room);
    return enterRoom(room, user, tab);
  }
  const match = /^\/api\/rooms\/([A-Z0-9]{4})(?:\/(join|leave|leave-room|leave-game|spectate|start|vote|cancel-start|transfer-host|move|draft|edit-move|reset|status|rules|advance|chat))?$/.exec(path);
  if (!match) fail(404, 'Комната не найдена.');
  const [, code, action] = match;
  const room = findRoom(code);
  const now = Date.now();
  if (action === 'leave' && req.method === 'POST') {
    if (isPlayer(room, user.id) && now < room.deadline + deadlineGrace &&
        (room.connections.get(user.id)?.get(tab) ?? 0) > 0) saveLeavingDraft(room, user.id, body);
    closePresence(room, user.id, tab, now);
    return { ok: true };
  }
  if (isPlayer(room, user.id) || room.spectators.has(user.id)) touchPresence(room, user.id, tab, now);
  if (!updateRoom(room, now)) fail(410, roomExpiredMessage);
  if (!action && req.method === 'GET' && room.disconnectedPlayers.has(user.id)) return enterRoom(room, user, tab);
  const member = isPlayer(room, user.id);
  if (action === 'join' && req.method === 'POST') {
    if (room.startsAt && !member) fail(409, 'Состав закрыт до конца отсчёта.');
    return enterRoom(room, user, tab, true);
  }
  if (!member && !room.spectators.has(user.id)) fail(403, 'Сначала войди в комнату.');
  if (action === 'leave-room' && req.method === 'POST') {
    if (room.startsAt || (member && room.deadline !== null)) fail(409, 'Сейчас нельзя покинуть комнату.');
    if (member) {
      if (room.chains.length) retirePlayer(room, user);
      else room.players = room.players.filter(player => player.id !== user.id);
    }
    room.spectators.delete(user.id);
    room.stayingSpectator.delete(user.id);
    room.disconnectedPlayers.delete(user.id);
    room.votes.delete(user.id);
    room.seen.delete(user.id);
    room.connections.delete(user.id);
    room.closedAt.delete(user.id);
    updateRoom(room, now);
    return { ok: true };
  }
  if (action === 'leave-game' && req.method === 'POST') {
    if (room.deadline === null) fail(409, 'Сейчас нет активной партии.');
    if (member) {
      saveLeavingDraft(room, user.id, body);
      retirePlayer(room, user);
    }
    if (!updateRoom(room, now)) fail(410, roomExpiredMessage);
    return roomView(room, user);
  }
  if (action === 'spectate' && req.method === 'POST') {
    if (room.startsAt || room.chains.length) fail(409, 'Перейти в зрители можно только до отсчёта.');
    room.stayingSpectator.add(user.id);
    room.votes.delete(user.id);
    room.players = room.players.filter(player => player.id !== user.id);
    return enterRoom(room, user, tab);
  }
  if (action === 'vote' && req.method === 'POST') {
    if (!member) fail(403, 'Голосовать могут игроки.');
    if (hostOf(room) === user.id) fail(403, 'Ведущий может запустить игру сам.');
    if (room.chains.length || room.startMode === 'manual') fail(409, 'Партия уже запускается.');
    if (room.players.length < minimumVotePlayers) fail(409, 'Голосование доступно от четырёх игроков.');
    if (typeof body.vote !== 'boolean') fail(400, 'Выбери действие для голоса.');
    if (body.vote) room.votes.add(user.id);
    else room.votes.delete(user.id);
    reconcileStart(room, now);
    return roomView(room, user);
  }
  if (action === 'cancel-start' && req.method === 'POST') {
    if (hostOf(room) !== user.id) fail(403, 'Отменить старт может ведущий.');
    if (!room.startsAt) fail(409, 'Отсчёт уже завершился.');
    room.startsAt = room.startMode = null;
    room.votes.clear();
    return roomView(room, user);
  }
  if (action === 'transfer-host' && req.method === 'POST') {
    if (hostOf(room) !== user.id) fail(403, 'Передать роль может ведущий.');
    if (room.startsAt || room.chains.length) fail(409, 'Передать роль можно до отсчёта.');
    const target = room.players.find(player => player.memberKey === body.target && player.id !== user.id);
    if (!target) fail(409, 'Этот игрок уже недоступен.');
    room.hostId = target.id;
    room.votes.delete(target.id);
    return roomView(room, user);
  }
  if (action === 'chat') {
    const sameChat = !query.has('generation') || Number(query.get('generation')) === room.chatGeneration;
    if (req.method === 'POST') {
      if (!sameChat) fail(409, 'Открылась новая партия. Чат обновился.');
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 500) fail(400, 'Сообщение должно содержать от 1 до 500 символов.');
      const now = Date.now();
      if (now - (room.lastMessageAt.get(user.id) || 0) < 750) fail(429, 'Подожди немного перед следующим сообщением.');
      room.lastMessageAt.set(user.id, now);
      room.messages.push({ id: ++room.messageId, name: user.name, text, at: now, author: user.id });
      if (room.messages.length > 100) room.messages.shift();
    }
    const after = sameChat ? Number(query.get('after')) : 0;
    return { generation: room.chatGeneration, messages: room.messages.filter(message => message.id > after).map(message => ({
      id: message.id, name: message.name, text: message.text, at: message.at, own: message.author === user.id,
    })) };
  }
  if (!action && req.method === 'GET') return roomView(room, user, query.get('draft') === '1');
  if (action === 'status' && req.method === 'GET') {
    return { showing: Boolean(room.album), mode: room.album?.mode, step: presentationStep(room),
      host: hostOf(room) === user.id, spectator: !member,
      roster: visiblePlayers(room, user), watchers: liveSpectators(room, user) };
  }
  if (action === 'advance' && req.method === 'POST') {
    if (hostOf(room) !== user.id) fail(403, 'Показом управляет ведущий.');
    if (!room.chains.length || room.round !== roundCount(room)) fail(409, 'Дождись конца партии.');
    const current = presentationStep(room);
    const end = room.players.length * roundCount(room) - 1;
    if (body.back === true) fail(400, 'Прошлые альбомы открываются в личном просмотре.');
    if (current === body.step && room.album.mode === 'manual') {
      room.hostId = user.id;
      room.album.step = Math.min(current + 1, end);
      room.album.reachedEnd ||= room.album.step === end;
      if (room.album.reachedEnd) room.album.finishedAt ??= now;
    }
    return roomView(room, user);
  }
  if (action === 'rules' && req.method === 'POST') {
    if (hostOf(room) !== user.id) fail(403, 'Правила меняет ведущий.');
    if (room.startsAt || room.chains.length) fail(409, 'Правила меняются до отсчёта.');
    const { seconds, turns, animate, mode, speech, order } = body;
    if (![45, 90, 150].includes(seconds) || ![0, 3, 5].includes(turns) || typeof animate !== 'boolean' ||
        !['auto', 'manual'].includes(mode) || typeof speech !== 'boolean' || !['forward', 'reverse'].includes(order)) {
      fail(400, 'Выбери доступные настройки.');
    }
    room.rules = { seconds, turns, animate, mode, speech, order };
    return roomView(room, user);
  }
  if (action === 'reset' && req.method === 'POST') {
    if (!room.chains.length && !room.startsAt) return roomView(room, user);
    if (hostOf(room) !== user.id) fail(403, 'Новую партию открывает ведущий.');
    if (!room.album || (!room.album.reachedEnd &&
        presentationStep(room) !== room.players.length * roundCount(room) - 1)) fail(409, 'Дождись конца показа.');
    resetLobby(room);
    return roomView(room, user);
  }
  if (action === 'start' && req.method === 'POST') {
    if (hostOf(room) !== user.id) fail(403, 'Игру запускает ведущий.');
    if (room.startsAt || room.chains.length) fail(409, 'Игра уже запускается.');
    if (room.players.length < 4 && body.confirmSmall !== true) fail(409, 'Подтверди старт с числом игроков меньше четырёх.');
    room.startMode = 'manual';
    room.startsAt = now + 3000;
    return roomView(room, user);
  }
  if (['move', 'draft', 'edit-move'].includes(action) && req.method === 'POST') {
    if (!member) fail(403, 'В этом раунде ты наблюдаешь.');
    if (room.deadline === null || body.round !== room.round || body.game !== room.game) fail(409, 'Этот раунд уже закрыт.');
    if (action === 'edit-move') {
      if (now >= room.deadline) fail(409, 'Этот раунд уже закрыт.');
      if (!room.moves.has(user.id)) fail(409, 'Сначала сдай ход.');
      room.editing.add(user.id);
      return roomView(room, user, true);
    }
    if (action === 'draft') {
      if ((room.connections.get(user.id)?.get(tab) ?? 0) < 0) return { saved: false };
      return saveDraft(room, user.id, body);
    }
    if (room.moves.has(user.id) && !room.editing.has(user.id)) return roomView(room, user);
    const move = readMove(room, body);
    if (!move.value) fail(400, 'Пришли рисунок или текст задания.');
    room.drafts.delete(user.id);
    room.editing.delete(user.id);
    room.moves.set(user.id, move);
    updateRoom(room, now);
    return roomView(room, user);
  }
  fail(405, 'Метод недоступен.');
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (req.headers['sec-fetch-site'] === 'cross-site' && path.startsWith('/api/')) {
      fail(403, 'Запрос с другого сайта.');
    }
    const gifFile = /^\/album-export\/([a-f0-9]{48})\.gif$/.exec(path);
    if (gifFile && (req.method === 'GET' || req.method === 'HEAD')) {
      const file = albumExports.get(gifFile[1]);
      if (!file || file.expiresAt <= Date.now()) fail(404, 'GIF больше недоступен.');
      const headers = { 'Content-Type': 'image/gif', 'Content-Length': file.gif.length,
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': 'https://web.telegram.org' };
      if (url.searchParams.has('download')) headers['Content-Disposition'] = 'attachment; filename="' + file.filename + '"';
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : file.gif);
      return;
    }
    if (path.startsWith('/api/')) {
      const exportRoom = /^\/api\/rooms\/([A-Z0-9]{4})\/export$/.exec(path);
      const result = exportRoom && req.method === 'POST'
        ? await prepareAlbumExport(req, exportRoom[1], url.searchParams)
        : await api(req, path, url.searchParams);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
      return;
    }
    const asset = assets.get(path);
    if (!asset) fail(404, 'Страница не найдена.');
    const content = await readFile(new URL(asset[0], import.meta.url));
    res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(content);
  } catch (error) {
    if (!error.status) console.error(error.message);
    res.writeHead(error.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: error.status ? error.message : 'Ошибка сервера.' }));
  }
}).listen(port, '127.0.0.1', () => {
  console.log('http://localhost:' + port);
  if (botToken && process.env.BOT_POLLING_ENABLED !== 'false') pollTelegram();
});
