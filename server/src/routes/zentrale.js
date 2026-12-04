// Zentrale reads for the apps (app token): /api/zentrale/lage, /usage, /projects. Filled by LAG-S1. Docs: docs/zentrale.md.
import { Hono } from 'hono';

export const zentrale = new Hono();
