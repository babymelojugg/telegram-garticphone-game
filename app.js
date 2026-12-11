import { floodFill, paintDrawing, textSizeOffset, validReplay } from './drawing-replay.mjs';

const screen = document.querySelector('#screen');
const spectatorGuide = document.querySelector('#spectator-guide');
const status = document.querySelector('#status');
const countdownDialog = document.querySelector('#start-countdown');
const startClock = document.querySelector('#start-clock');
const startVotes = document.querySelector('#start-votes');
const countdownVote = document.querySelector('#countdown-vote');
const cancelStart = document.querySelector('#cancel-start');
const tabId = crypto.randomUUID();
let startCloseTimer;
countdownDialog.addEventListener('cancel', event => event.preventDefault());
const telegram = window.Telegram?.WebApp;
const inTelegram = Boolean(telegram?.initData);
const roomCodePattern = /^[A-Z0-9]{4}$/;
let session;
let room;
let screenKey;
let busy = false;
let reviewAlbum = null;
let lastAlbumReveal;
let albumScroll;
let latestAlbum = 0;
let activeDraft;
let drawingShortcut;
let warnedRound;
let lobbyRosterKey;
const openRosters = new Map();
const chatToggle = document.querySelector('#chat-toggle');
const leaveGame = document.querySelector('#leave-game');
leaveGame.onclick = () => act(room?.phase === 'round' && !room.spectator ? confirmLeaveGame : leaveRoom);
document.addEventListener('keydown', event => drawingShortcut?.(event));
const chatUnread = document.querySelector('#chat-unread');
const chatPanel = document.querySelector('#room-chat');
const chatClose = document.querySelector('#chat-close');
const chatLog = document.querySelector('#chat-log');
const chatEmpty = document.querySelector('#chat-empty');
const chatInput = document.querySelector('#chat-input');
const chatSend = document.querySelector('#chat-send');
const emojiToggle = document.querySelector('#chat-emoji-toggle');
const emojiPanel = document.querySelector('#chat-emojis');
const chatToasts = document.querySelector('#chat-toasts');
const toastSetting = document.querySelector('#chat-toast-setting');
const chatTime = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' });
let chatRoom;
let chatGeneration = 0;
let lastMessage = 0;
let unread = 0;
let chatPolling = false;
let chatSynced = false;
let systemNotice;
const pollFailures = new Map();

function updateToastSetting() {
  toastSetting.checked = session?.chatToasts !== false;
}
updateToastSetting();

toastSetting.onchange = async () => {
  const enabled = toastSetting.checked;
  if (!enabled) chatToasts.replaceChildren();
  toastSetting.disabled = true;
  try {
    const result = await request('chat-preferences', { chatToasts: enabled });
    session.chatToasts = result.chatToasts;
  } catch (error) {
    updateToastSetting();
    showStatus(error.status ? error.message : 'Не удалось сохранить настройку чата.');
  } finally {
    toastSetting.disabled = false;
  }
};

function updateChatToggle() {
  chatToggle.setAttribute('aria-label', unread ? 'Чат, непрочитанных: ' + unread : 'Чат');
  chatToggle.title = unread ? 'Чат · ' + unread + ' непрочитанных' : 'Чат';
  chatUnread.hidden = unread === 0;
  chatUnread.textContent = unread > 99 ? '99+' : String(unread);
  chatToggle.setAttribute('aria-expanded', String(!chatPanel.hidden));
}

function showEmojis(open) {
  emojiPanel.hidden = !open;
  emojiToggle.setAttribute('aria-expanded', String(open));
}

function setChatOpen(open, restoreFocus = false) {
  chatPanel.hidden = !open;
  if (open) {
    unread = 0;
    chatToasts.replaceChildren();
    chatLog.scrollTop = chatLog.scrollHeight;
    chatClose.focus({ preventScroll: true });
    refreshChat();
  } else {
    showEmojis(false);
    clearPollFailure('chat-poll');
    if (restoreFocus) chatToggle.focus({ preventScroll: true });
  }
  updateChatToggle();
}

function selectChat(code, generation = 0) {
  const changedRoom = code !== chatRoom;
  if (!changedRoom && generation <= chatGeneration) return;
  chatRoom = code;
  chatGeneration = generation;
  lastMessage = unread = 0;
  chatSynced = false;
  chatToasts.replaceChildren();
  chatToggle.hidden = !code;
  chatLog.replaceChildren(chatEmpty);
  chatEmpty.hidden = false;
  clearPollFailure('chat-poll');
  chatInput.value = '';
  showEmojis(false);
  if (changedRoom) setChatOpen(false);
  else updateChatToggle();
  if (code) refreshChat();
}

function showMessages({ messages, generation = chatGeneration }, code) {
  if (code !== chatRoom || generation < chatGeneration) return;
  selectChat(code, generation);
  const atBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 36;
  let receivedMessage = false;
  for (const message of messages) {
    if (message.id <= lastMessage) continue;
    lastMessage = message.id;
    if (chatSynced && !message.own) receivedMessage = true;
    chatEmpty.hidden = true;
    if (chatPanel.hidden && !message.own) {
      unread++;
      if (toastSetting.checked && chatSynced && !document.hidden) {
        const toast = element('button', '', chatToasts);
        toast.type = 'button';
        toast.className = 'chat-toast';
        toast.onclick = () => setChatOpen(true);
        element('strong', message.name, toast);
        element('p', message.text, toast);
        while (chatToasts.children.length > 3) chatToasts.firstElementChild.remove();
        setTimeout(() => toast.remove(), 4500);
      }
    }
    const entry = element('div', '', chatLog);
    entry.className = message.own ? 'chat-message own' : 'chat-message';
    const meta = element('div', '', entry);
    element('strong', message.name, meta);
    element('time', chatTime.format(message.at), meta).dateTime = new Date(message.at).toISOString();
    element('p', message.text, entry);
  }
  chatSynced = true;
  if (receivedMessage) playSound('message');
  while (chatLog.children.length > 101) chatLog.children[1].remove();
  if (atBottom) chatLog.scrollTop = chatLog.scrollHeight;
  updateChatToggle();
}

async function refreshChat() {
  if (!chatRoom || chatPolling) return;
  chatPolling = true;
  const code = chatRoom;
  try {
    const result = await request(chatPath(code));
    if (code === chatRoom) clearPollFailure('chat-poll');
    showMessages(result, code);
  } catch (error) {
    if (code === chatRoom && !chatPanel.hidden && error.status !== 410) {
      showPollFailure('chat-poll', code, error.status ? error.message : 'Не удалось обновить чат.');
    }
  } finally {
    chatPolling = false;
  }
}

function chatPath(code) {
  return 'rooms/' + code + '/chat?after=' + lastMessage + '&generation=' + chatGeneration;
}

chatToggle.onclick = () => setChatOpen(chatPanel.hidden, true);
chatClose.onclick = () => setChatOpen(false, true);
emojiToggle.onclick = () => showEmojis(emojiPanel.hidden);
for (const [emoji, name] of [
  ['😀', 'Улыбка'], ['😂', 'Смех'], ['🤣', 'Очень смешно'], ['😮', 'Удивление'],
  ['😍', 'Восторг'], ['🤔', 'Задумался'], ['😅', 'Неловко'], ['🎉', 'Праздник'],
  ['👍', 'Нравится'], ['👏', 'Аплодисменты'], ['🔥', 'Огонь'], ['❤️', 'Сердце'],
]) {
  const item = element('button', emoji, emojiPanel);
  item.type = 'button';
  item.setAttribute('aria-label', name);
  item.onclick = () => {
    const start = chatInput.selectionStart;
    const end = chatInput.selectionEnd;
    if (chatInput.value.length - (end - start) + emoji.length > chatInput.maxLength) return;
    chatInput.setRangeText(emoji, start, end, 'end');
    chatInput.focus({ preventScroll: true });
  };
}
chatPanel.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  playFromGesture('close');
  if (!emojiPanel.hidden) {
    showEmojis(false);
    emojiToggle.focus();
  } else setChatOpen(false, true);
});
document.querySelector('#chat-form').onsubmit = async event => {
  event.preventDefault();
  const code = chatRoom;
  const generation = chatGeneration;
  const draft = chatInput.value;
  if (!code || chatSend.disabled) return;
  if (!draft.trim()) {
    showStatus('Напиши сообщение перед отправкой.', 'warning');
    return;
  }
  chatSend.disabled = true;
  try {
    const result = await request(chatPath(code), { text: draft });
    if (code === chatRoom && generation === chatGeneration) {
      chatInput.value = '';
      playSound('confirm');
    }
    showMessages(result, code);
    chatLog.scrollTop = chatLog.scrollHeight;
  } catch (error) {
    if (code === chatRoom && generation === chatGeneration && !handleRoomExpiry(error)) {
      showStatus(error.status ? error.message : 'Не удалось отправить сообщение.');
    }
  } finally {
    chatSend.disabled = false;
  }
};

function updateVisibleViewport() {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale !== 1) return;
  const root = document.documentElement.style;
  root.setProperty('--visible-height', viewport.height + 'px');
  root.setProperty('--keyboard-bottom', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px');
}
window.visualViewport?.addEventListener('resize', updateVisibleViewport);
window.visualViewport?.addEventListener('scroll', updateVisibleViewport);
updateVisibleViewport();
let audio;
let audioOutput;
let sound = sessionStorage.getItem('sound') !== 'off';
const soundButton = document.querySelector('#sound');
const soundCues = {
  click: [[523, 0, .075, .035]],
  select: [[587, 0, .09, .043], [784, .035, .105, .025]],
  open: [[440, 0, .10, .04], [659, .055, .14, .035]],
  close: [[587, 0, .08, .036], [440, .045, .105, .027]],
  confirm: [[523, 0, .14, .046], [659, .045, .17, .036], [784, .10, .19, .034]],
  message: [[659, 0, .12, .042], [880, .06, .16, .028]],
  error: [[392, 0, .13, .045], [330, .065, .18, .035]],
  count: [[440, 0, .15, .054]],
  lastCount: [[554, 0, .18, .057]],
  start: [[523, 0, .16, .06], [659, .055, .20, .048], [1047, .12, .23, .032]],
  round: [[440, 0, .17, .047], [659, .075, .20, .038]],
  frame: [[698, 0, .13, .04], [880, .05, .13, .02]],
  urgent: [[698, 0, .14, .065], [932, .08, .18, .04]],
  finish: [[523, 0, .21, .05], [659, .075, .23, .04], [784, .15, .25, .038], [1047, .22, .27, .026]],
};
const lastSoundAt = new Map();
chatClose.dataset.sound = 'close';
function unlockAudio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio || !sound) return;
  if (!audio) {
    try { audio = new Audio(); } catch { return; }
    audioOutput = audio.createGain();
    audioOutput.connect(audio.destination);
  }
  return audio.state === 'running' ? Promise.resolve() : audio.resume();
}

