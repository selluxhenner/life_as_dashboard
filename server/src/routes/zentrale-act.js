// Zentrale act and open. Empty on purpose: BEF-A1 builds POST /zentrale/act and POST /zentrale/open here.
// The router checks the caller's token itself. Docs: docs/zentrale.md.
import { Hono } from 'hono';

export const zentraleAct = new Hono();
