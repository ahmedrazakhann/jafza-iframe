import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';
import react from '@vitejs/plugin-react-swc';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import { permissionLists } from './src/ui/manifest-permissions';

// The autorun build (fixtures/autorun.mjs) keeps the optional permissions required, unless it is asked to build with the
// product's lists (WXT_PRODUCT_PERMISSIONS), to check the features without them.
const autorun = !!process.env.WXT_AUTORUN_URL;
const productPermissions = !autorun || !!process.env.WXT_PRODUCT_PERMISSIONS;

// A developer's Axiom dataset for run logs: read from axiom.json ({ token, dataset, domain }) when the file exists, and
// never in an unattended autorun build. The build then holds the token, so `pnpm zip` refuses to pack it (hooks below).
function readAxiom(): { url: string; dataset: string; token: string } | null {
  if (autorun || !existsSync('axiom.json')) return null;
  try {
    const { token, dataset, domain } = JSON.parse(readFileSync('axiom.json', 'utf8')) as Record<string, string>;
    if (!token || !dataset || !domain) throw new Error('it needs token, dataset and domain');
    return { url: `${new URL(domain).origin}/v1/ingest/${encodeURIComponent(dataset)}`, dataset, token };
  } catch (error) {
    console.warn(`[axiom] axiom.json ignored: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
const axiom = readAxiom();

export default defineConfig({
  imports: false,
  // Unattended development builds (fixtures/autorun.mjs) go elsewhere, so dist/ stays a normal build.
  outDir: !autorun ? 'dist' : productPermissions ? '.output/autorun-product' : '.output/autorun',
  outDirTemplate: '',
  alias: {
    '@src': 'src',
  },
  manifest: {
    // The name, description and the strings Chrome shows itself follow Chrome's language (public/_locales).
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    minimum_chrome_version: '125',
    // A fixed public key gives every unpacked build the same extension ID, which the local form registry page needs.
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnD0x5Ji5UVb2BcXM2JkMfbH9Yhzcn4pbz4w0r8mKK8Vj3k8XLXqeoC8Rm5UombecJcoFbjs1IWgYGYUJ3c3bcNr9wSNdm8eTahAfWSGFgXb3qX8JJ+mor1BHsl2jbaMLXbdK3Dhn2QeTigFXbmQsKX+m9GtCX4IOZY177Lqz/wI462sxw+3m7yzly63Ps5ToISzunLAmaBaVIOa2myqBkGhbcDObHb2BVuYGMzoDD85rpe/0zYq06bNkQdFuRWQ0QluoCeFzvueK1lz7Pwpw0f2IpgRDzHK0we15BYEmbSx9AUM4Ay43D/kzG0Nyz/mLAkQ6sdfKGA6UWlfTK+eTMQIDAQAB',
    host_permissions: ['<all_urls>'],
    // The local form registry page sends form details to the extension (src/extension/form-push.ts).
    externally_connectable: { matches: ['http://localhost:9000/*', 'https://chrome-pluggin-jev-admin.vercel.app/'] },
    ...permissionLists(productPermissions ? 'product' : 'autorun'),
    action: { default_icon: 'icon-32.png', default_title: '__MSG_actionTitle__' },
    icons: { 128: 'icon-128.png' },
    commands: {
      'open-panel': { suggested_key: { default: 'Alt+Shift+N' }, description: '__MSG_commandOpenPanel__' },
      'open-test-panel': { description: 'Open the browser control test panel (developers)' },
    },
  },
  // `pnpm zip` packs dist/ into dist-zip/, outside the folder Chrome loads.
  zip: {
    artifactTemplate: '../dist-zip/{{name}}-{{version}}.zip',
    exclude: ['**/*.map'],
  },
  hooks: {
    'zip:extension:start': () => {
      if (axiom)
        throw new Error(
          'This build sends run logs to Axiom (axiom.json exists) and holds its token. Move axiom.json away and build again before packing a release.',
        );
      return mkdir('dist-zip', { recursive: true }).then(() => {});
    },
    'config:resolved': wxt => {
      // WXT 0.21.4 still installs Unimport's Vite plugin with imports: false; clear its presets.
      wxt.config.imports.presets = [];
      wxt.config.imports.imports = [];
    },
    'build:manifestGenerated': (_wxt, manifest) => {
      if (manifest.background) (manifest.background as { type?: string }).type = 'module';
      // No panel by default: the worker enables it per tab with a path.
      delete (manifest as { side_panel?: unknown }).side_panel;
    },
  },
  vite: env => ({
    plugins: [react()],
    // The build's Axiom config, or undefined (src/extension/axiom.ts).
    define: { __AXIOM__: axiom ? JSON.stringify(axiom) : 'undefined' },
    resolve: {
      alias: {
        // puppeteer-core 25 imports @puppeteer/browsers for the `channel` option, which is never used here.
        '@puppeteer/browsers': resolve(import.meta.dirname, 'src/browser-control/host/puppeteer-browsers-stub.ts'),
      },
      conditions: ['browser', 'module', 'import', 'default'],
      mainFields: ['browser', 'module', 'main'],
    },
    css: {
      postcss: {
        plugins: [tailwindcss({ config: resolve(import.meta.dirname, 'tailwind.config.ts') }), autoprefixer()],
      },
    },
    build: {
      sourcemap: env.mode === 'development',
      minify: env.mode === 'production',
    },
  }),
});