function playSound(name, soundToggle = false) {
  if ((!sound && !soundToggle) || document.hidden || audio?.state !== 'running') return;
  const time = audio.currentTime;
  if (!soundToggle && time - (lastSoundAt.get(name) ?? -Infinity) < .065) return;
  lastSoundAt.set(name, time);
  for (const [frequency, delay, duration, level] of soundCues[name]) {
    const note = audio.createOscillator();
    const volume = audio.createGain();
    const start = time + delay;
    const end = start + duration;
    note.frequency.value = frequency;
    volume.gain.setValueAtTime(.0001, start);
    volume.gain.linearRampToValueAtTime(level, start + .018);
    volume.gain.exponentialRampToValueAtTime(.0001, end);
    note.connect(volume).connect(soundToggle ? audio.destination : audioOutput);
    note.onended = () => { note.disconnect(); volume.disconnect(); };
    note.start(start);
    note.stop(end);
  }
}

function playFromGesture(name) {
  unlockAudio()?.then(() => { if (name) playSound(name); }).catch(() => {});
}

document.addEventListener('click', event => {
  const control = event.target.closest('button, summary, a');
  if (!control || control === soundButton || control.disabled || control.type === 'submit') return;
  let cue = control.dataset.sound || 'click';
  if (control.matches('summary')) cue = control.parentElement.open ? 'close' : 'open';
  if (control === chatToggle) cue = chatPanel.hidden ? 'open' : 'close';
  if (control === emojiToggle) cue = emojiPanel.hidden ? 'open' : 'close';
  playFromGesture(cue);
}, true);
document.addEventListener('change', event => {
  if (event.target.matches('select, input[type="radio"], input[type="checkbox"], input[type="color"], input[type="range"]')) {
    playFromGesture('select');
  }
}, true);
document.addEventListener('submit', event => playFromGesture(event.target.id === 'chat-form' ? null : 'click'), true);
function updateSound() {
  soundButton.title = sound ? 'Звук включён' : 'Звук выключен';
  soundButton.setAttribute('aria-pressed', String(sound));
}
soundButton.onclick = () => {
  const ready = sound ? unlockAudio() : undefined;
  sound = !sound;
  sessionStorage.setItem('sound', sound ? 'on' : 'off');
  if (audioOutput) {
    audioOutput.gain.setTargetAtTime(sound ? 1 : 0, audio.currentTime, .015);
  }
  (ready || unlockAudio())?.then(() => playSound('select', true)).catch(() => {});
  if (!sound) window.speechSynthesis?.cancel();
  updateSound();
};
updateSound();

function element(tag, value, parent = screen) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  parent.append(node);
  return node;
}

function gameNote(text, parent, tone = 'quiet') {
  const note = element('p', text, parent);
  note.className = 'game-note';
  note.dataset.tone = tone;
  return note;
}

async function request(path, body) {
  const token = session?.token;
  const headers = { 'X-Game-Tab': tabId };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.error), {
      status: response.status,
      expiredToken: path !== 'login' && response.status === 401 ? token : undefined,
    });
  }
  return result;
}

function clearStatus(source) {
  if (source && systemNotice?.dataset.source !== source) return;
  systemNotice?.remove();
  systemNotice = undefined;
}

function showStatus(message, kind = 'error', source = 'action') {
  clearStatus();
  if (kind === 'error' && source === 'action') playSound('error');
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  let region = status;
  if (dialog) {
    region = dialog.querySelector('.system-notices');
    if (!region) {
      region = element('div', '', dialog);
      region.className = 'system-notices';
      region.setAttribute('role', 'status');
      region.setAttribute('aria-atomic', 'true');
    }
  }
  const duration = kind === 'notice' ? 2700 : kind === 'warning' ? 5000 : 4000;
  const toast = document.createElement('span');
  toast.textContent = message;
  toast.dataset.kind = kind;
  toast.dataset.source = source;
  toast.style.setProperty('--status-duration', duration + 'ms');
  // Append after the live region is in the document, including when a dialog has just opened.
  systemNotice = toast;
  requestAnimationFrame(() => {
    if (systemNotice !== toast) return;
    if (!region.isConnected || (dialog && !dialog.open)) {
      clearStatus();
      return;
    }
    region.append(toast);
    setTimeout(() => { if (systemNotice === toast) clearStatus(); }, duration);
  });
}

function showPollFailure(source, code, message) {
  const previous = pollFailures.get(source);
  if (previous?.code === code && previous.message === message) return;
  pollFailures.set(source, { code, message });
  if (!systemNotice) showStatus(message, 'warning', source);
}

function clearPollFailure(source) {
  pollFailures.delete(source);
  clearStatus(source);
}

function handleRoomExpiry(error, knownRoom = false) {
  if (error.status !== 410 && !(knownRoom && error.status === 404)) return false;
  document.querySelector('dialog.album-export[open]')?.close();
  display(null);
  const message = error.status === 410 ? error.message : 'Комната больше недоступна. Создайте или зайдите в новую комнату';
  showStatus(message, 'warning');
  return true;
}

async function recoverSession(error) {
  if (!error.expiredToken || session?.token !== error.expiredToken) return false;
  session = null;
  try {
    await initialize();
    if (room) showStatus('Подключение восстановлено.', 'notice');
  } catch (retryError) {
    display(null);
    showStatus(retryError.status === 401
      ? 'Сессия истекла. Открой игру заново из Telegram.'
      : 'Не удалось восстановить подключение. Попробуй войти ещё раз.');
  }
  return true;
}

async function act(task) {
  if (busy) return;
  busy = true;
  clearStatus();
  try { await task(); }
  catch (error) {
    if (!handleRoomExpiry(error, Boolean(room)) && !await recoverSession(error)) showStatus(error.status ? error.message :
      'Не удалось выполнить действие. Попробуй ещё раз.');
  }
  finally { busy = false; }
}

function button(label, task, parent = screen) {
  const node = element('button', label, parent);
  node.type = 'button';
  node.onclick = () => act(task);
  return node;
}

function display(nextRoom) {
  if (room && nextRoom?.code === room.code) {
    if (nextRoom.phase === 'results') {
      if (nextRoom.canReset && (room.phase !== 'results' || !room.canReset)) playSound('finish');
      else if (room.phase !== 'results' || nextRoom.step !== room.step) playSound('frame');
    } else if (nextRoom.phase === 'round' && room.phase === 'round' && nextRoom.round !== room.round) {
      playSound('round');
    } else if (nextRoom.phase === 'lobby' && (room.phase !== 'lobby' || nextRoom.spectator !== room.spectator)) {
      playSound('confirm');
    }
  }
  if (nextRoom?.code !== room?.code || nextRoom?.game !== room?.game || nextRoom?.phase !== 'results') {
    reviewAlbum = null;
    latestAlbum = 0;
  }
  if (nextRoom?.phase === 'results') {
    latestAlbum = Math.max(latestAlbum, Math.floor(nextRoom.step / nextRoom.rounds));
  }
  room = nextRoom;
  const inRound = room?.phase === 'round';
  const albumFinished = room?.phase === 'results' && room.step === room.players.length * room.rounds - 1;
  leaveGame.disabled = room?.phase === 'countdown';
  leaveGame.hidden = !(room?.phase === 'lobby' || leaveGame.disabled || inRound || room?.spectator || albumFinished);
  leaveGame.title = inRound && !room.spectator ? 'Выйти из партии' : 'К комнатам';
  leaveGame.setAttribute('aria-label', leaveGame.title);
  if (room?.phase !== 'results') {
    lastAlbumReveal = albumScroll = undefined;
  }
  if (!room || room.phase !== 'round' || room.round % 2 === 0 || room.spectator) {
    try { sessionStorage.removeItem('drawing-draft'); } catch {}
  }
  selectChat(room?.code, room?.chatGeneration);
  if (room) sessionStorage.setItem('room', room.code);
  else sessionStorage.removeItem('room');
  render();
  if (room) updateParticipantLists();
  if (room?.phase === 'lobby' || room?.phase === 'countdown') {
    updateLobbyRoster();
    updateLobbySettings();
    updateStartControls();
  }
  if (room?.phase === 'countdown') {
    if (startCloseTimer) {
      clearTimeout(startCloseTimer);
      startCloseTimer = undefined;
    }
    if (!countdownDialog.open) {
      startClock.textContent = '';
      countdownDialog.showModal();
    }
    updateClock();
  } else if (countdownDialog.open) {
    if (room?.phase === 'round') {
      startVotes.hidden = countdownVote.hidden = cancelStart.hidden = true;
      setStartClock(0);
      startCloseTimer ||= setTimeout(() => {
        countdownDialog.close();
        startCloseTimer = undefined;
      }, 260);
    } else {
      clearTimeout(startCloseTimer);
      startCloseTimer = undefined;
      countdownDialog.close();
    }
  }
  updateReviewNavigation();
}

function updateReviewNavigation() {
  const picker = document.querySelector('#album-picker');
  if (picker && room?.phase === 'results') {
    picker.parentElement.hidden = latestAlbum === 0;
    for (let index = picker.options.length; index <= latestAlbum; index++) {
      picker.add(new Option((index + 1) + '. ' + room.chains[index][0].author, String(index)));
    }
    picker.value = String(reviewAlbum ?? Math.floor(room.step / room.rounds));
  }
  if (reviewAlbum === null) return;
  const next = document.querySelector('#next-reviewed-album');
  if (next) next.hidden = reviewAlbum + 1 >= latestAlbum;
  const advance = document.querySelector('#advance-live-album');
  if (advance) advance.disabled = room.step >= room.players.length * room.rounds - 1;
}

async function join(code) {
  const normalized = code.trim().toUpperCase();
  if (!roomCodePattern.test(normalized)) {
    showStatus('Введи код из четырёх латинских букв и цифр.', 'warning');
    return;
  }
  display(await request('rooms/' + normalized + '/join', {}));
}

async function leaveRoom() {
  await request('rooms/' + room.code + '/leave-room', {});
  display(null);
}

