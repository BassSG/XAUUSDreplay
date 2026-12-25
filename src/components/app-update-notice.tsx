import {useEffect, useState} from 'react';
import {registerAppWorker} from '../lib/app-worker';
import './app-update-notice.css';

export default function AppUpdateNotice({beforeReload}: {beforeReload: () => Promise<void>}) {
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const release = document.querySelector<HTMLMetaElement>('meta[name="ebw-release"]')?.content;
    if (!release || !('serviceWorker' in navigator)) return;
    const worker = navigator.serviceWorker;
    let lastCheck = 0;
    const announce = () => worker.controller?.postMessage('EBW_CHECK_RELEASE');
    const receive = (event: MessageEvent) => {
      if (event.source === worker.controller && event.data?.type === 'EBW_WORKER_RELEASE' &&
          typeof event.data.release === 'string') setReady(release !== event.data.release);
    };
    const check = () => {
      if (document.hidden) return;
      announce();
      if (Date.now() - lastCheck < 30_000) return;
      lastCheck = Date.now();
      void registerAppWorker().then(registration => {
        if (registration.active) return registration.update();
      }).catch(() => {});
    };
    const reconnect = () => {
      lastCheck = 0;
      check();
    };
    worker.addEventListener('message', receive);
    worker.addEventListener('controllerchange', announce);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    window.addEventListener('focus', check);
    window.addEventListener('online', reconnect);
    const interval = window.setInterval(check, 2 * 60_000);
    check();
    return () => {
      worker.removeEventListener('message', receive);
      worker.removeEventListener('controllerchange', announce);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('online', reconnect);
      window.clearInterval(interval);
    };
  }, []);

  async function apply() {
    setSaving(true);
    setError('');
    try {
      await beforeReload();
      location.reload();
    } catch {
      setSaving(false);
      setError('บันทึกงานล่าสุดไม่สำเร็จ ลองอีกครั้งเมื่อพร้อม');
    }
  }

  return ready && <section className="app-update-notice" aria-label="อัปเดต EBW">
    <p role="status">EBW รุ่นใหม่พร้อมใช้งาน</p>
    <button type="button" className="primary" disabled={saving} onClick={() => void apply()}>
      {saving ? 'กำลังบันทึก…' : 'บันทึกและอัปเดต'}
    </button>
    {error && <p role="alert">{error}</p>}
  </section>;
}
