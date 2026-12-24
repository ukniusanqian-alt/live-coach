import {Coach, CameraOrientation} from './engine.js';
import {getMove, moves} from './moves.js';
import {Training} from './session.js';
import {decodePlan, encodePlan, validatePlan} from './planlink.js';
import {prepareOffline} from './offline.js';
import {createVoice} from './voice.js';

const $ = id => document.getElementById(id);
const video = $('video'), canvas = $('skeleton'), pen = canvas.getContext('2d');
const query = new URLSearchParams(location.search);
const replay = query.has('src');
// 本机成品保留原来的记录键。静态托管时按项目子目录分开保存。
const localRecords = document.documentElement.dataset.localRecords;
const storageKey = 'liveCoach:' + location.pathname.replace(/index\.html$/, '') + ':';
const planKey = storageKey + 'plan';
function readSetting(key) {
  try { return localStorage.getItem(storageKey + key); } catch { return null; }
}
function saveSetting(key, value) {
  try { localStorage.setItem(storageKey + key, value); }
  catch { note('storeNote', '这次选择只能在当前页面生效。'); }
}
const src = query.get('src');
const model = query.get('model') === 'full' ? 'full' : 'lite';
const rate = Math.min(4, Math.max(0.25, Number(query.get('rate')) || 1));
const day = (date = new Date()) => new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const label = (id, text = '') => {
  if ($(id).textContent !== String(text)) $(id).textContent = text;
};
function note(id, message = '') {
  label(id, message);
  $(id).hidden = !message;
}
function el(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
const clock = () => performance.now() / 1000;
let plans, training, coach, definition, detector, delegate;
let view, detectorMode, rotated;
let running = false, busy = false, hand = false;
let facing = readSetting('camera') === 'environment' ? 'environment' : 'user';
let muted = replay || readSetting('mute') === '1';
let clipURL, wake, startTime, lastFrame, processed, wallStart, generation = 0;
let timer, frameCallback, message = '', messageUntil = 0, hint = '', hintSince = null;
let preparationTimer, sawPerson = false, warned = false, nextWarning = 0, lastRep = -Infinity;
const previewed = new WeakSet();
let lastHold = 0, manualTimer = false, carry = 0, manualFrom = 0;
const now = () => replay ? video.currentTime : clock() - startTime;
const hold = t => carry + (manualTimer ? Math.max(0, t - manualFrom) : (coach?.hold || 0));
const handOnly = () => hand || !definition;
const shortName = name => name.replace(/[（(].*$/, '');
const announceMove = () => shortName(training.item.name) + '，' + training.round.label + '第' + training.number + '组';

// 只使用浏览器列为本机的中文嗓音，不把语音请求交给网络服务。
const synth = window.speechSynthesis;
function voice() {
  const voices = synth?.getVoices().filter(v => v.localService && /^(zh|cmn)/i.test(v.lang)) || [];
  return voices.find(v => /CN|Hans/i.test(v.lang)) || voices[0];
}
// 苹果手机主屏幕图标里嗓音列表常常一开始是空的：空的时候不挑嗓音，交给手机自带中文嗓音念，
// 否则点「开始」那一下念不出来，整组都会没声（苹果只认点按时念的第一句）。
let heard = false;
// 先放录好的声音（静音开关压不住、不靠手机嗓音）；包没装好或句子拼不全，才交给手机朗读。
const clips = createVoice('./', () => { heard = true; note('soundNote'); });
if (!replay) clips.load();
function say(text, interrupt = false) {
  if (muted || !text) return;
  if (clips.say(text, interrupt)) {
    if (interrupt) synth?.cancel();
    return true;
  }
  if (!synth) return;
  const speaker = voice();
  const listEmpty = !synth.getVoices().length;
  if (!speaker && !listEmpty) return note('soundNote', '没有可用的本机中文语音，请看屏幕提示。');
  note('soundNote');
  if (interrupt) synth.cancel();
  const line = new SpeechSynthesisUtterance(text);
  if (speaker) { line.voice = speaker; line.lang = speaker.lang; }
  else line.lang = 'zh-CN';
  line.rate = 1.12;
  line.onstart = () => { heard = true; note('soundNote'); };
  line.onerror = e => {
    if (!muted && !['canceled', 'interrupted'].includes(e.error))
      note('soundNote', '朗读未能播放，请检查设备声音或切换声音开关。');
  };
  synth.resume();
  synth.speak(line);
  return true;
}

// 只在收到识别结果时检查取景，不让歇息时间累积成三秒。
// 这些句子只排队。报数到来时可以清掉提示，反过来不允许。
function framingFeedback(suggestion, t) {
  if (replay || training.rest || handOnly() || manualTimer) return;
  // 首帧起计，只在正常和异常之间切换时重新计时。屏幕照常显示最新问题。
  if (hintSince == null || Boolean(hint) !== Boolean(suggestion)) hintSince = t;
  hint = suggestion;
  if (training.live || t - lastRep < 15 || muted || clips.busy || synth?.speaking || synth?.pending) return;
  if (!hint) {
    // 首次摆好只说开练。以后只有确实念过问题才说恢复，绝不提前解除十秒间隔。
    if (sawPerson && !warned) return;
    if (t - hintSince < (sawPerson ? 2 : 1)) return;
    if (say(sawPerson ? '好了，看到你了' : '看到你了，开始吧')) {
      if (warned) nextWarning = Math.max(nextWarning, now() + 8);
      sawPerson = true;
      warned = false;
    }
  } else if (t - hintSince >= 3 && t >= nextWarning) {
    const positioning = coach.positioning && hint === definition.camera;
    if (say(positioning ? '请摆好起始姿势，让我看到全身' : hint)) {
      warned = true;
      // 按实际送出朗读的时刻计时，避免探测耗时挤掉两句之间的间隔。
      nextWarning = now() + 10;
    }
  }
}
voice();
synth?.addEventListener?.('voiceschanged', () => {
  if (running && !muted && voice()) note('soundNote');
});
function showSound() {
  $('mute').setAttribute('aria-pressed', String(muted));
  label('mute', muted ? '声音关' : '声音开');
}
showSound();
$('mute').onclick = () => {
  muted = !muted;
  showSound();
  if (!replay) saveSetting('mute', muted ? '1' : '0');
  if (muted) { clips.cancel(); synth?.cancel(); note('soundNote'); }
  else { clips.unlock(); say('声音已打开', true); }
};

async function stayAwake() {
  if (document.hidden || !running || wake || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!running || document.hidden || wake) return lock.release();
    wake = lock;
    lock.addEventListener('release', () => { if (wake === lock) wake = null; });
  } catch { /* 低电量或不支持时保持正常跟练。 */ }
}
document.addEventListener('visibilitychange', stayAwake);

// 一次训练一个键，改数与撤销只更新本次的记录，不覆盖其他标签页。
const prefix = localRecords || storageKey + 'sets:';
let sessionKey, memoryOnly = false;
const records = new Map();
try {
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) {
    const rows = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(rows)) records.set(key, rows);
  }
} catch { memoryOnly = true; }
function todayRows() {
  return Array.from(records.values()).flat().filter(r => r.startedAt && day(new Date(r.startedAt)) === day())
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
const duration = s => s == null ? '未测' : Number(s).toFixed(1) + ' 秒';
function breakdown(row, parent, expand = false) {
  const detail = el('details', '');
  const time = replay && expand ? '' : new Date(row.startedAt).toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'}) + ' · ';
  detail.open = expand;
  detail.append(el('summary', time + shortName(row.move) + ' · 第 ' + row.round + ' 组 · ' + row.count + ' ' + row.unit));
  detail.append(el('p', '用时 ' + duration(row.duration) + (row.restBefore == null ? '' : '，组前歇了 ' + duration(row.restBefore))));
  row.reps.forEach((rep, i) => {
    const span = rep.manual ? '手动补记' : duration(rep.start) + ' 至 ' + duration(rep.end);
    const timing = '上 ' + duration(rep.up) + '，顶停 ' + duration(rep.top)
      + '，下 ' + duration(rep.down) + '，底停 ' + duration(rep.bottom);
    const gap = rep.missing ? '，顶端有 ' + duration(rep.missing) + ' 未识别' : '';
    const text = rep.manual ? span : span + '。' + timing + gap + (i >= 3 && rep.full === false ? '，幅度偏小' : '');
    detail.append(el('p', (rep.side ? rep.side + '侧 · ' : '') + '第 ' + (i + 1) + ' 下 · ' + text));
  });
  parent.append(detail);
}
function historyView() {
  const rows = todayRows();
  $('history').replaceChildren();
  if (!rows.length) $('history').append(el('p', '今天还没有结束的组。'));
  for (const r of rows.reverse()) breakdown(r, $('history'));
  $('export').disabled = !rows.length;
  note('storeNote', memoryOnly ? '本机存储不可用。关闭页面前，请先导出记录。' : '');
}
function save() {
  if (replay) return;
  records.set(sessionKey, training.rows);
  try {
    if (training.rows.length) localStorage.setItem(sessionKey, JSON.stringify(training.rows));
    else localStorage.removeItem(sessionKey);
  } catch { memoryOnly = true; }
  historyView();
}
$('export').onclick = () => {
  const blob = new Blob([JSON.stringify({date: day(), sets: todayRows()}, null, 2)], {type:'application/json'});
  const link = el('a', '');
  link.href = URL.createObjectURL(blob);
  link.download = '实时教练_' + day() + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};

function newTraining(plan, index = 0) {
  training = new Training(plan, plans[plan].moves, Date.now(), index, replay);
  sessionKey = prefix + Date.now() + '.' + Math.random().toString(36).slice(2);
  updateMove();
}
function resetDetector(preserve = false) {
  carry = 0;
  manualTimer = false;
  lastHold = 0;
  warned = false;
  hint = '';
  hintSince = null;
  message = '';
  const reverse = !!training.round.reverse;
  if (!running || handOnly() || training.done) coach = null;
  // 自动收组的同一帧，另一只手可能已经完成第一下。原动作与方向不变时沿用它。
  else if (!preserve || coach?.move !== definition || coach.reverse !== reverse) {
    coach = new Coach(definition, {aspect:inputAspect(), reverse, camera:!replay});
  }
  pen.clearRect(0, 0, canvas.width, canvas.height);
}
function updateMove(preserve = false) {
  const {item, plan, moves, index, rows} = training;
  definition = getMove(item.name);
  resetDetector(preserve);
  label('move', item.name);
  note('untested', definition?.tested === false ? '还没考过，数错了点加一减一' : '');
  label('goal', item.sets + (item.weight && !item.sets.includes(item.weight) ? ' · ' + item.weight : ''));
  label('tempo', definition?.tempo || item.tempo || '');
  label('position', definition?.camera || '这个动作还不会自动数，手动点。');
  label('how', item.how || '');
  label('tested', !definition ? '手动记录' : definition.tested
    ? '考过 · 有历史关节样本，实际计数仍需核对。'
    : '没考过 · 暂无历史样本，注意核对次数。');
  label('planTitle', replay ? '录像动作' : activePlan ? plan + '训练' : '自由练 · 选动作');
  $('planTools').hidden = replay || running || busy;
  label('planProgress', (index + 1) + ' / ' + moves.length);
  for (const tab of $('tabs').children) {
    tab.disabled = busy || running;
    tab.setAttribute('aria-pressed', String(tab.textContent === plan));
  }
  $('prev').disabled = busy || !index;
  $('next').disabled = busy || index + 1 >= moves.length;
  $('list').replaceChildren();
  moves.forEach((move, i) => {
    const b = el('button', '');
    const count = rows.filter(r => r.moveIndex === i).length;
    b.append(el('span', (i + 1) + '　' + shortName(move.name)));
    b.append(el('small', count + ' / ' + move.rounds.length + ' 组'));
    b.classList.toggle('selected', i === index);
    if (i === index) b.setAttribute('aria-current', 'step');
    b.disabled = busy;
    b.onclick = () => jump(i);
    $('list').append(b);
  });
  render(running ? now() : 0);
}
function jump(index) {
  if (busy || training.index === index) return;
  if (running && training.live) {
    if (!confirm('换动作前，保存当前已数出的次数并结束这组？')) return;
    commit(now(), hold(now()));
  }
  training.index = index;
  training.clear();
  updateMove();
  if (running) say(announceMove(), true);
}
// 标题两边的箭头：上一个、下一个动作。到头时按钮本身是灰的，这里再挡一次越界。
for (const [id, step] of [['prev', -1], ['next', 1]]) {
  $(id).onclick = () => {
    const target = training.index + step;
    if (target >= 0 && target < training.moves.length) jump(target);
  };
}
function flash(text, t, seconds = 4) {
  message = text;
  messageUntil = t + seconds;
}
const remaining = (rest, t) => Math.max(0, Math.ceil(rest.until - t));
function render(t) {
  const {round, number, rest, done, live, item} = training;
  const previous = rest?.row;
  const value = done ? previous.count : rest ? remaining(rest, t) : training.count(hold(t));
  const unit = done ? previous.unit : rest ? '秒' : round.unit;
  const roundNumber = number > item.rounds.length && !replay
    ? '加练第 ' + (number - item.rounds.length) + ' 组'
    : '第 ' + number + ' 组' + (replay ? '' : ' / ' + item.rounds.length);
  label('round', done ? '已到最后一组' : (round.label ? round.label + ' · ' : '') + roundNumber);
  label('phase', done ? '最后一组' : rest ? '歇息倒计时' : !running ? '目标' : live ? (training.timed ? '已撑' : '已完成') : '准备');
  const display = !running && round.target ? round.target : value;
  label('number', display);
  $('number').classList.toggle('wide', display >= 100);
  label('unit', unit + (running && !rest && round.target ? ' / ' + round.target + ' ' + unit : ''));
  const ratio = done ? 1 : rest ? 1 - value / (rest.until - previous.end) : value / round.target;
  $('progress').style.width = 100 * Math.min(1, Math.max(0, ratio || 0)) + '%';
  label('hold', running && !rest && !training.timed && coach?.hold >= 0.5 ? '已停 ' + duration(coach.hold) : '');
  let tip = '', warn = false;
  if (done) tip = memoryOnly ? '最后一个动作已完成，请先导出记录。' : '最后一个动作已完成，记录已保存在本机。';
  else if (rest) tip = '接下来 · ' + announceMove();
  else if (!definition) tip = '这个动作还不会自动数，手动点';
  else if (busy) tip = '正在准备，请稍候。';
  else if (!running) tip = definition.camera;
  else if (message && t < messageUntil) tip = message;
  else if (hint && t - hintSince > 0.4) { tip = hint; warn = true; }
  else if (training.timed && live) tip = '正在计时，撑完后可以点结束这组。';
  else if (training.timed && !hand) tip = '摆好侧桥姿势会自动计时，也可以手动点开始计时。';
  else if (hand) tip = training.timed ? '点开始计时，撑完后点结束这组。' : '做完一下就点加一下，整组做完点结束这组。';
  else tip = live ? '正在跟练，按自己的节奏做。'
    : replay ? '直接开始做，确认开组后会报当前次数，前几下也算。'
    : '做完第一下会报数，连续两下确认开组。';
  label('hint', tip);
  $('hint').classList.toggle('warn', warn);
  note('correction', previous ? '刚练完 · ' + shortName(previous.move) + ' ' + previous.count + ' ' + previous.unit + '，可在这里改数' : '');
  const timed = previous ? previous.unit === '秒' : training.timed;
  label('minus', timed ? '− 减一秒' : '− 减一下');
  label('plus', timed ? '＋ 加一秒' : '＋ 加一下');
  label('finish', done ? '完成训练' : rest ? '跳过歇息' : training.timed && !live ? '开始计时' : '结束这组');
  $('plus').disabled = timed && !previous && !live;
  $('minus').disabled = previous ? previous.count <= 1 : value <= 0;
  $('discard').disabled = !previous && !live;
  $('finish').disabled = !rest && !live && !training.timed;
  $('swap').hidden = !running || hand || replay || done;
  $('toHand').hidden = !running || hand || replay || done;
  const status = handOnly() || manualTimer ? '手动记录' : modelLabel() + ' · ' + delegateLabel();
  label('status', status + (wake ? ' · 屏幕常亮' : ''));
}
function modelLabel() { return model === 'lite' ? '轻量模型' : '完整模型'; }
function delegateLabel() { return delegate === 'GPU' ? '图形加速' : '处理器'; }

function progress(t, cue = '', interrupt = false) {
  const count = training.count(hold(t));
  const target = training.round.target;
  let text = training.timed ? '' : String(count);
  if (training.timed && count && count !== lastHold && count % 5 === 0) text = count + ' 秒';
  lastHold = count;
  if (!training.targetSaid && target > 0 && count >= target) {
    training.targetSaid = true;
    text += '，到目标了';
    flash('已经达到目标。', t);
  }
  if (cue) {
    training.cue = cue;
    text += '。' + cue;
    flash(cue, t, 5);
  }
  say(text, interrupt);
}
function commit(end, seconds, automatic = false) {
  const restSeconds = definition?.rest || 75;
  const row = training.close(end, seconds, restSeconds);
  if (!row) return;
  if (row.unit === '秒') lastRep = row.end;
  save();
  updateMove(automatic);
  const amount = row.unit === '秒' ? '撑了 ' + row.count + ' 秒' : row.count + ' 下';
  // 倒计时从最后一下归位算起，自动判停已经用掉的时间不能再报一遍。
  const left = remaining(training.rest, now());
  const next = training.done ? '最后一个动作已完成。'
    : (left ? '歇 ' + left + ' 秒。' : '') + '接下来，' + announceMove();
  const summary = '这组结束，' + amount + '。' + next;
  if (automatic) return summary;
  say(summary);
}
function restOver() {
  training.rest = null;
  hint = '';
  hintSince = null;
  say('歇够了，' + announceMove());
}
function events(batch, t) {
  const source = coach;
  let counted = false, cue = '', queued = false, summary;
  for (const event of batch) {
    if (source !== coach) break; // 自动换到新动作后，不消费旧动作同帧残留的候选
    // 第一下尚未确认开组也给足静默时间。漏检后仍由引擎原有的判停逻辑收组。
    if (event.type === 'candidate' || event.type === 'rep') lastRep = t;
    if (event.type === 'candidate' && !training.done && source.canPreview(event.rep, training.rest?.row.end)) {
      const next = training.count(hold(t)) + 1;
      if (say(String(next), true)) previewed.add(event.rep);
    }
    if (event.type === 'start') training.begin(event.start);
    if (event.type === 'rep') {
      if (!training.live) training.begin(event.rep.start);
      training.live.reps.push({...event.rep, reportedAt:event.at});
      // 补记只入账一次。若保守地跳过了候选预报，确认时把两个数依次读完。
      if (event.backfill && !previewed.has(event.rep)) queued = say(String(training.count(hold(t))), true);
      counted = true;
      cue ||= event.cue;
    }
    if (event.type === 'end') {
      if (counted) progress(t, cue, !queued);
      counted = queued = false;
      cue = '';
      summary = commit(event.end, event.seconds + carry, true);
    }
  }
  if (counted) progress(t, cue, !queued);
  // 换手时同一帧可能有下一侧的「1」。先清队列报数，再排结束语。
  if (summary) say(summary);
}
function tick() {
  if (!running || busy || training.done) return;
  const t = now();
  if (!replay && coach && t - lastFrame > 0.6) events(coach.tick(t), t);
  const rest = training.rest;
  if (rest && !training.done) {
    const left = remaining(rest, t);
    if (!left) restOver();
    else if (left === 10 && !rest.tenSaid) {
      rest.tenSaid = true;
      say('还有十秒');
    }
  }
  if (training.live && training.timed) progress(t, '', true);
  render(t);
}
for (const delta of [-1, 1]) {
  $(delta === 1 ? 'plus' : 'minus').onclick = () => {
    const t = now();
    if (!training.rest && training.timed && !training.live) return;
    training.adjust(delta, t, hold(t));
    if (!training.rest && delta > 0 && !training.timed) lastRep = t;
    if (training.rest) save();
    else if (training.live) progress(t);
    render(t);
  };
}
$('discard').onclick = () => {
  training.discard();
  updateMove();
  save();
  say('这组不算', true);
  flash('刚才这组已撤销，可以重新开始。', now());
  render(now());
};
$('finish').onclick = () => {
  const t = now();
  if (training.done) return stop();
  if (training.rest) restOver();
  else if (!training.live && training.timed) {
    training.begin(t);
    manualTimer = true;
    manualFrom = t;
    coach = null;
    say('开始计时');
  } else if (training.count(hold(t)) > 0) commit(t, hold(t));
  else flash('还没有计数，少数了可以手动加。', t);
  render(t);
};

async function createDetector(device, runningMode) {
  const {FilesetResolver, PoseLandmarker} = await import('./vendor/tasks-vision/vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks('./vendor/tasks-vision/wasm');
  return PoseLandmarker.createFromOptions(files, {
    baseOptions: {modelAssetPath: './models/pose_landmarker_' + model + '.task', delegate: device},
    runningMode, numPoses: 2, outputSegmentationMasks: false
  });
}
async function prepare(device, token) {
  let task;
  const mode = view?.probing && definition ? 'IMAGE' : 'VIDEO';
  try { task = await createDetector(device, mode); }
  catch (error) {
    if (device === 'GPU' && token === generation) return prepare('CPU', token);
    throw error;
  }
  if (token !== generation) { task.close(); return false; }
  detector = task;
  detectorMode = mode;
  delegate = device;
  return true;
}
const bones = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],
  [23,25],[25,27],[24,26],[26,28],[27,29],[29,31],[28,30],[30,32]];