function showRoomMenu() {
  const home = element('div');
  home.className = 'room-home';
  const menu = element('div', '', home);
  menu.className = 'lobby-card room-menu';
  button('Создать комнату', async () => display(await request('rooms', {})), menu).className = 'start-game';
  const form = element('form', '', menu);
  form.className = 'room-join';
  form.noValidate = true;
  const label = element('label', 'Код комнаты', form);
  label.htmlFor = 'room-code';
  const row = element('div', '', form);
  const input = element('input', '', row);
  input.id = 'room-code';
  input.placeholder = 'J1D4';
  input.required = true;
  input.maxLength = 4;
  input.pattern = roomCodePattern.source;
  input.autocomplete = 'off';
  input.autocapitalize = 'characters';
  input.spellcheck = false;
  input.setAttribute('autocorrect', 'off');
  input.oninput = () => { input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  element('button', 'Подключиться к комнате', row).type = 'submit';
  form.onsubmit = event => {
    event.preventDefault();
    act(() => join(input.value));
  };
  showRules(home);
}

function render() {
  const lobbyVisible = room?.phase === 'lobby' || room?.phase === 'countdown';
  let key = session ? 'home' : 'login';
  if (room) {
    // A role change only updates the participant list during a round.
    const view = room.phase === 'round'
      ? [room.round, room.submitted, room.spectator]
      : [room.host, room.spectator, room.album?.mode, room.albumClosesAt,
        reviewAlbum === null ? room.step : 'review:' + reviewAlbum];
    key = [room.code, room.game, room.phase, ...view].join('/');
  }
  if (key === screenKey) return;
  screenKey = key;
  activeDraft = undefined;
  drawingShortcut = undefined;
  if (inTelegram && telegram.isVersionAtLeast?.('7.7')) {
    if (room?.phase === 'round' && room.round % 2 && !room.submitted && !room.spectator) telegram.disableVerticalSwipes();
    else telegram.enableVerticalSwipes();
  }
  window.speechSynthesis?.cancel();
  document.body.dataset.phase = room?.phase || '';
  const previousFeed = screen.querySelector('.comic-live');
  if (previousFeed && room?.phase === 'results') {
    albumScroll = { key: previousFeed.dataset.key, top: previousFeed.scrollTop,
      follow: previousFeed.dataset.follow === 'true' };
  }
  screen.replaceChildren();
  screen.classList.toggle('room-home-screen', Boolean(session && !room));
  screen.classList.toggle('lobby-screen', lobbyVisible);
  screen.classList.toggle('round-screen', room?.phase === 'round');
  const spectatingRound = room?.phase === 'round' && room.spectator;
  spectatorGuide.hidden = !spectatingRound;
  screen.parentElement.classList.toggle('spectator-stack', spectatingRound);
  if (!spectatingRound) spectatorGuide.replaceChildren();
  if (!session) {
    if (inTelegram) {
      button('Войти через Telegram', initialize);
    } else {
      element('h2', 'Открой игру в Telegram');
      element('p', 'Запусти Mini App из личного чата с ботом или по ссылке в беседе.');
    }
    return;
  }
  if (!room) {
    showRoomMenu();
    return;
  }
  if (lobbyVisible) {
    showLobby();
    return;
  }
  if (room.phase === 'results') {
    showResults(room.chains);
    return;
  }
  const roundBar = element('div');
  roundBar.className = 'round-bar';
  const roundHeader = element('div', '', roundBar);
  roundHeader.className = 'round-header';
  const roundMeta = element('div', '', roundHeader);
  roundMeta.className = 'round-meta';
  const roundTimer = element('div', '', roundMeta);
  roundTimer.className = 'round-timer';
  element('output', '', roundTimer).id = 'clock';
  const meter = element('progress', '', roundTimer);
  meter.max = room.rules.seconds;
  meter.setAttribute('aria-label', 'Осталось времени');
  element('h2', 'Раунд ' + (room.round + 1) + ' из ' + room.rounds, roundMeta).className = 'round-label';
  const roundProgress = element('div', '', roundHeader);
  roundProgress.className = 'round-progress';
  element('span', '', roundProgress).id = 'round-ready';
  element('span', '', roundProgress).id = 'round-skipped';
  showParticipantLists(roundHeader, 'round');
  if (spectatingRound) {
    updateClock();
    element('p', 'Готовые рисунки и фразы откроются в альбомах.').className = 'spectator-round-note';
    if (!spectatorGuide.firstElementChild) showRules(spectatorGuide);
    return;
  }
  if (room.submitted) {
    const waiting = element('div');
    waiting.className = 'waiting-card';
    element('span', '✓', waiting).className = 'waiting-check';
    element('h3', 'Ход принят', waiting);
    element('p', 'Ждём остальных игроков', waiting);
    button('Изменить ход', async () => {
      const { code, round, game } = room;
      display(await request('rooms/' + code + '/edit-move', { round, game }));
    }, waiting);
    const progress = element('progress', '', waiting);
    progress.id = 'waiting-progress';
    progress.setAttribute('aria-label', 'Сданные ходы');
    element('span', '', waiting).id = 'waiting-count';
    updateClock();
    return;
  }
  updateClock();
  const drawing = room.round % 2 === 1;
  const stage = element('div');
  stage.className = drawing ? 'draw-stage' : 'writing-stage';
  const round = room.round;
  const game = room.game;
  async function submit(value, replay) {
    const result = await request('rooms/' + room.code + '/move', { value, round, game, replay });
    if (result.phase === 'round' && result.round === round) playSound('confirm');
    display(result);
  }
  if (drawing) {
    const prompt = element('div', '', stage);
    prompt.className = 'draw-prompt';
    element('h3', 'Нарисуй фразу', prompt);
    if (room.prompt) showMove(room.prompt, prompt);
    drawingPad(submit, stage);
  } else {
    if (room.round === 0) {
      const sticker = element('div', '', stage);
      sticker.className = 'writing-sticker';
      sticker.setAttribute('aria-hidden', 'true');
      element('span', '✧', sticker).className = 'sticker-spark';
      const phone = element('span', '', sticker);
      phone.className = 'sticker-phone';
      element('span', '', phone).className = 'sticker-face';
      element('span', '✎', sticker).className = 'sticker-pencil';
    }
    const instruction = element('h3',
      room.round === 0 ? 'Придумай фразу для рисунка' : 'Опиши рисунок одной фразой', stage);
    instruction.id = 'phrase-instruction';
    if (room.prompt) showMove(room.prompt, stage);
    const entry = element('form', '', stage);
    entry.className = 'phrase-entry';
    entry.noValidate = true;
    const input = element('textarea', '', entry);
    input.setAttribute('aria-labelledby', instruction.id);
    input.maxLength = 240;
    input.rows = 2;
    input.required = true;
    const draftKey = [room.code, game, round].join('/');
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem('round-text')); } catch {}
    input.value = saved?.key === draftKey ? saved.value : room.draft?.value ?? room.editDraft?.value ?? '';
    input.placeholder = room.round === 0 ? 'Например, осьминог чинит велосипед' : 'Что происходит на рисунке?';
    const send = element('button', 'Сдать фразу', entry);
    send.type = 'submit';
    send.className = 'start-game';
    entry.onsubmit = event => {
      event.preventDefault();
      if (!input.value.trim()) {
        showStatus('Введи фразу перед сдачей хода.', 'warning');
        return;
      }
      act(() => submit(input.value));
    };
    input.oninput = () => {
      sessionStorage.setItem('round-text', JSON.stringify({ key: draftKey, value: input.value }));
      markDraft();
    };
    input.onkeydown = event => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      entry.requestSubmit();
    };
    trackDraft(() => ({ value: input.value.trim() }));
  }
}

function trackDraft(read) {
  activeDraft = { key: [room.code, room.game, room.round].join('/'), code: room.code,
    game: room.game, round: room.round, read, dirty: false, saving: false, final: false, lastSave: 0 };
}

function markDraft() {
  if (activeDraft) activeDraft.dirty = true;
}

function syncDraft(seconds, flush = false) {
  const draft = activeDraft;
  if (!draft || room.submitted || room.spectator || draft.final || busy) return;
  const final = seconds === 0;
  if (!final && (!draft.dirty || draft.saving || (!flush && Date.now() - draft.lastSave < 1400))) return;
  if (final && draft.saving) return;
  const data = draft.read(final || flush);
  if (!data) return;
  draft.dirty = false;
  draft.saving = true;
  draft.final = final;
  draft.lastSave = Date.now();
  request('rooms/' + draft.code + (final && data.value ? '/move' : '/draft'), { game: draft.game, round: draft.round, ...data })
    .then(result => { if (final && data.value && activeDraft === draft) display(result); })
    .catch(error => {
      if (error.status === 409) return;
      draft.dirty = true;
      draft.final = false;
    }).finally(() => { draft.saving = false; });
}

function leavingDraft() {
  const draft = activeDraft;
  if (!draft) return {};
  const data = draft.read(true);
  return data ? { game: draft.game, round: draft.round, ...data } : {};
}

function confirmLeaveGame() {
  const dialog = element('dialog');
  dialog.className = 'start-warning small-group-dialog';
  dialog.setAttribute('aria-labelledby', 'leave-game-title');
  element('h2', 'Выйти из партии?', dialog).id = 'leave-game-title';
  element('p', 'Сданные ходы и заполненный черновик сохранятся. Следующие ходы будут пропущены, а ты останешься зрителем.', dialog);
  const actions = element('div', '', dialog);
  actions.className = 'controls';
  const stay = button('Продолжить играть', () => dialog.close(), actions);
  button('Выйти и наблюдать', async () => {
    dialog.close();
    display(await request('rooms/' + room.code + '/leave-game', leavingDraft()));
  }, actions);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  stay.focus();
}

