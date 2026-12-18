/* Explicit nested Node Function route for model listing. */
import { handleRequest } from '../../proxy/anthropic-proxy.mjs';

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  const path = typeof req.url === 'string' ? req.url : '/api/v1/models';
  req.url = path.replace(/^\/api(?=\/|$)/, '') || '/';
  return handleRequest(req, res);
}