function inputAspect() {
  const aspect = video.videoWidth / video.videoHeight || 9/16;
  return view?.turn ? 1 / aspect : aspect;
}
// 保留原始预览。顺时针 (x,y) → (1-y,x)，逆时针 → (y,1-x)。
function modelInput(turn) {
  if (!turn) return video;
  const {videoWidth:w, videoHeight:h} = video;
  rotated ??= document.createElement('canvas');
  if (rotated.width !== h) rotated.width = h;
  if (rotated.height !== w) rotated.height = w;
  const ctx = rotated.getContext('2d', {alpha:false});
  ctx.setTransform(0, turn, -turn, 0, turn > 0 ? h : 0, turn > 0 ? 0 : w);
  ctx.drawImage(video, 0, 0);
  return rotated;
}
function draw(person, turn = 0) {
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }
  const w = canvas.width, h = canvas.height, scale = Math.max(w,h) / 720;
  pen.clearRect(0, 0, w, h);
  if (!person) return;
  // 只在叠画时做逆变换。前置镜像由同一层 CSS 同时应用于视频和骨架。
  const point = i => {
    if (!(person[i]?.visibility > 0.3)) return;
    const {x,y} = person[i];
    if (turn > 0) return [y * w, (1 - x) * h];
    if (turn < 0) return [(1 - y) * w, x * h];
    return [x * w, y * h];
  };
  pen.lineCap = 'round';
  pen.beginPath();
  for (const [from, to] of bones) {
    const a = point(from), b = point(to);
    if (a && b) { pen.moveTo(...a); pen.lineTo(...b); }
  }
  pen.strokeStyle = '#10392cbd';
  pen.lineWidth = 6 * scale;
  pen.stroke();
  pen.strokeStyle = '#7dffb7';
  pen.lineWidth = 3 * scale;
  pen.stroke();
  pen.fillStyle = '#fff';
  for (let i = 11; i <= 28; i++) {
    if (i > 16 && i < 23) continue;
    const a = point(i);
    if (a) { pen.beginPath(); pen.arc(...a, 4 * scale, 0, Math.PI * 2); pen.fill(); }
  }
}