function showLobby() {
  const countingDown = room.phase === 'countdown';
  const heading = element('div');
  heading.className = 'room-heading';
  const code = element('div', '', heading);
  code.className = 'room-code';
  element('span', 'Код комнаты', code);
  button(room.code, async () => {
    await navigator.clipboard.writeText(room.code);
    showStatus('Код комнаты скопирован.', 'notice');
  }, code).title = 'Скопировать код комнаты';
  const grid = element('div');
  grid.className = 'lobby-grid';
  const sidebar = element('div', '', grid);
  sidebar.className = 'lobby-sidebar';
  const people = element('div', '', sidebar);
  people.className = 'lobby-card';
  showParticipantLists(people, 'lobby');
  const smallGroup = element('div', '', people);
  smallGroup.id = 'lobby-small';
  smallGroup.className = 'small-group-note';
  element('span', '!', smallGroup).setAttribute('aria-hidden', 'true');
  element('strong', 'Лучше играть вчетвером или больше.', smallGroup);
  if (!countingDown && room.spectator) {
    const seat = button('Перейти в игроки', () => join(room.code), people);
    seat.id = 'lobby-take-seat';
    seat.className = 'spectate-button';
    gameNote('Все места заняты', people).id = 'lobby-full';
  } else if (!countingDown) {
    button('Перейти в зрители', async () => {
      display(await request('rooms/' + room.code + '/spectate', {}));
    }, people).className = 'spectate-button';
  }
  if (room.host && !countingDown) {
    const transfer = element('div', '', people);
    transfer.id = 'host-transfer';
    const label = element('label', 'Передача роли', transfer);
    label.htmlFor = 'host-transfer-player';
    const dropdown = element('div', '', transfer);
    dropdown.className = 'setting-dropdown';
    const select = element('select', '', dropdown);
    select.id = 'host-transfer-player';
    const apply = button('Передать роль', async () => {
      if (!select.value) return;
      display(await request('rooms/' + room.code + '/transfer-host', { target: select.value }));
    }, transfer);
    apply.className = 'game-command';
    apply.disabled = true;
    select.onchange = () => { apply.disabled = !select.value; };
  }
  lobbyRosterKey = null;

  showRules(sidebar);
  const play = element('div', '', grid);
  play.className = 'lobby-card lobby-settings';
  element('h2', 'Настройки партии', play);
  let fields = element('div', '', play);
  fields.className = 'rule-fields';
  function setting(label, name, choices) {
    const field = element('div', '', fields);
    field.className = 'setting-row';
    const labelElement = element(choices.length === 2 ? 'span' : 'label', label, field);
    labelElement.id = 'setting-label-' + name;
    if (choices.length === 2) {
      const options = element('div', '', field);
      options.className = 'setting-segments';
      options.setAttribute('role', 'radiogroup');
      options.setAttribute('aria-labelledby', labelElement.id);
      for (const [value, description] of choices) {
        const option = element('label', '', options);
        const radio = element('input', '', option);
        radio.type = 'radio';
        radio.name = 'setting-' + name;
        radio.value = value;
        radio.dataset.setting = name;
        radio.disabled = !room.host || countingDown;
        radio.onchange = () => saveLobbySetting(name, radio.value);
        element('span', description, option);
      }
      return;
    }
    const dropdown = element('span', '', field);
    dropdown.className = 'setting-dropdown';
    const select = element('select', '', dropdown);
    select.id = 'setting-' + name;
    labelElement.htmlFor = select.id;
    select.dataset.setting = name;
    select.disabled = !room.host || countingDown;
    for (const [value, description] of choices) {
      element('option', description, select).value = value;
    }
    select.onchange = () => saveLobbySetting(name, select.value);
  }
  setting('Время на ход', 'seconds', [[45, '45 секунд'], [90, '90 секунд'], [150, '150 секунд']]);
  setting('Ходы в цепочке', 'turns', [[0, 'По числу игроков'], [3, 'До 3 ходов'], [5, 'До 5 ходов']]);
  element('h3', 'Показ альбомов', play);
  fields = element('div', '', play);
  fields.className = 'rule-fields';
  setting('Режим показа', 'mode', [['auto', 'Авто'], ['manual', 'Вручную']]);
  setting('Озвучка фраз', 'speech', [[false, 'Выкл.'], [true, 'Вкл.']]);
  setting('Порядок показа', 'order', [['forward', 'С начала'], ['reverse', 'С конца']]);
  setting('Анимация финала', 'animate', [[false, 'Выкл.'], [true, 'Вкл.']]);
  updateLobbySettings();

  const actions = element('div');
  actions.className = 'lobby-actions';
  const canVote = !countingDown && !room.spectator && !room.host;
  if (canVote) {
    const votes = element('span', '', actions);
    votes.id = 'lobby-votes';
    votes.setAttribute('aria-live', 'polite');
  }
  const buttons = element('div', '', actions);
  buttons.className = 'lobby-buttons';
  if (canVote) {
    const vote = button('Поставить голос', toggleStartVote, buttons);
    vote.id = 'lobby-vote-button';
    vote.className = 'game-command';
  }
  if (session.inviteLink) {
    const inviteButton = button('', async () => {
      const link = new URL(session.inviteLink);
      link.searchParams.set('startapp', room.code);
      const share = new URL('https://t.me/share/url');
      share.searchParams.set('url', link.href);
      share.searchParams.set('text', 'Заходи в «Испорченный телефон»! Код комнаты ' + room.code);
      telegram.openTelegramLink(share.href);
    }, buttons);
    inviteButton.className = 'game-command';
    element('span', '', inviteButton).className = 'invite-symbol';
    element('span', 'Пригласить', inviteButton);
  }
  if (room.host && !countingDown) {
    const start = button('', async () => {
      if (room.players.length < 4) {
        const warning = element('dialog');
        warning.className = 'start-warning small-group-dialog';
        warning.setAttribute('aria-labelledby', 'small-group-title');
        warning.setAttribute('aria-describedby', 'small-group-description');
        const badge = element('span', '!', warning);
        badge.className = 'small-group-badge';
        badge.setAttribute('aria-hidden', 'true');
        element('h2', 'Начать небольшой компанией?', warning).id = 'small-group-title';
        element('p', 'Лучше играть вчетвером или больше. Продолжить с текущим составом?', warning)
          .id = 'small-group-description';
        const choices = element('div', '', warning);
        choices.className = 'controls';
        button('Подождать', () => warning.close(), choices);
        button('Всё равно начать', async () => {
          warning.close();
          display(await request('rooms/' + room.code + '/start', { confirmSmall: true }));
        }, choices).className = 'start-game';
        warning.onclose = () => warning.remove();
        warning.showModal();
        playSound('open');
      } else {
        display(await request('rooms/' + room.code + '/start', {}));
      }
    }, buttons);
    start.className = 'game-command lobby-start';
    start.setAttribute('aria-label', 'Начать игру');
    element('span', '', start).className = 'play-symbol';
    element('span', 'Начать игру', start);
  }
  updateLobbyRoster();
}

async function toggleStartVote() {
  display(await request('rooms/' + room.code + '/vote', { vote: !room.voted }));
}

countdownVote.onclick = () => act(toggleStartVote);
cancelStart.onclick = () => act(async () => display(await request('rooms/' + room.code + '/cancel-start', {})));

function updateStartControls() {
  const voting = room.startMode === 'vote';
  const label = room.voted ? 'Снять голос' : 'Поставить голос';
  const count = 'Голоса за старт: ' + room.voteCount + ' из ' + room.votesNeeded + ' нужных';
  const lobbyButton = document.querySelector('#lobby-vote-button');
  const lobbyVotes = document.querySelector('#lobby-votes');
  if (lobbyButton) {
    lobbyButton.hidden = lobbyVotes.hidden = room.players.length < 4;
    lobbyButton.textContent = label;
    lobbyButton.setAttribute('aria-pressed', String(room.voted));
    if (lobbyVotes.textContent !== count) lobbyVotes.textContent = count;
  }
  startVotes.hidden = !voting;
  countdownVote.hidden = !voting || room.spectator || room.host;
  cancelStart.hidden = !room.startsAt || !room.host;
  if (voting) {
    if (startVotes.textContent !== count) startVotes.textContent = count;
    countdownVote.textContent = label;
    countdownVote.setAttribute('aria-pressed', String(room.voted));
  }
}

function updateLobbySettings() {
  for (const input of screen.querySelectorAll('[data-setting]')) {
    const value = String(room.rules[input.dataset.setting]);
    if (input.type === 'radio') input.checked = input.value === value;
    else input.value = value;
  }
}

function saveLobbySetting(name, selected) {
  if (busy) {
    updateLobbySettings();
    return;
  }
  act(async () => {
    const current = room.rules[name];
    const value = typeof current === 'boolean' ? selected === 'true' :
      typeof current === 'number' ? Number(selected) : selected;
    try {
      display(await request('rooms/' + room.code + '/rules', { ...room.rules, [name]: value }));
    } finally {
      updateLobbySettings();
    }
  });
}

function showRules(sidebar) {
  const slides = [
    ['Общайтесь как удобно', 'Пишите в чат игры или в беседу Telegram. Если хочется поговорить, созвонитесь.', 'chat'],
    ['Придумай фразу', 'Напиши короткую сцену, которую будет весело нарисовать.', 'phrase'],
    ['Нарисуй сцену', 'Тебе выпадет чужая фраза. Покажи на холсте, что в ней происходит.', 'draw'],
    ['Подпиши рисунок', 'Опиши, что видишь. Исходная фраза на этом ходу скрыта.', 'caption'],
    ['Откройте альбомы', 'В финале посмотрите всю цепочку и сравните, с чего она началась и чем закончилась.', 'album'],
  ];
  let index = 0;
  const card = element('aside', '', sidebar);
  card.className = 'lobby-card how-to-play';
  element('h2', 'Как играть', card);
  const content = element('div', '', card);
  content.className = 'rules-slide';
  content.setAttribute('aria-live', 'polite');
  const illustration = element('div', '', content);
  illustration.className = 'rules-illustration';
  illustration.setAttribute('aria-hidden', 'true');
  const artwork = element('img', '', illustration);
  artwork.alt = '';
  const captions = element('div', '', content);
  captions.className = 'rules-captions';
  const slideCaptions = slides.map(([heading, copy]) => {
    const caption = element('div', '', captions);
    element('h3', heading, caption);
    element('p', copy, caption);
    return caption;
  });
  const nav = element('div', '', card);
  nav.className = 'rules-navigation';
  function control(name, action) {
    const key = element('button', '', nav);
    key.type = 'button';
    key.setAttribute('aria-label', name);
    key.onclick = action;
    return key;
  }
  control('Предыдущий слайд', () => show(index - 1)).className = 'rules-arrow previous';
  const dots = slides.map(([heading], i) => control(heading, () => show(i)));
  control('Следующий слайд', () => show(index + 1)).className = 'rules-arrow';
  function show(next) {
    index = (next + slides.length) % slides.length;
    const artworkName = slides[index][2];
    artwork.src = '/rules-' + artworkName + '.png';
    slideCaptions.forEach((caption, i) => caption.toggleAttribute('data-current', i === index));
    dots.forEach((dot, i) => dot.setAttribute('aria-current', String(i === index)));
  }
  show(0);
}

function updateLobbyRoster() {
  const key = JSON.stringify(room.roster);
  if (key === lobbyRosterKey) return;
  lobbyRosterKey = key;
  if (!document.querySelector('#lobby-small')) return;
  document.querySelector('#lobby-small').hidden = room.players.length >= 4;
  const seat = document.querySelector('#lobby-take-seat');
  const full = document.querySelector('#lobby-full');
  if (seat && full) {
    seat.hidden = room.players.length >= 12;
    full.hidden = !seat.hidden;
  }
  const transfer = document.querySelector('#host-transfer');
  if (transfer) {
    const select = transfer.querySelector('select');
    const selection = select.value;
    const candidates = room.roster.filter(player => player.hostTarget);
    transfer.hidden = !candidates.length;
    const candidateKey = JSON.stringify(candidates.map(player => [player.hostTarget, player.name]));
    if (transfer.dataset.candidates === candidateKey) return;
    transfer.dataset.candidates = candidateKey;
    select.replaceChildren(new Option('Выбери игрока', ''));
    for (const player of candidates) select.add(new Option(player.name, player.hostTarget));
    if (candidates.some(player => player.hostTarget === selection)) select.value = selection;
    transfer.querySelector('button').disabled = !select.value;
  }
}

function showParticipantLists(parent, scope) {
  const panel = element('div', '', parent);
  panel.className = 'participant-lists participant-' + scope;
  for (const type of ['players', 'watchers']) {
    const details = element('details', '', panel);
    const key = scope + ':' + type;
    details.dataset.participants = type;
    details.dataset.scope = scope;
    details.open = openRosters.get(key) ??
      (type === 'players' && scope !== 'round' && !matchMedia('(max-width: 650px)').matches);
    details.ontoggle = () => {
      openRosters.set(key, details.open);
      if (scope === 'round' && details.open) {
        for (const other of panel.querySelectorAll('details[open]')) {
          if (other !== details) other.open = false;
        }
      }
    };
    element('summary', '', details);
    const listFrame = element('div', '', details);
    listFrame.className = 'roster-frame';
    listFrame.hidden = true;
    element('ul', '', listFrame).className = 'roster';
    gameNote(type === 'players' ? 'Пока нет игроков' : 'Пока нет зрителей', details, 'empty');
  }
  updateParticipantLists();
  return panel;
}

function updateParticipantLists() {
  for (const details of screen.querySelectorAll('[data-participants]')) {
    const players = details.dataset.participants === 'players';
    const roster = players ? room.roster : (room.watchers || []);
    const key = JSON.stringify(roster);
    if (key === details.dataset.rosterKey) continue;
    details.dataset.rosterKey = key;
    const count = roster.length + (players && details.dataset.scope === 'lobby' ? '/12' : '');
    details.querySelector('summary').textContent = (players ? 'Игроки' : 'Зрители') + ' · ' + count;
    fillRoster(details.querySelector('.roster'), roster);
    details.querySelector('.roster-frame').hidden = !roster.length;
    details.querySelector('.game-note').hidden = roster.length > 0;
  }
}

