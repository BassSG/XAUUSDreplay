let registration: Promise<ServiceWorkerRegistration> | undefined;

export function registerAppWorker() {
  const base = import.meta.env.BASE_URL;
  return registration ??= navigator.serviceWorker.register(base + 'sw.js', {
    scope: base,
    updateViaCache: 'none',
  }).catch(error => {
    registration = undefined;
    throw error;
  });
}
