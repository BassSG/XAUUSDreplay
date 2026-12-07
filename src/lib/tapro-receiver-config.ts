// The GitHub Pages build is static: it must run on the TAProSignalLog CSV alone.
// A receiver is used only when an explicit HTTPS origin is configured at build
// time (or on the local Vite dev server, where the bundled receiver exists).
export type TaproReceiverMode = 'csv' | 'events' | 'live';

export type TaproReceiverConfig = {
  enabled: boolean;
  origin: string;
  eventsUrl: string;
  streamUrl: string;
};

export function taproReceiverConfig(configured: string | undefined | null, dev: boolean): TaproReceiverConfig {
  const value = String(configured ?? '').trim();
  if (value) {
    const origin = value.replace(/\/+$/, '');
    return {
      enabled: true,
      origin,
      eventsUrl: origin + '/api/tapro-events',
      streamUrl: origin + '/api/tapro-events/stream',
    };
  }
  // Local dev mounts server/tapro-webhook.ts on the same origin. Production
  // does not, so an unset URL means CSV only and no /api requests at all.
  if (dev) {
    return {enabled: true, origin: '', eventsUrl: '/api/tapro-events', streamUrl: '/api/tapro-events/stream'};
  }
  return {enabled: false, origin: '', eventsUrl: '', streamUrl: ''};
}

/** Only an actually connected stream may read as Live; polling is shown as Events. */
export function taproReceiverLabel(mode: TaproReceiverMode): 'CSV' | 'Events' | 'Live' {
  return mode === 'live' ? 'Live' : mode === 'events' ? 'Events' : 'CSV';
}