function requestFrame(token) {
  if (!running || token !== generation || busy || hand) return;
  const callback = async (timestamp, metadata) => {
    if (!running || token !== generation || busy) return;
    const t = replay ? (metadata?.mediaTime ?? video.currentTime) : now();
    if (!video.paused && video.readyState >= 2 && t > lastFrame && !training.done) {
      let people;
      try {
        const probe = view && coach && view.prepare(t, coach, training.live, video.videoWidth / video.videoHeight);
        const mode = probe ? 'IMAGE' : 'VIDEO';
        if (detectorMode !== mode) {
          // 单图之间不沿用跟踪框。切回视频时由 MediaPipe 重建跟踪图，从选定方向重新找人。
          const ready = detector.setOptions({runningMode:mode});
          if (ready) await ready;
          if (token !== generation || busy || !running || frameCallback !== id) return;
          detectorMode = mode;
        }
        if (probe) {
          const prior = view.turn;
          people = view.sample(t, turn => detector.detect(modelInput(turn)).landmarks);
          // 即使两个方向的宽高比一样，也要清掉原跟踪人、半程波形和起点。
          if (view.turn !== prior) coach = new Coach(definition, {aspect:inputAspect(), reverse:coach.reverse, camera:true});
        } else {
          people = detector.detectForVideo(modelInput(view?.turn), Math.round(t * 1000000) / 1000).landmarks;
        }
      } catch {
        if (token !== generation || busy || !running || frameCallback !== id) return;
        if (delegate === 'GPU') return fallback(token);
        return fail('无法继续识别关节，请重新开始或改用手动跟练。');
      }
      lastFrame = t;
      processed++;
      if (coach) {
        if (video.videoWidth && video.videoHeight) coach.resize(inputAspect());
        const batch = coach.push(t, people);
        view?.observe(t, coach);
        draw(people[coach.index], view?.turn);
        const suggestion = coach.hint || '';
        events(batch, t);
        if (replay) {
          if (hint !== suggestion) { hint = suggestion; hintSince = t; }
        } else framingFeedback(suggestion, t);
      } else draw(people[0], view?.turn);
      render(t);
    }
    requestFrame(token);
  };
  const id = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(callback) : requestAnimationFrame(callback);
  frameCallback = id;
}
function cancelFrame() {
  if (frameCallback == null) return;
  if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameCallback);
  else cancelAnimationFrame(frameCallback);
  frameCallback = null;
}
async function fallback(token) {
  busy = true;
  if (replay) video.pause();
  label('hint', '图形加速不可用，正在切换到处理器。');
  try {
    detector?.close();
    detector = null;
    if (!await prepare('CPU', token)) return;
    if (replay) await video.play();
    if (token !== generation) return;
    busy = false;
    requestFrame(token);
  } catch {
    if (token === generation) fail('处理器也无法识别关节，请检查模型文件或改用手动跟练。');
  }
}
function releaseCamera() {
  const stream = video.srcObject;
  if (stream) for (const track of stream.getTracks()) track.stop();
  video.srcObject = null;
}
async function camera(token, onOpen) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: {facingMode: {ideal:facing}, width:{ideal:1280}, height:{ideal:720}, frameRate:{ideal:30,max:30}}
  });
  if (token !== generation) { stream.getTracks().forEach(track => track.stop()); return; }
  video.srcObject = stream;
  onOpen?.();
  const track = stream.getVideoTracks()[0];
  const actual = track.getSettings?.().facingMode || facing;
  $('feed').classList.toggle('mirror', actual === 'user');
  if (actual !== facing) note('error', '没找到指定方向的镜头，已用可用的摄像头。');
  track.onended = () => {
    if (token === generation && running && video.srcObject === stream)
      fail('摄像头已断开，已结束的组仍保留在本机。');
  };
  await video.play();
}
$('swap').onclick = async () => {
  if (!running || busy || hand || replay) return;
  busy = true;
  cancelFrame();
  const token = generation;
  note('error');
  label('hint', '正在切换镜头。');
  facing = facing === 'user' ? 'environment' : 'user';
  const frozen = training.timed && training.live ? hold(now()) : 0;
  releaseCamera();
  try {
    await camera(token);
    if (token !== generation) return;
    saveSetting('camera', facing);
    view.scan();
    detectorMode = null;
    if (!manualTimer) {
      resetDetector();
      carry = frozen;
    }
    busy = false;
    requestFrame(token);
  } catch {
    if (token === generation) fail('无法切换镜头，已保留当前计数并转为手动。');
  }
};