function fillRoster(list, roster) {
  const scrollTop = list.scrollTop;
  list.replaceChildren();
  const albumIndex = room?.phase === 'results' ? reviewAlbum ?? Math.floor(room.step / room.rounds) : -1;
  for (const player of roster) {
    const row = element('li', '', list);
    if (player.albumOwner === albumIndex) row.classList.add('album-owner');
    showAvatar(player, row);
    const name = element('span', '', row);
    name.className = 'roster-name';
    const nickname = element('strong', player.name, name);
    nickname.title = player.name;
    nickname.classList.toggle('single-word', !/\s/.test(player.name.trim()));
    if (player.voted) {
      const vote = element('span', '', name);
      vote.className = 'roster-vote';
      vote.title = 'За старт';
      vote.setAttribute('role', 'img');
      vote.setAttribute('aria-label', 'За старт');
    }
    if (player.host) {
      const badge = element('span', '', row);
      badge.className = 'host-tag';
      badge.title = 'Ведущий';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Ведущий');
      const star = document.createElementNS(svg.namespaceURI, 'path');
      star.setAttribute('d', 'm12 2.8 2.7 5.6 6.2.9-4.5 4.4 1.1 6.2-5.5-2.9-5.5 2.9 1.1-6.2L3 9.3l6.3-.9z');
      svg.append(star);
      badge.append(svg);
    }
    if (typeof player.turnSubmitted === 'boolean') {
      const label = player.turnSubmitted ? 'Ход сдан' : 'Ход ещё не сдан';
      const turn = element('span', player.turnSubmitted ? '✓' : '…', row);
      turn.className = 'roster-turn';
      turn.dataset.submitted = String(player.turnSubmitted);
      turn.setAttribute('role', 'img');
      turn.setAttribute('aria-label', label);
    }
  }
  list.scrollTop = scrollTop;
}

function showAvatar({ name, photo, self }, parent) {
  const shell = element('span', '', parent);
  shell.className = 'avatar-shell';
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0] || '').join('').toUpperCase();
  const avatar = element('span', initials, shell);
  avatar.className = 'avatar';
  avatar.setAttribute('aria-hidden', 'true');
  if (photo) {
    const img = element('img', '', avatar);
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => img.remove();
    img.src = photo;
  }
  if (self) {
    const badge = element('span', '', shell);
    badge.className = 'avatar-self';
    badge.title = 'Это ты';
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', 'Это ты');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const head = document.createElementNS(svg.namespaceURI, 'circle');
    head.setAttribute('cx', '8');
    head.setAttribute('cy', '5');
    head.setAttribute('r', '2.5');
    const shoulders = document.createElementNS(svg.namespaceURI, 'path');
    shoulders.setAttribute('d', 'M3 13v-1a5 4 0 0 1 10 0v1z');
    svg.append(head, shoulders);
    badge.append(svg);
  }
}

function showResults(chains) {
  const length = room.rounds;
  const liveIndex = Math.floor(room.step / length);
  const reviewing = reviewAlbum !== null;
  const finished = !reviewing && room.step === room.players.length * length - 1;
  const index = reviewAlbum ?? liveIndex;
  const revealed = reviewing ? length : room.step % length + 1;
  const chain = chains[index];
  const ordered = room.album.order === 'reverse' ? [...chain].reverse() : chain;
  const revealKey = [room.code, room.game, room.step].join('/');
  const newReveal = !reviewing && revealKey !== lastAlbumReveal;
  const animate = newReveal && room.rules.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reviewing) lastAlbumReveal = revealKey;
  const results = element('div');
  results.className = 'results-grid';
  const people = element('aside', '', results);
  people.className = 'lobby-card results-people';
  showParticipantLists(people, 'results');
  const page = element('div', '', results);
  page.className = 'lobby-card album-page';
  element('h2', 'Альбом · ' + chain[0].author, page);
  const navigation = element('div', '', page);
  navigation.className = 'controls album-toolbar';
  element('output', 'Альбом ' + (index + 1) + ' из ' + room.players.length +
    ' · кадр ' + revealed + ' из ' + length, navigation).className = 'album-position';
  function review(target) {
    reviewAlbum = target;
    render();
    updateReviewNavigation();
  }
  const albumSelect = element('label', 'Альбом', navigation);
  albumSelect.className = 'album-picker';
  const picker = element('select', '', albumSelect);
  picker.id = 'album-picker';
  picker.onchange = () => {
    const target = Number(picker.value);
    review(target === Math.floor(room.step / room.rounds) ? null : target);
  };
  if (index > 0) button('Предыдущий альбом', () => review(index - 1), navigation);
  if (reviewing) {
    button('Следующий просмотренный альбом', () => review(index + 1), navigation).id = 'next-reviewed-album';
    button('К общему показу', () => review(null), navigation);
  }
  const exportButton = element('button', 'Экспорт GIF', navigation);
  exportButton.type = 'button';
  exportButton.title = revealed < length ? 'Экспорт открытых кадров' : 'Экспорт всего альбома';
  exportButton.onclick = () => openAlbumExport({ code: room.code, game: room.game, index, moves: ordered.slice(0, revealed) });
  if (reviewing) {
    gameNote('Личный просмотр. Общий показ продолжается.', page, 'view');
    if (room.albumClosesAt) showAlbumEndClock(page);
  } else if (!finished && room.album.mode === 'auto') {
    gameNote('Автоматический показ', page, 'live');
  } else if (!finished && !room.host) {
    gameNote('Ведущий листает альбомы', page, 'waiting');
  }
  const album = element('div', '', page);
  album.className = 'comic';
  if (!reviewing) album.classList.add('comic-live');
  for (const [i, move] of ordered.slice(0, revealed).entries()) {
    const panel = element('article', '', album);
    const opening = animate && i === revealed - 1;
    panel.className = 'comic-panel' + (opening ? '' : ' still');
    panel.dataset.kind = move.kind;
    if (!move.value) panel.dataset.skipped = '';
    const author = element('header', '', panel);
    author.className = 'album-author';
    showAvatar({ name: move.author, photo: move.photo, self: move.self }, author);
    element('h3', move.author, author);
    const content = element('div', '', panel);
    content.className = 'album-frame';
    const image = showMove({ ...move, fallback: chain[move.fallbackIndex] }, content);
    if (opening) {
      panel.classList.add('opening');
      const dots = element('span', '•••', panel);
      dots.className = 'album-pending';
      dots.setAttribute('aria-hidden', 'true');
      setTimeout(() => {
        if (!panel.isConnected) return;
        if (image && room.replay) replayDrawing(content, image, room.replay);
        panel.classList.remove('opening');
        dots.remove();
      }, 300);
    }
  }
  if (!reviewing) {
    const latestButton = button('К последнему кадру', () => {}, page);
    followAlbum(album, latestButton, [room.code, room.game, index].join('/'), animate);
  }
  const latest = ordered[revealed - 1];
  if (newReveal && room.album.speech && sound && latest.kind === 'text' && latest.value && window.speechSynthesis) {
    const utterance = new SpeechSynthesisUtterance(latest.value);
    utterance.lang = 'ru-RU';
    window.speechSynthesis.speak(utterance);
  }
  const ending = finished ? element('footer', '', page) : page;
  const canStartNext = room.host && room.canReset;
  if (finished) {
    ending.className = 'album-ending';
    const sign = element('div', '', ending);
    sign.className = 'album-ending-cloud';
    element('strong', 'Показ завершён', sign);
    if (room.albumClosesAt) showAlbumEndClock(ending);
    if (!room.host) gameNote('Ведущий может открыть лобби для следующей партии.', ending);
  }
  const controls = element('div', '', ending);
  controls.className = 'controls';
  if (reviewing) {
    if (room.host && room.album.mode === 'manual') {
      button('Продвинуть общий показ', advanceAlbum, controls).id = 'advance-live-album';
    }
    return;
  }
  if (!finished && room.album.mode === 'manual' && room.host) {
    button(revealed === length ? 'Следующий альбом' : 'Следующий кадр', advanceAlbum, controls);
  }
  if (canStartNext) {
    const restart = button('', async () => {
      display(await request('rooms/' + room.code + '/reset', {}));
    }, controls);
    restart.className = 'game-command album-restart';
    element('span', '', restart).className = 'play-symbol';
    element('span', 'Новая партия', restart);
  }
}

