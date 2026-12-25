import {build, defineConfig, loadEnv, type Plugin} from 'vite';
import react from '@vitejs/plugin-react';
import {liveBridge} from './server/live-bridge';
import {chartAnalysisBridge} from './server/chart-analysis';
import {magicBridge} from './server/magic-plan';
import {deskCalendarBridge} from './server/desk-calendar';
import {taproWebhookBridge} from './server/tapro-webhook';
// The opaque-origin Pine worker takes a standalone bundle in development too.
function livePineDevBundle(): Plugin {
  return {name: 'live-pine-dev-bundle', apply: 'serve', configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] !== server.config.base + 'live-pine-worker.js') return next();
      try {
        const output = await build({configFile: false, publicDir: false, logLevel: 'silent',
          build: {write: false, target: 'es2022', lib: {entry: 'src/lib/pine.worker.ts', formats: ['iife'], name: 'XauLivePine', fileName: 'pine'}}});
        const chunks = (Array.isArray(output) ? output[0] : output);
        if (!('output' in chunks) || chunks.output[0].type !== 'chunk') throw Error('Missing Pine bundle');
        res.setHeader('Content-Type', 'text/javascript');
        res.end(chunks.output[0].code);
      } catch (error) { next(error); }
    });
  }};
}
export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), 'XAU_CHART_ANALYSIS_');
  const openRouterKey = loadEnv(mode, process.cwd(), 'OPENROUTER_').OPENROUTER_API_KEY?.trim() ?? '';
  const taproEnv = loadEnv(mode, process.cwd(), 'TAPRO_');
  return {
    base: '/XAUUSDreplay/',
    plugins: [react(), liveBridge(), livePineDevBundle(), deskCalendarBridge(),
      taproWebhookBridge({token: taproEnv.TAPRO_WEBHOOK_TOKEN?.trim() ?? ''}), magicBridge(openRouterKey), chartAnalysisBridge({
      key: openRouterKey || (env.XAU_CHART_ANALYSIS_KEY?.trim() ?? ''),
      primary: openRouterKey ? 'openrouter' : env.XAU_CHART_ANALYSIS_PRIMARY === 'go' ? 'go' : 'free',
    })],
    worker: {format: 'iife'},
    build: {target: 'es2022', sourcemap: false},
    server: {host: '127.0.0.1', port: 5199, proxy: {
      '/api/forex-history': {target: 'https://win-q8884bo9dqs.tail70c5e1.ts.net:10000', changeOrigin: true,
        rewrite: path => path.replace(/^\/api\/forex-history/, '/api/bars')},
      '/api/forex-preview': {target: 'https://win-q8884bo9dqs.tail70c5e1.ts.net:10000', changeOrigin: true,
        rewrite: path => path.replace(/^\/api\/forex-preview/, '/api/bars/all')},
    }},
  };
});