// 镜头断开或用户主动切换只停止识别。已数出的次数与已撑时间原样保留。
function useHand() {
  if (replay || !running || hand) return;
  const t = now();
  generation++;
  busy = false;
  hand = true;
  if (training.live && training.timed) {
    carry = hold(t);
    manualTimer = true;
    manualFrom = t;
  }
  cancelFrame();
  releaseCamera();
  try { detector?.close(); } catch { /* 识别模块已关闭。 */ }
  detector = null;
  view = rotated = null;
  coach = null;
  hint = '';
  message = '';
  $('feed').className = '';
  $('empty').hidden = false;
  label('preview', '手动跟练');
  render(t);
}
$('toHand').onclick = useHand;
function publishReplay(t) {
  const elapsed = Math.max(0.001, clock() - wallStart);
  const fps = +(processed / elapsed).toFixed(2);
  const sourceFps = +(processed / Math.max(t, .001)).toFixed(2);
  const sets = training.rows;
  const counts = sets.map(row => row.count);
  window.__liveCoachResult = {
    model, delegate, fps, sourceFps, frames: processed, duration: t, elapsed,
    rate, counts, sets, reps: sets.flatMap(row => row.reps)
  };
  $('result').hidden = false;
  label('metrics', modelLabel() + ' · ' + delegateLabel() + ' · ' + rate + ' 倍速。实际每秒处理 '
    + fps + ' 帧，原片每秒采到 ' + sourceFps + ' 帧。');
  $('breakdown').replaceChildren();
  for (const row of sets) breakdown(row, $('breakdown'), true);
  const summary = sets.length ? '各组 ' + counts.join('、') + ' ' + sets[0].unit : '没有确认到完整的一组';
  label('hint', '录像结束，' + summary + '。下方可看明细。');
  label('phase', '共 ' + counts.length + ' 组');
  const total = counts.reduce((a,b) => a+b, 0);
  label('number', total);
  $('number').classList.toggle('wide', total >= 100);
  label('unit', training.round.unit + ' · 录像合计');
  label('round', '录像结果');
  label('start', '再放一遍');
}
function teardown() {
  generation++;
  busy = false;
  running = false;
  clearInterval(preparationTimer);
  clearInterval(timer);
  cancelFrame();
  wake?.release().catch(() => {});
  wake = null;
  video.onended = null;
  video.onerror = null;
  video.pause();
  releaseCamera();
  if (replay) {
    video.removeAttribute('src');
    video.load();
    if (clipURL) URL.revokeObjectURL(clipURL);
    clipURL = null;
  }
  try { detector?.close(); } catch { /* 图形上下文已被系统回收。 */ }
  detector = null;
  view = rotated = null;
  $('feed').className = '';
  $('empty').hidden = false;
  label('preview', replay ? '本机录像' : '请让全身入镜');
  $('controls').hidden = true;
  $('initial').hidden = false;
  $('privacy').hidden = false;
  $('start').disabled = false;
  $('cancel').hidden = true;
  $('manual').hidden = replay;
  $('manual').disabled = false;
  hand = false;
  if (replay) {
    training.clear();
    updateMove();
  } else newTraining(training.plan);
}
function stop(complete = false) {
  if (!running) return;
  const t = replay ? Math.max(lastFrame, complete ? video.duration : video.currentTime) : now();
  if (!busy && coach) events(coach.finish(t), t);
  if (training.live) commit(t, hold(t));
  if (!muted) { clips.cancel(); synth?.cancel(); }
  const count = training.rows.length;
  teardown();
  if (replay && complete) publishReplay(t);
  else if (!replay) {
    if (count) label('hint', '本次练了 ' + count + ' 组，可在下方查看和导出。');
    label('start', '重新开始');
  }
}
function fail(message) {
  if (running && !replay) {
    useHand();
    return note('error', '摄像头或关节识别中断，已保留计数，改用手动跟练。');
  }
  if (running) stop(false);
  else teardown();
  note('error', message);
  label('start', replay ? '点这里重试' : '重试');
}
async function start(manual = false) {
  if (busy || running || installing) return;
  closeInstaller();
  const token = ++generation;
  busy = true;
  hand = manual;
  note('error');
  $('start').disabled = true;
  $('cancel').hidden = false;
  $('manual').hidden = true;
  $('manual').disabled = true;
  $('result').hidden = true;
  newTraining(training.plan, training.index);
  label('hint', hand ? '准备手动跟练。' : replay ? '正在加载本机模型和录像。' : '请允许使用摄像头。');
  let failure = '请允许使用摄像头，或先手动跟练。';
  try {
    if (!replay) {
      // 苹果 17 起：声音按「播放」处理，不被静音开关压住（不支持的手机忽略）。
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
      clips.unlock();
      if (say('准备，' + announceMove(), true) && !heard) setTimeout(() => {
        if (!heard && !muted && token === generation)
          note('soundNote', '没出声？看看手机是不是静音（侧边开关或控制中心的铃铛），再把音量调大。');
      }, 3500);
      if (!hand) {
        if (!navigator.mediaDevices?.getUserMedia) {
          failure = '这里不能调用摄像头，请使用本机地址或安全连接。';
          throw Error();
        }
        await camera(token, () => {
          const opened = clock();
          const waiting = () => {
            if (token !== generation || running) return;
            const seconds = Math.floor(clock() - opened);
            label('hint', '摄像头已开，正在准备识别程序。第一次要下载，要等一会儿（已等 ' + seconds + ' 秒）。');
          };
          waiting();
          preparationTimer = setInterval(waiting, 1000);
        });
      }
    } else {
      delete window.__liveCoachResult;
      video.muted = true;
      // 小样先整体读入内存，播放和拖动无需静态服务器支持分段请求。
      failure = '本机录像未能读取，请检查小样文件。';
      const clip = await fetch('./' + src, {cache:'no-store', mode:'same-origin', redirect:'error'});
      if (!clip.ok) throw Error();
      const blob = await clip.blob();
      if (token !== generation) return;
      clipURL = URL.createObjectURL(blob);
      video.src = clipURL;
      video.playbackRate = rate;
    }
    if (token !== generation) return;
    if (!hand) {
      failure = '本机模型没有加载成功，请检查识别文件。';
      view = replay ? null : new CameraOrientation();
      const device = query.get('delegate') === 'cpu' ? 'CPU' : 'GPU';
      if (!await prepare(device, token)) return;
    }
    if (replay) {
      failure = '录像未能播放，请检查本机小样或点重试。';
      await video.play();
      if (token !== generation) return;
      video.playbackRate = rate;
      video.onended = () => { if (token === generation) stop(true); };
      video.onerror = () => { if (token === generation) fail('录像未能读完，请检查本机小样。'); };
    }
    clearInterval(preparationTimer);
    sawPerson = false;
    nextWarning = 0;
    lastRep = -Infinity;
    processed = 0;
    lastFrame = -1;
    wallStart = startTime = clock();
    training.epoch = Date.now();
    running = true;
    busy = false;
    $('cancel').hidden = true;
    $('initial').hidden = true;
    $('controls').hidden = false;
    $('privacy').hidden = true;
    $('empty').hidden = !hand;
    $('feed').classList.toggle('on', !hand);
    if (hand) label('preview', '手动跟练');
    updateMove();
    stayAwake();
    timer = setInterval(tick, 180);
    if (!hand) requestFrame(token);
  } catch {
    if (token === generation) fail(failure);
  }
}
$('cancel').onclick = () => {
  if (busy && !running) {
    if (!muted) { clips.cancel(); synth?.cancel(); }
    teardown();
  }
};
$('start').onclick = () => start(false);
$('manual').onclick = () => start(true);
$('stop').onclick = () => stop(false);
window.addEventListener('pagehide', () => {
  if (running) stop(false);
  else if (busy) teardown();
});