function followAlbum(feed, latestButton, key, animate) {
  const previous = albumScroll?.key === key ? albumScroll : null;
  feed.dataset.key = key;
  feed.dataset.follow = String(previous?.follow ?? true);
  feed.tabIndex = 0;
  feed.setAttribute('aria-label', 'Кадры альбома');
  latestButton.className = 'album-follow';
  latestButton.hidden = feed.dataset.follow === 'true';
  let programmaticUntil = performance.now() + 650;
  feed.scrollTop = previous?.top ?? 0;
  function toLatest(smooth) {
    feed.dataset.follow = 'true';
    latestButton.hidden = true;
    programmaticUntil = performance.now() + 650;
    const behavior = smooth ? 'smooth' : 'instant';
    feed.scrollTo({ top: feed.scrollHeight, behavior });
    // The feed can follow its last card while still extending below the Mini App viewport.
    feed.scrollIntoView({ block: 'nearest', behavior });
  }
  latestButton.onclick = () => toLatest(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  for (const event of ['wheel', 'pointerdown', 'keydown']) {
    feed.addEventListener(event, () => { programmaticUntil = 0; }, { passive: true });
  }
  feed.onscroll = () => {
    if (performance.now() < programmaticUntil) return;
    const atEnd = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 28;
    feed.dataset.follow = String(atEnd);
    latestButton.hidden = atEnd;
  };
  if (feed.dataset.follow === 'true') requestAnimationFrame(() => {
    if (feed.isConnected && feed.dataset.follow === 'true') toLatest(animate);
  });
}

function replayDrawing(parent, image, replay) {
  const canvas = element('canvas', '', parent);
  canvas.className = 'replay-canvas';
  canvas.width = replay.width;
  canvas.height = replay.height;
  canvas.setAttribute('aria-hidden', 'true');
  image.loading = 'eager';
  image.style.visibility = 'hidden';
  const target = canvas.getContext('2d');
  const weights = replay.commands.map(([tool, , , , points]) =>
    tool === 'brush' || tool === 'eraser' ? points.length : 10);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let start;
  let index = 0;
  let completed = 0;
  let drawn = 0;
  function frame(time) {
    if (!canvas.isConnected) return;
    start ??= time;
    const budget = Math.min(total, Math.max(1, Math.floor(total * (time - start) / 2100)));
    while (index < weights.length && completed < budget) {
      const command = replay.commands[index];
      const size = weights[index];
      if (command[0] === 'brush' || command[0] === 'eraser') {
        const end = Math.min(size, budget - completed);
        paintDrawing(target, command, drawn, end);
        drawn = end;
        if (end < size) break;
      } else paintDrawing(target, command);
      completed += size;
      index++;
      drawn = 0;
    }
    if (budget < total) requestAnimationFrame(frame);
    else if (image.complete && image.naturalWidth) {
      image.style.visibility = '';
      canvas.remove();
    } else image.addEventListener('load', () => {
      image.style.visibility = '';
      canvas.remove();
    }, { once: true });
  }
  requestAnimationFrame(frame);
}

async function advanceAlbum() {
  display(await request('rooms/' + room.code + '/advance', { step: room.step }));
}

async function openAlbumExport({ code, game, index, moves }) {
  const dialog = element('dialog', '', document.body);
  dialog.className = 'start-warning album-export';
  element('h2', 'Экспорт альбома', dialog);
  const progress = element('p', 'Готовим GIF…', dialog);
  progress.setAttribute('role', 'status');
  const actions = element('div', '', dialog);
  actions.className = 'controls';
  const close = element('button', 'Закрыть', actions);
  close.onclick = () => dialog.close();
  let fileUrl;
  dialog.onclose = () => {
    if (dialog.contains(systemNotice)) clearStatus();
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    dialog.remove();
  };
  dialog.showModal();

  try {
    const { makeAlbumGif } = await import('/album-gif.mjs');
    const gif = await makeAlbumGif(moves);
    if (!dialog.open) return;
    progress.remove();
    fileUrl = URL.createObjectURL(gif);
    const preview = element('img', '', dialog);
    preview.alt = 'Предпросмотр GIF выбранного альбома';
    preview.src = fileUrl;
    dialog.insertBefore(preview, actions);
    const filename = 'album-' + (index + 1) + '.gif';
    async function prepare(mode) {
      const response = await fetch('/api/rooms/' + code + '/export?album=' + index + '&game=' + game + '&mode=' + mode, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + session.token, 'Content-Type': 'image/gif' },
        body: gif,
      });
      const result = await response.json();
      if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
      return result;
    }
    function fileLink(url, label) {
      const link = element('a', label, actions);
      link.href = url;
      link.download = filename;
      link.className = 'download-gif';
      return link;
    }
    if (!inTelegram) fileLink(fileUrl, 'Скачать GIF');
    else {
      const download = element('button', 'Скачать GIF', actions);
      download.type = 'button';
      let downloadFile;
      download.onclick = async () => {
        download.disabled = true;
        download.textContent = 'Готовим файл…';
        try {
          downloadFile ||= await prepare('download');
          if (!dialog.open) return;
          if (!actions.querySelector('a')) {
            const external = fileLink(downloadFile.url, 'Открыть файл в браузере');
            external.onclick = event => {
              event.preventDefault();
              telegram.openLink(downloadFile.url);
            };
          }
          if (telegram.isVersionAtLeast?.('8.0') && typeof telegram.downloadFile === 'function') {
            telegram.downloadFile({ url: downloadFile.url, file_name: downloadFile.filename }, accepted => {
              if (dialog.open) showStatus(accepted ? 'Telegram начал скачивание.' : 'Скачивание отменено.', accepted ? 'notice' : 'warning');
            });
          } else {
            showStatus('GIF готов. Открой файл в браузере, чтобы скачать его.', 'notice');
          }
        } catch (error) {
          if (dialog.open) showStatus(error.status ? error.message : 'Не удалось подготовить скачивание GIF.');
        } finally {
          download.disabled = false;
          download.textContent = 'Скачать GIF';
        }
      };
    }
    const nativeShare = inTelegram && typeof telegram.shareMessage === 'function' && telegram.isVersionAtLeast?.('8.0');
    const inlineShare = inTelegram && session.inlineGif && typeof telegram.switchInlineQuery === 'function' &&
      telegram.isVersionAtLeast?.('6.7');
    if (!nativeShare && !inlineShare) return;
    const shareLabel = inlineShare ? 'Отправить в текущую беседу' : 'Отправить в Telegram';
    const share = element('button', shareLabel, actions);
    share.type = 'button';
    share.className = 'start-game';
    share.onclick = async () => {
      share.disabled = true;
      share.textContent = 'Готовим отправку…';
      function restoreShareButton() {
        share.disabled = false;
        share.textContent = shareLabel;
      }
      try {
        if (inlineShare) {
          const { inlineQuery } = await prepare('inline');
          if (!dialog.open) return;
          try {
            telegram.switchInlineQuery(inlineQuery);
            restoreShareButton();
            showStatus('Нажми на GIF в беседе, чтобы отправить его.', 'notice');
            return;
          } catch (error) {
            if (!nativeShare) throw error;
          }
        }
        const result = await prepare('share');
        if (!dialog.open) return;
        telegram.shareMessage(result.id, sent => {
          restoreShareButton();
          if (dialog.open) showStatus(sent ? 'GIF отправлен.' : 'Отправка отменена.', sent ? 'notice' : 'warning');
        });
      } catch (error) {
        restoreShareButton();
        if (dialog.open) showStatus(error.status ? error.message : 'Не удалось отправить GIF.');
      }
    };
  } catch {
    progress.remove();
    if (dialog.open) showStatus('Не удалось собрать GIF из кадров этого альбома.');
  }
}

function showMove(move, parent) {
  if (!move.value) {
    const skipped = element('div', '', parent);
    skipped.className = 'skipped-move';
    const mark = element('span', '⋯', skipped);
    mark.setAttribute('aria-hidden', 'true');
    const copy = element('div', '', skipped);
    element('strong', 'Ход пропущен', copy);
    element('small', move.kind === 'drawing' ? 'Рисунок не отправлен' : 'Фраза не отправлена', copy);
    if (move.fallback) {
      const context = element('div', '', parent);
      context.className = 'move-fallback';
      element('p', 'Предыдущий ' + (move.kind === 'drawing' ? 'рисунок' : 'текст') + ' · ' + move.fallback.author, context);
      showMove(move.fallback, context);
    }
  }
  else if (move.kind === 'text') element('blockquote', move.value, parent);
  else {
    const img = element('img', '', parent);
    img.src = move.value;
    img.alt = 'Рисунок игрока ' + move.author;
    img.loading = 'lazy';
    if (move.width && move.height) {
      img.width = move.width;
      img.height = move.height;
    }
    return img;
  }
}

