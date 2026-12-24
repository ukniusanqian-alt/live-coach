// 预先录好的声音。手机自带朗读在苹果主屏幕图标里常常不出声（嗓音读不到、静音开关压住），
// 所以先用电脑录好每句话、每个数和动作名，打成一个包；网页的音频元素不受静音开关管。
// 这里不联网、不录音，只播放包里的片段。包没装好或句子拼不全时，返回 false，交回手机朗读。

const PUNCT = /[，。、！？,.!?：:；;]+/;

// 把一句话拆成包里有的片段：按标点分段，每段从左到右取最长的已有片段。拼不全返回 null。
export function segment(text, has, longest = 24) {
  const out = [];
  for (const part of String(text).replace(/\s+/g, '').split(PUNCT)) {
    let i = 0;
    while (i < part.length) {
      let hit = '';
      for (let n = Math.min(longest, part.length - i); n > 0; n--) {
        const piece = part.slice(i, i + n);
        if (has(piece)) { hit = piece; break; }
      }
      if (!hit) return null;
      out.push(hit);
      i += hit.length;
    }
  }
  return out.length ? out : null;
}

// 动作名去掉括号里的说明，和页面上报的名字一致。
export const spokenName = name => String(name).replace(/[（(].*$/, '');

export function createVoice(base = './', onPlaying = () => {}) {
  let urls = null, longest = 1, player = null, queue = [], playing = false, unlocked = false, loading = null;

  async function load() {
    if (urls) return true;
    if (!loading) loading = (async () => {
      const [index, pack] = await Promise.all([
        fetch(base + 'voice/index.json', {mode:'same-origin', redirect:'error'}).then(r => { if (!r.ok) throw Error(); return r.json(); }),
        fetch(base + 'voice/pack.bin', {mode:'same-origin', redirect:'error'}).then(r => { if (!r.ok) throw Error(); return r.blob(); })
      ]);
      const map = new Map();
      // 用本机地址播放片段，避免手机播放器对离线缓存发分段请求时取不到。
      for (const [text, [offset, size]] of Object.entries(index.clips))
        map.set(text, URL.createObjectURL(pack.slice(offset, offset + size, 'audio/mp4')));
      longest = Math.max(...Array.from(map.keys(), k => k.length));
      urls = map;
      return true;
    })().catch(() => { loading = null; return false; });
    return loading;
  }

  function next() {
    const url = queue.shift();
    if (!url) { playing = false; return; }
    playing = true;
    player.src = url;
    const started = player.play();
    if (started?.catch) started.catch(() => { queue = []; playing = false; });
  }

  // 必须在点按里调用：苹果只允许点按时第一次出声的那个播放器以后自己出声。
  function unlock() {
    if (unlocked || typeof Audio === 'undefined') return;
    player = new Audio();
    player.preload = 'auto';
    player.addEventListener('ended', next);
    player.addEventListener('error', next);
    player.addEventListener('playing', () => { if (player.src.startsWith('blob:')) onPlaying(); });
    // 一段极短的静音，只为在点按里放一次。
    player.src = 'data:audio/mp4;base64,AAAAHGZ0eXBNNEEgAAACAE00QSBpc29taXNvMgAAAwdtb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAAMwABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAACMXRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAMwAAAAAAAAAAAAAAAQEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAACRlZHRzAAAAHGVsc3QAAAAAAAAAAQAAADIAAAQAAAEAAAAAAaltZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAFYiAAAIT1XEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAAFUbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAEYc3RibAAAAGpzdHNkAAAAAAAAAAEAAABabXA0YQAAAAAAAAABAAAAAAAAAAAAAQAQAAAAAFYiAAAAAAA2ZXNkcwAAAAADgICAJQABAASAgIAXQBUAAAAAAD6AAAAJZQWAgIAFE4hW5QAGgICAAQIAAAAgc3R0cwAAAAAAAAACAAAAAgAABAAAAAABAAAATwAAABxzdHNjAAAAAAAAAAEAAAABAAAAAwAAAAEAAAAgc3RzegAAAAAAAAAAAAAAAwAAABUAAAAEAAAABAAAABRzdGNvAAAAAAAAAAEAAAMzAAAAGnNncGQBAAAAcm9sbAAAAAIAAAAB//8AAAAcc2JncAAAAAByb2xsAAAAAQAAAAMAAAABAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2Mi4xMi4xMDIAAAAIZnJlZQAAACVtZGF03gIATGF2YzYyLjI4LjEwMgACMEAOARggBwEYIAc=';
    const p = player.play();
    if (p?.catch) p.catch(() => {});
    unlocked = true;
  }

  function say(text, interrupt = false) {
    if (!urls || !player) return false;
    const pieces = segment(text, k => urls.has(k), longest);
    if (!pieces) return false;
    if (interrupt) { queue = []; player.pause(); playing = false; }
    queue.push(...pieces.map(k => urls.get(k)));
    if (!playing) next();
    return true;
  }

  function cancel() {
    queue = [];
    playing = false;
    if (player) player.pause();
  }

  return {load, unlock, say, cancel, get busy() { return playing || queue.length > 0; }, get ready() { return Boolean(urls); }};
}
