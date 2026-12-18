/*
 * Vercel Node Function adapter for the shared LMRU proxy.
 * Public routes: /api/health, /api/v1/models, /api/v1/chat.
 * The shared handler requires CLIENT_TOKEN for every Vercel chat request.
 */
import { handleRequest } from '../proxy/anthropic-proxy.mjs';

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  const path = typeof req.url === 'string' ? req.url : '/';
  req.url = path.replace(/^\/api(?=\/|$)/, '') || '/';
  return handleRequest(req, res);
}