let activePlan, shareLink, displayedDay, installing;
function planNotice(text = '', warn = false) {
  $('planNote').classList.toggle('warn', warn);
  note('planNote', text);
}
function closeInstaller() {
  installing = null;
  $('installer').hidden = true;
  $('install').setAttribute('aria-expanded', 'false');
  $('planInput').value = '';
}
function openInstaller(link = '') {
  $('installer').hidden = false;
  $('install').setAttribute('aria-expanded', 'true');
  label('inputLabel', link ? '未能自动复制，请长按下方链接复制' : '粘贴计划链接或井号后的内容，验证通过后自动装上。');
  label('cancelPlan', link ? '关闭' : '取消');
  $('applyPlan').hidden = $('pastePlan').hidden = !!link;
  const field = $('planInput');
  field.readOnly = !!link;
  field.value = link;
  if (link) {
    field.focus();
    field.select();
  } else {
    // 打开时先让人看到粘贴按钮，避免手机键盘盖住它。
    $('pastePlan').focus();
  }
}
$('install').onclick = () => {
  planNotice();
  if ($('installer').hidden || $('planInput').readOnly) openInstaller();
  else closeInstaller();
};
$('cancelPlan').onclick = closeInstaller;
$('copy').onclick = async () => {
  if (!shareLink) return;
  closeInstaller();
  try {
    // 链接已提前生成，点击后直接调用剪贴板，保留浏览器要求的用户手势。
    await navigator.clipboard.writeText(shareLink);
    planNotice('计划链接已复制。拿到链接的人可以读到计划，请妥善保管。');
  } catch {
    planNotice();
    openInstaller(shareLink);
  }
};

