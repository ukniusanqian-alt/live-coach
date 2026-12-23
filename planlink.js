// 只处理计划和网址片段，不接触页面、存储或网络。
const maxBytes = 64 * 1024;
const maxCompressed = maxBytes + 1024; // 不易压缩的数据可能多出少量块头。
const tooLarge = '这份计划太大了，请缩短后再装。';
const badLink = '计划链接不完整，请重新复制整条链接。';
const badPlan = '计划内容不对，请检查日期、动作和每组目标。';

function check(ok, message = badPlan) {
  if (!ok) throw new Error(message);
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string';
const named = value => text(value) && value.trim().length > 0;
const list = value => Array.isArray(value) && value.length > 0;
function date(value) {
  if (!text(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value);
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === value;
}

function checkedBytes(plan) {
  check(object(plan) && date(plan.date) && object(plan.plans) && object(plan.schedule));
  const keys = Object.keys(plan.plans);
  check(keys.length && keys.every(k => named(k) && !(k in Object.prototype)));
  const scheduled = key => ['休', '轻', '网球'].includes(key) || keys.includes(key);
  check(scheduled(plan.today));
  for (const [day, key] of Object.entries(plan.schedule)) check(date(day) && scheduled(key));
  for (const part of Object.values(plan.plans)) {
    check(object(part) && text(part.rest) && list(part.moves));
    for (const m of part.moves) {
      check(object(m) && named(m.name) && text(m.sets) && text(m.weight) && text(m.tempo)
        && (m.how === undefined || text(m.how)) && list(m.rounds));
      for (const r of m.rounds) {
        // 出计划时无法拆开的目标为 0，表示不播报上限。
        check(object(r) && text(r.label) && typeof r.reverse === 'boolean'
          && Number.isSafeInteger(r.target) && r.target >= 0 && ['下', '秒'].includes(r.unit));
      }
    }
  }
  let json;
  try { json = JSON.stringify(plan); } catch { throw new Error(badPlan); }
  check(json.length <= maxBytes, tooLarge);
  const bytes = new TextEncoder().encode(json);
  check(bytes.length <= maxBytes, tooLarge);
  return bytes;
}

export function validatePlan(plan) {
  checkedBytes(plan);
  return plan;
}

function base64url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function encodePlan(plan) {
  const bytes = checkedBytes(plan);
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const packed = new Uint8Array(await new Response(stream).arrayBuffer());
    if (packed.length <= maxCompressed) return '#z=' + base64url(packed);
  } catch { /* 浏览器不支持原始压缩时，直接装入原文。 */ }
  return '#p=' + base64url(bytes);
}

async function unpack(bytes) {
  let reader;
  try {
    reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  } catch {
    throw new Error('这个浏览器不能解压计划，请改用未压缩的计划链接。');
  }
  // 一边解压一边检查，防止很短的链接展开后占满手机内存。
  const plain = new Uint8Array(maxBytes);
  let size = 0;
  for (;;) {
    let chunk;
    try { chunk = await reader.read(); }
    catch { throw new Error('计划解不开，请重新复制整条链接。'); }
    if (chunk.done) return plain.subarray(0, size);
    if (size + chunk.value.length > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(tooLarge);
    }
    plain.set(chunk.value, size);
    size += chunk.value.length;
  }
}

export async function decodePlan(input) {
  check(text(input), badLink);
  const fragment = input.slice(input.indexOf('#') + 1).trim();
  const limit = fragment.startsWith('z=') ? maxCompressed : maxBytes;
  check(fragment.length <= Math.ceil(limit * 4 / 3) + 2, tooLarge);
  check(/^[zp]=[\w-]+$/.test(fragment), badLink);
  const payload = fragment.slice(2);
  let binary;
  try { binary = atob(payload.replaceAll('-', '+').replaceAll('_', '/')); }
  catch { throw new Error(badLink); }
  const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  check(base64url(bytes) === payload, badLink);
  const plain = fragment.startsWith('z=') ? await unpack(bytes) : bytes;
  let plan;
  try { plan = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(plain)); }
  catch { throw new Error(badLink); }
  return validatePlan(plan);
}
