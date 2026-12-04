// Zentrale link routes. Docs: docs/zentrale.md.
// `link`  (token scope link): PUT /api/link/snapshot and the later /api/link/* calls. Filled by LAG-L1.
// `links` (app token):        POST/GET /api/links, DELETE /api/links/:id. Filled by LAG-L1.
import { Hono } from 'hono';

export const link = new Hono();
export const links = new Hono();
