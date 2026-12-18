# Claude proxy on Vercel

LMRU serves the existing Anthropic proxy through Vercel Node Functions in
`api/` (the nested `/api/v1/*` routes have explicit function files). It exposes
`/api/health`, `/api/v1/models`, and `/api/v1/chat`. Vercel requests to chat are always required to authenticate;
there is no unauthenticated production fallback.

## Configure Vercel

In the `lmru` Vercel project, add these **server-side** environment variables
for Production (and Preview too only if you intend to use preview deployments):

- `ANTHROPIC_API_KEY`: your Anthropic key, set to Sensitive/Encrypted. Never
  place it in the app, a Vite `VITE_*` variable, GitHub, or chat.
- `CLIENT_TOKEN`: a randomly generated 32–128 character string using only
  letters, digits, `_` or `-`. Treat it as a password. Never put it in GitHub,
  the APK, or chat.

Redeploy after saving the variables. Changing `CLIENT_TOKEN` revokes the old
code; update the value stored on the phone afterwards. Vercel's environment
variables are not available to an already-running deployment until it is
redeployed.

## Configure the Android app

In AI Providers, set the proxy URL to `https://lmru.vercel.app/api` if the
build has not already pinned it. Enter the same `CLIENT_TOKEN` in **Proxy
access code** and choose **Save code**. Android stores the value through the
Android Keystore-backed secure-storage bridge. The code is not readable back
from the UI, localStorage, logs, or the app bundle. Browser builds intentionally
refuse to store it.

Run **Check connection** and then enable **Use Claude AI**. The health route
checks whether the server-side key and model list are ready; the actual chat
route independently checks the access code before using the Anthropic key.

## Local development

The standalone proxy continues to run with `node proxy/anthropic-proxy.mjs`.
For local chat testing, export `ANTHROPIC_API_KEY` and optionally
`CLIENT_TOKEN`; the production Vercel handler requires the client token even
when it is missing from the environment (it fails closed).