function drawingPad(submit, stage) {
  const draftKey = [room.code, room.game, room.round].join('/');
  let savedDraft;
  try {
    const draft = JSON.parse(sessionStorage.getItem('drawing-draft'));
    if (draft?.key === draftKey) savedDraft = draft;
  } catch {}
  if (!savedDraft && (room.draft || room.editDraft)) {
    const { value, height, replay } = room.draft || room.editDraft;
    if (value) savedDraft = { height, image: value, replay };
  }
  const studio = element('div', '', stage);
  studio.className = 'drawing-studio';
  const board = element('div', '', studio);
  board.className = 'drawing-board';
  const canvas = element('canvas', '', board);
  canvas.draggable = false;
  canvas.width = 720;
  canvas.height = savedDraft?.height ||
    (window.matchMedia('(max-width: 620px) and (orientation: portrait)').matches ? 576 : 450);
  canvas.setAttribute('aria-label', 'Холст для рисования');
  const context = canvas.getContext('2d');
  context.lineCap = 'round';
  context.lineJoin = 'round';
  const ink = document.createElement('canvas');
  ink.width = canvas.width;
  ink.height = canvas.height;
  const drawing = ink.getContext('2d');
  const controls = element('div', '', studio);
  controls.className = 'controls drawing-tools';
  element('h4', 'Инструменты', controls);
  const toolGrid = element('div', '', controls);
  toolGrid.className = 'tool-grid';
  toolGrid.setAttribute('role', 'group');
  toolGrid.setAttribute('aria-label', 'Инструменты рисования');
  const tools = [
    ['brush', 'Кисть', '✎'], ['eraser', 'Ластик', '▱'], ['line', 'Линия', '╱'],
    ['rectangle', 'Прямоугольник', '□'], ['ellipse', 'Овал', '◯'],
    ['triangle', 'Треугольник', '△'], ['bucket', 'Заливка', '◩'], ['text', 'Текст', 'Т'],
  ];
  const toolSizes = {
    brush: { label: 'Размер кисти', value: 5 },
    eraser: { label: 'Размер ластика', value: 5 },
    line: { label: 'Толщина линии', value: 5 },
    rectangle: { label: 'Толщина прямоугольника', value: 5 },
    ellipse: { label: 'Толщина овала', value: 5 },
    triangle: { label: 'Толщина треугольника', value: 5 },
    text: { label: 'Размер текста', value: 30 },
  };
  const footer = element('div', '', studio);
  footer.className = 'drawing-footer';
  const options = element('div', '', footer);
  options.className = 'controls drawing-options';
  const widthLabel = element('label', '', options);
  widthLabel.className = 'brush-width';
  const widthCaption = element('span', '', widthLabel);
  const sizeName = element('span', '', widthCaption);
  const widthValue = element('output', '', widthCaption);
  const width = element('input', '', widthLabel);
  width.type = 'range';
  const brushSizes = element('div', '', options);
  brushSizes.className = 'brush-sizes';
  const sizes = [3, 5, 10, 18, 30];
  const sizeButtons = sizes.map(size => {
    const preset = button('', () => changeSize(size + sizeOffset()), brushSizes);
    const dot = element('span', '', preset);
    dot.style.setProperty('--dot', Math.min(25, 4 + size) + 'px');
    return preset;
  });
  function sizeOffset() {
    return tool === 'text' ? textSizeOffset : 0;
  }

  function updateSize() {
    const setting = toolSizes[tool];
    widthLabel.hidden = brushSizes.hidden = !setting;
    if (!setting) return;
    const offset = sizeOffset();
    const value = selectedText >= 0 ? selectedTextSize : setting.value;
    sizeName.textContent = setting.label;
    width.setAttribute('aria-label', setting.label);
    width.min = String(1 + offset);
    width.max = String(48 + offset);
    width.value = String(value);
    widthValue.textContent = value + ' пкс';
    width.style.setProperty('--brush-track', ((value - 1 - offset) / 47 * 100) + '%');
    sizeButtons.forEach((preset, index) => {
      const size = sizes[index] + offset;
      preset.setAttribute('aria-label', setting.label + ' ' + size + ' пкс');
      preset.setAttribute('aria-pressed', String(value === size));
      preset.title = size + ' пкс';
    });
  }

  function changeSize(value) {
    if (selectedText >= 0) selectedTextSize = value;
    else toolSizes[tool].value = value;
    updateSize();
    redraw();
    if (anchor) markDraft();
  }
  width.oninput = () => changeSize(Number(width.value));
  let fillShape = false;
  const fill = button('Заливка фигуры', () => {
    fillShape = !fillShape;
    fill.setAttribute('aria-pressed', String(fillShape));
    redraw();
  }, options);
  fill.className = 'shape-fill';
  fill.setAttribute('aria-pressed', 'false');
  const palette = element('div', '', studio);
  palette.className = 'controls palette';
  element('h4', 'Палитра', palette);
  const picker = element('label', '', palette);
  picker.className = 'custom-color';
  const pipette = element('span', '', picker);
  pipette.className = 'color-pipette';
  pipette.setAttribute('aria-hidden', 'true');
  element('span', 'Свой цвет', picker);
  const colorChip = element('span', '', picker);
  colorChip.className = 'color-chip';
  colorChip.setAttribute('aria-hidden', 'true');
  const color = element('input', '', picker);
  color.type = 'color';
  color.value = '#241c39';
  color.setAttribute('aria-label', 'Свой цвет');
  const shades = [
    ['Красный', '65121c a41926 d91628 f7454d ff8181 ffc5c0'],
    ['Оранжевый', '783414 b84910 f97316 ff9a3e ffbd79 ffdfb7'],
    ['Жёлтый', '655014 a77a13 efb918 ffda39 ffed74 fff5bd'],
    ['Зелёный', '1a492e 237449 22a65b 5ad457 9bee70 dbffc5'],
    ['Бирюзовый', '114856 0c7381 08aaa7 2ad2c4 7cf0e2 c1fff2'],
    ['Синий', '152b66 21449c 2563eb 4297ff 8ec9ff cfe8ff'],
    ['Фиолетовый', '3c1963 5d27a2 893de0 ab65ef d098fa ebd7ff'],
    ['Розовый', '6e1b52 a61f68 e23d91 ff70b7 ffabd6 ffd8eb'],
    ['Коричневый', '4b281c 77452f a3643e c78b59 e4ba94 f6debf'],
  ];
  const colors = [
    ['Чёрный', '#241c39'], ['Графитовый', '#43414d'], ['Серый', '#777584'],
    ['Светло-серый', '#aaa8b0'], ['Жемчужный', '#dedce5'], ['Белый', '#ffffff'],
    ...shades.flatMap(([name, row]) => row.split(' ').map((hex, i) =>
      [i === 2 ? name : name + ', оттенок ' + (i + 1), '#' + hex])),
  ];
  const colorGrid = element('div', '', palette);
  colorGrid.className = 'color-grid';
  colorGrid.setAttribute('role', 'group');
  colorGrid.setAttribute('aria-label', 'Готовые цвета');
  const swatches = colors.map(([name, hex]) => {
    const swatch = button('', () => {
      color.value = hex;
      updatePalette();
      redraw();
    }, colorGrid);
    swatch.className = 'swatch';
    swatch.style.background = hex;
    swatch.title = name;
    swatch.setAttribute('aria-label', name);
    return swatch;
  });
  const textControls = element('div', '', board);
  textControls.className = 'drawing-text';
  const grip = element('span', '⠿', textControls);
  grip.className = 'drawing-text-grip';
  grip.title = 'Перетащить текст';
  grip.setAttribute('aria-hidden', 'true');
  const text = element('input', '', textControls);
  text.placeholder = 'Введи текст';
  text.setAttribute('aria-label', 'Текст на рисунке');
  text.maxLength = 80;
  const place = button('✓', () => finishText(true), textControls);
  place.setAttribute('aria-label', 'Закрепить текст');
  place.title = 'Закрепить текст';
  const cancelText = button('×', () => {
    finishText(false);
  }, textControls);
  cancelText.setAttribute('aria-label', 'Отменить размещение');
  cancelText.title = 'Отменить размещение';
  const actions = element('div', '', footer);
  actions.className = 'controls drawing-actions';
  let pointer = null;
  let start;
  let stroke;
  let anchor = null;
  let selectedText = -1;
  let selectedTextSize;
  let canvasTextDrag;
  let tool = 'brush';
  let restoring = Boolean(savedDraft);
  let recording = [];
  const history = [];
  const future = [];
  const toolButtons = tools.map(([id, name, icon]) => {
    const control = button('', () => {
      if (tool !== id) finishText(true);
      tool = id;
      if (id === 'text') canvas.focus({ preventScroll: true });
      update();
    }, toolGrid);
    control.title = name;
    control.setAttribute('aria-label', name);
    element('span', icon, control).setAttribute('aria-hidden', 'true');
    element('small', id === 'rectangle' ? 'Прямоуг.' : id === 'triangle' ? 'Треуг.' : name, control);
    return control;
  });
  const undo = button('Отменить', () => {
    if (!history.length || restoring || pointer !== null) return;
    finishText(false);
    future.push(editorState());
    restoreState(history.pop());
    update();
    saveDraft();
  }, toolGrid);
  const redo = button('Вернуть', () => {
    if (!future.length || restoring || pointer !== null) return;
    finishText(false);
    history.push(editorState());
    restoreState(future.pop());
    update();
    saveDraft();
  }, toolGrid);
  undo.className = redo.className = 'history-tool';
  undo.title = 'Отменить (Ctrl+Z)';
  redo.title = 'Вернуть (Ctrl+Y или Ctrl+Shift+Z)';
  const clear = button('Очистить', () => {
    finishText(false);
    snapshot();
    const command = ['clear'];
    paintDrawing(drawing, command);
    record(command);
    update();
    saveDraft();
  }, actions);
  const send = button('Сдать рисунок', () => {
    const data = captureDrawing(true);
    if (data?.value) return submit(data.value, data.replay);
  }, actions);
  send.className = 'start-game';
  canvas.tabIndex = 0;
  drawingShortcut = event => {
    if (!studio.isConnected || event.isComposing || document.querySelector('dialog[open]') || !chatPanel.hidden ||
        event.defaultPrevented || event.target.closest?.('textarea, input:not([type]), input[type="text"], [contenteditable]')) return;
    const key = event.key.toLowerCase();
    const undoKey = key === 'z' || event.code === 'KeyZ';
    const redoKey = key === 'y' || event.code === 'KeyY';
    if ((event.ctrlKey || event.metaKey) && !event.altKey && (undoKey || redoKey)) {
      event.preventDefault();
      (redoKey || event.shiftKey ? redo : undo).click();
    } else if (key === 'enter' && studio.contains(event.target) && !event.target.closest('button, input, select, a, summary')) {
      event.preventDefault();
      send.click();
    }
  };
  trackDraft(captureDrawing);

  function canvasHasInk(target) {
    const pixels = target.getImageData(0, 0, ink.width, ink.height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] && (pixels[i] !== 255 || pixels[i + 1] !== 255 || pixels[i + 2] !== 255)) return true;
    }
    return false;
  }

  function captureDrawing(final) {
    if (restoring) return;
    if (final) {
      if (pointer !== null) finishStroke(strokeEnd);
      finishText(true);
    } else if (pointer !== null) return;
    const target = anchor ? context : drawing;
    if (!canvasHasInk(target)) return { value: '' };
    let commands = recording;
    if (anchor && recording) {
      commands = recording.slice();
      const command = textCommand();
      if (selectedText >= 0) commands.splice(selectedText, 1, ...(command ? [command] : []));
      else if (command) commands.push(command);
    }
    return { value: target.canvas.toDataURL('image/png'), replay: replayData(commands) };
  }

  function saveDraft() {
    if (!canvas.isConnected || restoring) return;
    markDraft();
    try {
      if (!history.length) sessionStorage.removeItem('drawing-draft');
      else sessionStorage.setItem('drawing-draft', JSON.stringify({
        key: draftKey, height: ink.height, image: ink.toDataURL('image/png'), replay: replayData(),
      }));
    } catch {}
  }

  function snapshot(state = editorState()) {
    if (history.length === 20) history.shift();
    history.push(state);
    future.length = 0;
  }

  function editorState() {
    return { pixels: drawing.getImageData(0, 0, ink.width, ink.height), recording: recording?.slice() ?? null };
  }

  function restoreState(state) {
    drawing.putImageData(state.pixels, 0, 0);
    recording = state.recording;
  }

  function replayData(commands = recording) {
    const replay = { width: ink.width, height: ink.height, commands };
    return validReplay(replay) ? replay : undefined;
  }

  function record(command) {
    recording?.push(command);
  }

  function drawingCommand(mode, points) {
    const size = mode === 'text' ? toolSizes.text.value - textSizeOffset : toolSizes[mode]?.value ?? 1;
    return [mode, color.value, size, fillShape, points];
  }

  function updatePalette() {
    colorChip.style.background = color.value;
    swatches.forEach((swatch, i) =>
      swatch.setAttribute('aria-pressed', String(color.value === colors[i][1])));
  }

  function update() {
    toolButtons.forEach((control, i) =>
      control.setAttribute('aria-pressed', String(tool === tools[i][0])));
    textControls.hidden = !anchor;
    canvas.dataset.tool = tool;
    updateSize();
    fill.hidden = !['rectangle', 'ellipse', 'triangle'].includes(tool);
    place.disabled = !anchor || !text.value.trim();
    undo.disabled = restoring || pointer !== null || !history.length;
    redo.disabled = restoring || pointer !== null || !future.length;
    clear.disabled = restoring || !history.length || pointer !== null;
    send.disabled = restoring || pointer !== null || (!canvasHasInk(drawing) && !text.value.trim());
    redraw();
  }

  function textCommand() {
    const value = text.value.trim();
    if (!value) return null;
    const style = selectedText >= 0 ? recording[selectedText].slice(0, 4) : drawingCommand('text', []).slice(0, 4);
    if (selectedText >= 0) style[2] = selectedTextSize - textSizeOffset;
    return [...style, [anchor], value];
  }

  function drawWithEditedText(target, command) {
    target.clearRect(0, 0, canvas.width, canvas.height);
    recording.forEach((original, index) => {
      const item = index === selectedText ? command : original;
      if (item) paintDrawing(target, item);
    });
  }

  function finishText(commit) {
    if (!anchor) return;
    const command = textCommand();
    if (commit && (command || selectedText >= 0)) {
      const previous = selectedText >= 0 ? recording[selectedText] : undefined;
      if (JSON.stringify(command) !== JSON.stringify(previous)) {
        snapshot();
        if (selectedText >= 0) {
          drawWithEditedText(drawing, command);
          if (command) recording[selectedText] = command;
          else recording.splice(selectedText, 1);
        } else {
          paintDrawing(drawing, command);
          record(command);
        }
      }
    }
    anchor = null;
    selectedText = -1;
    selectedTextSize = undefined;
    text.value = '';
    update();
    if (commit) saveDraft();
    else markDraft();
  }

  function redraw(preview) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (anchor && selectedText >= 0) drawWithEditedText(context, textCommand());
    else {
      context.drawImage(ink, 0, 0);
      const command = anchor && textCommand();
      if (command) paintDrawing(context, command);
    }
    if (preview) paintDrawing(context, [...stroke.slice(0, 4), [start, preview]]);
    if (anchor) {
      const margin = Math.min(50, textControls.offsetWidth / (2 * canvas.clientWidth) * 100);
      const center = Math.max(margin, Math.min(100 - margin, anchor[0] / canvas.width * 100));
      textControls.style.left = center + '%';
      textControls.style.top = (anchor[1] / canvas.height * 100) + '%';
      textControls.classList.toggle('below', anchor[1] < canvas.height * .24);
      text.style.setProperty('--text-ink', color.value);
    }
  }

  text.oninput = () => { update(); markDraft(); };
  text.onblur = event => {
    const next = event.relatedTarget;
    if (next && studio.contains(next) && !textControls.contains(next) &&
        !widthLabel.contains(next) && !brushSizes.contains(next)) finishText(true);
  };
  text.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && !place.disabled) { event.preventDefault(); place.click(); canvas.focus(); }
    if (event.key === 'Escape') cancelText.click();
  };
  let textDrag;
  grip.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || !anchor) return;
    event.preventDefault();
    const [x, y] = point(event);
    textDrag = [anchor[0] - x, anchor[1] - y];
    grip.setPointerCapture(event.pointerId);
  };
  grip.onpointermove = event => {
    if (!textDrag || !grip.hasPointerCapture(event.pointerId)) return;
    const [x, y] = point(event);
    moveText(x + textDrag[0], y + textDrag[1]);
  };
  grip.onlostpointercapture = () => { textDrag = null; };

  function moveText(x, y) {
    const margin = 4;
    anchor = [Math.max(margin, Math.min(canvas.width - margin, x)),
      Math.max(margin, Math.min(canvas.height - margin, y))];
    redraw();
    markDraft();
  }

  function textAt([x, y]) {
    if (!recording) return -1;
    for (let index = recording.length - 1; index >= 0; index--) {
      const [mode, , size, , points, value] = recording[index];
      if (mode === 'clear') break;
      if (mode !== 'text') continue;
      const [[tx, ty]] = points;
      const fontSize = textSizeOffset + size;
      context.font = '700 ' + fontSize + 'px "Rubik Display", system-ui, sans-serif';
      const halfWidth = Math.min(context.measureText(value).width, canvas.width - 8) / 2;
      if (Math.abs(x - tx) <= halfWidth + 5 && Math.abs(y - ty) <= fontSize / 2) return index;
    }
    return -1;
  }
  color.oninput = () => { updatePalette(); redraw(); };
  updatePalette();
  update();
  if (savedDraft) {
    const image = new Image();
    image.onload = () => {
      if (!canvas.isConnected) return;
      snapshot();
      drawing.drawImage(image, 0, 0);
      recording = validReplay(savedDraft.replay) ? savedDraft.replay.commands : null;
      restoring = false;
      update();
    };
    image.onerror = () => { restoring = false; update(); };
    image.src = savedDraft.image;
  }

  function point(event) {
    const bounds = canvas.getBoundingClientRect();
    return [(event.clientX - bounds.left - canvas.clientLeft) * canvas.width / canvas.clientWidth,
      (event.clientY - bounds.top - canvas.clientTop) * canvas.height / canvas.clientHeight]
      .map(value => Math.round(Math.max(-4096, Math.min(4096, value)) * 10) / 10);
  }

  function extendStroke(next) {
    const points = stroke[4];
    const last = points.at(-1);
    if (last[0] === next[0] && last[1] === next[1]) return;
    points.push(next);
    paintDrawing(drawing, stroke, points.length - 1);
  }
  let strokeEnd;

  function finishStroke(end) {
    if (pointer === null) return;
    const ended = pointer;
    pointer = null;
    if (stroke[0] === 'brush' || stroke[0] === 'eraser') {
      if (end) extendStroke(end);
      record(stroke);
    } else if (end) {
      snapshot();
      stroke[4].push(end);
      paintDrawing(drawing, stroke);
      record(stroke);
    }
    stroke = null;
    strokeEnd = undefined;
    if (canvas.hasPointerCapture(ended)) canvas.releasePointerCapture(ended);
    update();
    saveDraft();
  }

  canvas.ondragstart = event => event.preventDefault();
  canvas.onpointerdown = event => {
    if (restoring || event.button !== 0 || !event.isPrimary) return;
    if (pointer !== null) {
      if (pointer !== event.pointerId) return;
      finishStroke();
    }
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    const clicked = point(event);
    if (tool === 'bucket') {
      const previous = editorState();
      if (floodFill(drawing, clicked, color.value)) {
        snapshot(previous);
        record(drawingCommand('bucket', [clicked]));
        update();
        saveDraft();
      }
      return;
    }
    if (tool === 'text') {
      finishText(true);
      selectedText = textAt(clicked);
      const existing = selectedText >= 0 ? recording[selectedText] : null;
      selectedTextSize = existing ? textSizeOffset + existing[2] : undefined;
      anchor = existing ? existing[4][0] : clicked;
      text.value = existing?.[5] || '';
      update();
      if (existing) {
        canvasTextDrag = { id: event.pointerId, start: clicked, anchor, moved: false };
        canvas.setPointerCapture(event.pointerId);
      } else { moveText(...clicked); text.focus({ preventScroll: true }); }
      return;
    }
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
    start = point(event);
    stroke = drawingCommand(tool, [start]);
    if (tool === 'brush' || tool === 'eraser') {
      snapshot();
      paintDrawing(drawing, stroke);
    }
    update();
  };
  canvas.onpointermove = event => {
    if (canvasTextDrag?.id === event.pointerId) {
      const [x, y] = point(event);
      const [left, top] = canvasTextDrag.start;
      if (canvasTextDrag.moved ||= Math.hypot(x - left, y - top) > 3) {
        const [tx, ty] = canvasTextDrag.anchor;
        moveText(tx + x - left, ty + y - top);
      }
      return;
    }
    if (pointer !== event.pointerId) return;
    if (event.pointerType === 'mouse' && !(event.buttons & 1)) {
      finishStroke();
      return;
    }
    const next = point(event);
    if (stroke[0] === 'brush' || stroke[0] === 'eraser') {
      extendStroke(next);
      redraw();
    } else {
      strokeEnd = next;
      redraw(next);
    }
  };
  canvas.onpointerup = event => {
    if (canvasTextDrag?.id === event.pointerId) {
      const moved = canvasTextDrag.moved;
      canvasTextDrag = undefined;
      if (moved) finishText(true);
      else text.focus({ preventScroll: true });
      return;
    }
    if (pointer !== event.pointerId) return;
    finishStroke(point(event));
  };
  canvas.onpointercancel = canvas.onlostpointercapture = event => {
    if (canvasTextDrag?.id === event.pointerId) { canvasTextDrag = undefined; finishText(false); }
    if (pointer === event.pointerId) finishStroke();
  };
}

