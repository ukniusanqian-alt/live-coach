// 离线准备与跟练并行。版本交接由浏览器处理，这里只更新提示。
export async function prepareOffline(show) {
  const failed = () => show('error', '还没存好，联网时可以照常使用。请检查剩余空间，再重新打开。');
  const progress = n => show('saving', '正在存到手机里，第一次要等一会儿（' + n + '%）');
  try {
    const service = navigator.serviceWorker;
    if (!service) return show('error', '这里无法保存离线文件，请保持联网使用。');
    progress(0);
    const registration = await service.register('./sw.js', {scope:'./', updateViaCache:'none'});
    const current = () => registration.installing || registration.waiting || registration.active;
    service.addEventListener('message', ({data, source}) => {
      if (data?.type !== 'offline' || source !== current()) return;
      if (data.state === 'ready') {
        show('ready', '已存好，没网也能用' + (registration.waiting ? '。关闭所有跟练页后再打开，就用新版。' : ''));
      } else if (data.state === 'saving') progress(data.percent);
      else failed();
    });
    const watched = new WeakSet();
    function check() {
      const worker = current();
      if (!worker) return failed();
      if (!watched.has(worker)) {
        watched.add(worker);
        worker.addEventListener('statechange', () => {
          if (worker.state === 'redundant' && !registration.active) failed();
          else check();
        });
      }
      try { worker.postMessage({type:'status'}); } catch { failed(); }
    }
    registration.addEventListener('updatefound', check);
    check();
  } catch { failed(); }
}