function freeMoves() {
  return moves.map(move => {
    const timed = move.kind === 'hold';
    const target = timed ? move.pause : 12;
    const unit = timed ? '秒' : '下';
    return {
      name:move.name, sets:'3 组 × ' + target + ' ' + unit + ' · 歇 75 秒',
      rounds:Array.from({length:3}, () => ({label:'', target, unit, reverse:false}))
    };
  });
}
function selectPlan(data) {
  activePlan = data;
  displayedDay = day();
  shareLink = '';
  $('tabs').replaceChildren();
  $('copy').hidden = !data;
  if (!data) {
    plans = {'自由练': {moves:freeMoves()}};
    label('today', '还没装计划 · 自由练');
    newTraining('自由练');
    return;
  }
  plans = data.plans;
  const keys = Object.keys(plans);
  const scheduled = data.schedule[displayedDay];
  const valid = key => !['休','轻','网球'].includes(key) && keys.includes(key);
  const selected = valid(scheduled) ? scheduled : valid(data.today) ? data.today : keys[0];
  label('today', valid(scheduled) ? '今天 · ' + scheduled
    : (scheduled ? '今天 · ' + scheduled : '今天未排课') + '，可自选');
  for (const plan of keys) {
    const tab = el('button', plan);
    tab.onclick = () => newTraining(plan);
    $('tabs').append(tab);
  }
  newTraining(selected);
  $('copy').disabled = true;
  encodePlan(data).then(fragment => {
    if (activePlan !== data) return;
    shareLink = location.origin + location.pathname + fragment;
    $('copy').disabled = false;
  }).catch(() => {
    if (activePlan === data) planNotice('这份计划暂时不能生成链接。', true);
  });
}
function savePlan(data) {
  try {
    localStorage.setItem(planKey, JSON.stringify(data));
    planNotice('已装好计划，保存在这个浏览器里。');
  } catch {
    planNotice('计划已打开，但没能存到本机。请保留完整链接，下次用它打开。', true);
  }
}
async function applyPlan(paste = false) {
  const field = $('planInput');
  if (busy || running || $('installer').hidden || field.readOnly) return;
  // 剪贴板授权和解压都可能耗时。只接纳最后一次输入，取消后不能再替换计划。
  const request = Symbol();
  installing = request;
  try {
    if (paste) {
      let text;
      try { text = await navigator.clipboard.readText(); } catch { /* 下方提示手动粘贴。 */ }
      if (installing !== request) return;
      if (!text?.trim()) {
        planNotice('读不到剪贴板，请在框里长按粘贴。', true);
        field.focus();
        return;
      }
      field.value = text;
    }
    const input = field.value;
    if (!input.trim()) return planNotice();
    const data = await decodePlan(input);
    if (installing !== request) return;
    selectPlan(data);
    savePlan(data);
    // 只采用已校验的片段，不打开或沿用粘贴过来的网址。
    const fragment = '#' + input.slice(input.indexOf('#') + 1).trim();
    try { window.history.replaceState(null, '', fragment); }
    catch { planNotice('计划已打开，但网址未更新。请复制计划链接留存。', true); }
    closeInstaller();
  } catch (error) {
    if (installing === request) planNotice(error.message, true);
  } finally {
    if (installing === request) installing = null;
  }
}
$('pastePlan').onclick = () => applyPlan(true);
$('planInput').oninput = $('applyPlan').onclick = () => applyPlan();
async function readPlan() {
  if (location.hash) {
    try {
      const data = await decodePlan(location.hash);
      savePlan(data);
      return data;
    } catch (error) { planNotice(error.message, true); }
  }
  try {
    const raw = localStorage.getItem(planKey);
    if (raw && raw.length <= 65536) return validatePlan(JSON.parse(raw));
  } catch { /* 禁用存储或旧副本损坏时，继续尝试随附计划。 */ }
  if (localRecords) {
    try {
      const response = await fetch('./plan.json', {cache:'no-store', mode:'same-origin', redirect:'error'});
      if (response.ok) return validatePlan(await response.json());
    } catch { /* 本机计划可选。公开版完全不请求此文件。 */ }
  }
  return null;
}
async function load() {
  historyView();
  if (replay) {
    // 测试绝不切到摄像头。公开版未带小样，不向服务器试探路径。
    $('manual').hidden = true;
    $('mute').hidden = true;
    $('back').hidden = false;
    $('tabs').hidden = true;
    label('today', '录像测试 · ' + rate + ' 倍速');
    label('privacy', '只分析本机录像，不使用摄像头，不写入训练记录。');
    label('preview', '本机录像');
    label('start', '播放录像');
    if (!localRecords) return note('error', '这里没有附带测试录像，请点「回到跟练」。');
    const move = getMove(query.get('move'));
    if (!/^testclips\/(?:exam\/)?[\w\u3400-\u9fff-]+\.mp4$/i.test(src || '') || !move) {
      return note('error', '未找到匹配的录像或动作，请使用下方的小样入口。');
    }
    const data = await readPlan();
    const item = Object.values(data?.plans || {}).flatMap(p => p.moves).find(m => m.name === move.name);
    plans = {'录像测试': {moves:[item || {
      name: move.name, sets:'按录像实际计数', how:'', weight:'', tempo:move.tempo,
      rounds:[{label:'', target:0, unit:move.kind === 'hold' ? '秒' : '下', reverse:false}]
    }]}};
    newTraining('录像测试');
  } else {
    if (!localRecords) prepareOffline((state, text) => {
      $('offline').classList.toggle('ready', state === 'ready');
      $('offline').classList.toggle('warn', state === 'error');
      note('offline', text);
    });
    selectPlan(await readPlan());
  }
  $('manual').disabled = false;
  $('start').disabled = false;
  if (replay && query.get('auto') === '1') await start();
}
window.addEventListener('hashchange', async () => {
  if (replay || !location.hash) return;
  if (running || busy || installing) return planNotice('训练结束后请重新打开新链接，装入另一份计划。', true);
  const hash = location.hash;
  try {
    const data = await decodePlan(hash);
    if (location.hash !== hash || running || busy || installing) return;
    closeInstaller();
    selectPlan(data);
    savePlan(data);
  } catch (error) { planNotice(error.message, true); }
});
// 主屏幕可能恢复昨天的页面。只在空闲时切换日期，不中断当前训练。
function resumeDay() {
  if (document.hidden || replay || running || busy || installing || !displayedDay || displayedDay === day()) return;
  historyView();
  selectPlan(activePlan);
}
window.addEventListener('pageshow', resumeDay);
document.addEventListener('visibilitychange', resumeDay);
load().catch(() => note('error', '页面没能准备好，请重新打开。'));