function setStartClock(seconds) {
  const label = seconds ? String(seconds) : 'Старт!';
  if (startClock.textContent === label) return;
  startClock.textContent = label;
  startClock.toggleAttribute('data-go', !seconds);
  playSound(seconds === 0 ? 'start' : seconds === 1 ? 'lastCount' : 'count');
}

function updateClock() {
  if (countdownDialog.open && room?.startsAt) {
    const seconds = Math.max(0, Math.ceil((room.startsAt - Date.now()) / 1000));
    setStartClock(seconds);
  }
  updateAlbumEndClock(document.querySelector('#album-end-clock'));
  const clock = document.querySelector('#clock');
  if (!clock || !room?.deadline) return;
  const seconds = Math.max(0, Math.ceil((room.deadline - Date.now()) / 1000));
  const ready = room.ready + ' из ' + room.roster.length;
  const skipped = room.skipped ? ' · пропущено: ' + room.skipped : '';
  const clockText = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
  if (clock.textContent !== clockText) clock.textContent = clockText;
  clock.parentElement.dataset.urgent = seconds <= 5 ? 'critical' : seconds <= 15 ? 'warning' : '';
  clock.parentElement.querySelector('progress').value = seconds;
  if (!room.spectator && !room.submitted && seconds > 0 && seconds <= 15) {
    const warning = [room.code, room.game, room.round, seconds <= 5 ? seconds : 'warning'].join('/');
    if (warning !== warnedRound) {
      warnedRound = warning;
      playSound(seconds <= 5 ? 'lastCount' : 'urgent');
    }
  }
  syncDraft(seconds);
  const roundReady = document.querySelector('#round-ready');
  const submitted = 'Сдали: ' + ready;
  if (roundReady && roundReady.textContent !== submitted) roundReady.textContent = submitted;
  const roundSkipped = document.querySelector('#round-skipped');
  const skippedLabel = 'Пропустили: ' + (room.skipped || 0);
  if (roundSkipped && roundSkipped.textContent !== skippedLabel) roundSkipped.textContent = skippedLabel;
  const progress = document.querySelector('#waiting-progress');
  if (progress) {
    progress.max = Math.max(1, room.roster.length);
    progress.value = room.ready;
    const count = document.querySelector('#waiting-count');
    const label = 'Сдали ход: ' + ready + skipped;
    if (count.textContent !== label) count.textContent = label;
  }
}

function showAlbumEndClock(parent) {
  const timer = element('output', '', parent);
  timer.id = 'album-end-clock';
  timer.setAttribute('role', 'timer');
  updateAlbumEndClock(timer);
}

function updateAlbumEndClock(timer) {
  if (!timer || !room?.albumClosesAt) return;
  const seconds = Math.max(0, Math.ceil((room.albumClosesAt - Date.now()) / 1000));
  const text = seconds ? 'Возврат в лобби через ' + seconds + ' с' : 'Возвращаемся в лобби…';
  if (timer.textContent !== text) timer.textContent = text;
}

async function initialize() {
  if (!inTelegram) return;
  const savedRoom = sessionStorage.getItem('room');
  telegram.ready();
  telegram.expand();
  session = await request('login', { initData: telegram.initData });
  updateToastSetting();
  const launch = new URLSearchParams(telegram.initData);
  const invitation = session.startCode && [session.startCode, launch.get('query_id') || launch.get('auth_date')].join('/');
  if (invitation && sessionStorage.getItem('opened-invitation') !== invitation) {
    try {
      await join(session.startCode);
      sessionStorage.setItem('opened-invitation', invitation);
      return;
    } catch (error) {
      if (![404, 409, 410].includes(error.status)) throw error;
      sessionStorage.setItem('opened-invitation', invitation);
      if (handleRoomExpiry(error)) return;
      display(null);
      showStatus(error.message);
      return;
    }
  }
  if (roomCodePattern.test(savedRoom ?? '')) {
    try { display(await request('rooms/' + savedRoom + '?draft=1')); }
    catch (error) {
      if (handleRoomExpiry(error, true)) return;
      if (error.status !== 403) throw error;
      display(null);
      showStatus('Прошлая комната недоступна.');
    }
  } else {
    display(null);
  }
}

act(initialize).then(render);
window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  if (!room || !session) return;
  const draft = leavingDraft();
  let body = JSON.stringify(draft);
  if (body.length > 60_000) {
    delete draft.replay;
    body = JSON.stringify(draft);
    if (body.length > 60_000) body = '{}';
  }
  fetch('/api/rooms/' + room.code + '/leave', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json', 'X-Game-Tab': tabId },
    body,
    keepalive: true,
  }).catch(() => {});
});
window.addEventListener('pageshow', event => {
  if (event.persisted) refreshRoom();
});
let roomPolling = false;

async function refreshRoom() {
  if (!room || busy || roomPolling) return;
  const observed = room;
  const path = 'rooms/' + observed.code;
  roomPolling = true;
  try {
    if (observed.phase === 'results') {
      const next = await request(path + '/status');
      if (next.showing && next.mode === observed.album?.mode && next.step === observed.step && next.host === observed.host &&
          next.spectator === observed.spectator) {
        if (room === observed && !busy) {
          room.roster = next.roster;
          room.watchers = next.watchers || [];
          updateParticipantLists();
          clearPollFailure('room-poll');
        }
        return;
      }
    }
    const updated = await request(path);
    if (room === observed && !busy) {
      display(updated);
      clearPollFailure('room-poll');
    }
  } catch (error) {
    if (room === observed && !busy && !handleRoomExpiry(error, true) && !await recoverSession(error)) {
      const message = error.status ? error.message : 'Связь с игрой прервалась. Пробуем подключиться…';
      showPollFailure('room-poll', room.code, message);
    }
  } finally {
    roomPolling = false;
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (room?.deadline) syncDraft(Math.max(0, Math.ceil((room.deadline - Date.now()) / 1000)), true);
  } else refreshRoom();
});
if (inTelegram && telegram.isVersionAtLeast?.('8.0')) telegram.onEvent('activated', refreshRoom);
setInterval(refreshRoom, 500);
setInterval(updateClock, 250);
setInterval(refreshChat, 1500);
