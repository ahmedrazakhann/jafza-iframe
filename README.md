# Twenty 2.0 extension: setup and run

How to install, run and build the Chrome extension on your computer.

## 1. What you need

- **Node.js 24** (LTS). Check with `node -v`.
- **pnpm 10.34.7**. The project pins this version. The easiest way to get it:
  ```bash
  corepack enable
  ```
  After that, `pnpm` uses the pinned version on its own. Check with `pnpm -v`.
- **Google Chrome** (or Edge).
- **The backend** (`browser-extension-backend`) running, or its production URL. See step 4.

Always use `pnpm`, not `npm` or `yarn`.

## 2. Install

From the project folder:

```bash
pnpm install
```

This installs the packages and prepares the WXT build tool.

## 3. Run it

**Development mode** (rebuilds when you change a file):

```bash
pnpm dev
```

**A one-time build** (what you load into Chrome if you are not changing code):

```bash
pnpm build
```

Both write the extension into the `dist/` folder.

### Load it into Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `dist/` folder.
4. Pin the extension and click its icon to open the side panel.
5. Sign in with your account. The extension sets up its model after login, so there is no API key to enter.

After a new `pnpm build`, click the reload icon on the extension's card in `chrome://extensions`. In `pnpm dev` it reloads itself.

## 4. Choose the backend

By default the extension talks to the production backend:

```
https://backend-chrome-plugin.gptglow.com
```

To use a backend running on your computer, make a file called `.env.local` in the project folder (it is not committed):

```bash
WXT_BACKEND_URL=http://localhost:3333
```

Then run `pnpm dev` or `pnpm build` again. The URL is baked in at build time, so change it, rebuild, and reload the extension.

To go back to production, delete the line and rebuild.

### What the backend must provide

The extension calls these routes, all with the login token:

| Route | Used for |
| --- | --- |
| `POST /api/login`, `POST /api/logout` | Sign in and out |
| `GET /api/me` | Show who is signed in |
| `POST /api/llm/responses` | Every model call. The backend adds the model and rules. |
| Form payload and agent instruction routes | The form-filling panel |

The OpenAI key is set on the backend (`OPENAI_API_KEY`), never in the extension.

## 5. Everyday commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Development mode, rebuilds on change |
| `pnpm build` | Build into `dist/` |
| `pnpm zip` | Build and pack a zip for release in `dist-zip/` |
| `pnpm type-check` | Check TypeScript types |
| `pnpm lint` | Check code style and import rules |
| `pnpm test` | Run the unit tests |
| `pnpm prettier` | Format the code |

Before you share a change, run `pnpm prettier`, `pnpm lint`, `pnpm type-check` and `pnpm test`.

## 6. Troubleshooting

- **`pnpm: command not found`:** pnpm is not installed. Make sure `node -v` shows 24 or higher (install it with [nvm](https://github.com/nvm-sh/nvm): `nvm install 24`), then run `corepack enable`. If `corepack` is missing, run `npm install -g pnpm@10.34.7`.
- **`pnpm` says a different version is needed:** run `corepack enable`, or use `corepack pnpm <command>`.
- **Sign-in says "Couldn't reach the server":** the backend is down, or `WXT_BACKEND_URL` points to the wrong place. Check the URL, rebuild and reload.
- **The agent says the model is missing or calls fail with 401:** sign out and sign in again. The login token is the model key.
- **Calls fail with 503 "OPENAI_API_KEY is not set":** set the key in the backend's `.env` and restart the backend.
- **You changed `.env.local` and nothing happened:** rebuild. The value is read at build time.
- **Chrome shows the old version:** click reload on the extension's card in `chrome://extensions`.
- **Do not edit** `dist/` or `.wxt/`. They are generated.
